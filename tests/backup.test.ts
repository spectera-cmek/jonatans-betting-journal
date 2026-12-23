import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import {
  BACKUP_TABLES,
  backupFileName,
  buildPayload,
  checkBackup,
  decryptBackup,
  encryptBackup,
  isBackupFile,
  latestBackupFile,
  parseBackupKey,
  pruneBackups,
  redact,
  restoreGate,
  restoreTables,
  sameDatabase,
  selectForPruning,
  shrinkProblem,
  writeBackupFile,
  type BackupPayload,
  type BackupTables,
  type RestoreDb,
} from "../lib/backup";

const key = randomBytes(32);

function tables(bets = 3): BackupTables {
  return {
    User: [{ id: "u1", username: "anna", passwordHash: "$2a$10$hemligt" }],
    Setting: [{ id: 1, userId: "u1", unitValue: 100 }],
    Bet: Array.from({ length: bets }, (_, i) => ({ id: `b${i}`, userId: "u1", odds: 1.85, eventAt: new Date("2026-12-01T19:00:00.000Z"), line: null })),
    BetSettlement: [{ id: "s1", betId: "b0", toOutcome: "win" }],
    SyncLog: [{ id: "l1", kind: "grade", summary: "ok" }],
    CashEntry: [{ id: "c1", userId: "u1", bookmaker: "Coolbet", kind: "balance", amountKr: 1250.5 }],
  };
}

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "backup-test-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("nyckeln", () => {
  it("tar 32 byte som hex eller base64", () => {
    expect(parseBackupKey(key.toString("hex"))).toEqual(key);
    expect(parseBackupKey(key.toString("base64"))).toEqual(key);
    expect(parseBackupKey(` ${key.toString("base64url")}\n`)).toEqual(key);
  });

  it("vägrar fel längd och saknad nyckel utan att skriva ut värdet", () => {
    expect(() => parseBackupKey(undefined)).toThrow(/BACKUP_KEY/);
    const bad = randomBytes(16).toString("hex");
    expect(() => parseBackupKey(bad)).toThrow(/32 byte/);
    try {
      parseBackupKey(bad);
    } catch (e) {
      expect((e as Error).message).not.toContain(bad);
    }
  });
});

describe("kryptering", () => {
  it("går runt och bevarar alla tabeller", () => {
    const payload = buildPayload(tables(), new Date("2026-12-22T10:00:00Z"));
    const file = encryptBackup(payload, key);
    expect(file.subarray(0, 4).toString()).toBe("BTBK");
    expect(file[4]).toBe(1);
    expect(file.includes(Buffer.from("hemligt"))).toBe(false);
    const back = decryptBackup(file, key);
    expect(back).toEqual(payload);
    expect(back.counts).toEqual({ User: 1, Setting: 1, Bet: 3, BetSettlement: 1, SyncLog: 1, CashEntry: 1 });
    expect(back.tables.Bet[0].eventAt).toBe("2026-12-01T19:00:00.000Z");
    expect(checkBackup(back)).toEqual([]);
  });

  it("använder ny IV varje gång", () => {
    const payload = buildPayload(tables(), new Date());
    expect(encryptBackup(payload, key).subarray(5, 17)).not.toEqual(encryptBackup(payload, key).subarray(5, 17));
  });

  it("stoppar fel nyckel, ändrad fil, ändrat huvud och okänd version", () => {
    const file = encryptBackup(buildPayload(tables(), new Date()), key);
    expect(() => decryptBackup(file, randomBytes(32))).toThrow(/nyckel|skadad/i);
    const flipped = Buffer.from(file);
    flipped[flipped.length - 1] ^= 1;
    expect(() => decryptBackup(flipped, key)).toThrow(/nyckel|skadad/i);
    const version = Buffer.from(file);
    version[4] = 2;
    expect(() => decryptBackup(version, key)).toThrow(/version/i);
    expect(() => decryptBackup(Buffer.from("{}"), key)).toThrow(/inte en backup/i);
  });
});

describe("kontrollen", () => {
  it("hittar fel antal, ändrat innehåll och saknad tabell", () => {
    const ok = decryptBackup(encryptBackup(buildPayload(tables(), new Date()), key), key);
    expect(checkBackup({ ...ok, counts: { ...ok.counts, Bet: 4 } }).join()).toMatch(/Bet/);
    const changed = structuredClone(ok);
    changed.tables.Bet[1].odds = 2;
    expect(checkBackup(changed).join()).toMatch(/kontrollsumma/i);
    const missing = structuredClone(ok) as unknown as { tables: Record<string, unknown> };
    delete missing.tables.BetSettlement;
    expect(checkBackup(missing as never).join()).toMatch(/BetSettlement/);
  });

  it("kontrollsumman beror inte på radordningen", () => {
    const t = tables();
    const reversed = { ...t, Bet: [...t.Bet].reverse() };
    expect(buildPayload(reversed, new Date()).checksum).toBe(buildPayload(t, new Date()).checksum);
  });

  it("underkänner 0 spel och klart färre än förra gången", () => {
    expect(shrinkProblem(0, null)).toMatch(/0 spel/);
    expect(shrinkProblem(10, null)).toBeNull();
    expect(shrinkProblem(10, 11)).toBeNull();
    expect(shrinkProblem(7990, 8000)).toBeNull();
    expect(shrinkProblem(7800, 8000)).toMatch(/färre/);
    expect(shrinkProblem(15, 30)).toMatch(/färre/);
  });
});

describe("en backup från före kassaboken", () => {
  // Kontrollsumman är räknad med koden som den såg ut då: fem tabeller.
  const old = () => {
    const { CashEntry: _, ...rest } = JSON.parse(JSON.stringify(tables())) as BackupTables;
    const hash = createHash("sha256");
    const canon = (v: unknown): string =>
      Array.isArray(v) ? `[${v.map(canon).join(",")}]`
        : v && typeof v === "object"
          ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`
          : JSON.stringify(v);
    for (const name of ["User", "Setting", "Bet", "BetSettlement", "SyncLog"] as const) {
      hash.update(`${name}\n`);
      for (const r of rest[name].map(canon).sort()) hash.update(`${r}\n`);
    }
    return {
      format: "betting-tracker-backup", createdAt: "2026-12-22T11:00:00.000Z",
      counts: { User: 1, Setting: 1, Bet: 3, BetSettlement: 1, SyncLog: 1 }, checksum: hash.digest("hex"), tables: rest,
    } as unknown as BackupPayload;
  };

  it("är fortfarande hel och kan vara förra filen", () => {
    expect(checkBackup(old())).toEqual([]);
    const dir = tmp();
    writeFileSync(join(dir, backupFileName(new Date("2026-12-22T11:00:00Z"))), encryptBackup(old(), key));
    expect(writeBackupFile({ dir, tables: tables(), key, now: new Date("2026-12-23T11:00:00Z") }).counts.CashEntry).toBe(1);
  });

  it("men en ny fil som tappat kassaboken underkänns", () => {
    const payload = buildPayload(tables(), new Date());
    delete (payload.tables as Partial<BackupTables>).CashEntry;
    expect(checkBackup(payload)).toEqual(["Tabellen CashEntry saknas."]);
  });
});

describe("writeBackupFile", () => {
  const at = (iso: string) => new Date(iso);

  it("skriver, läser tillbaka och lämnar bara den färdiga filen", () => {
    const dir = join(tmp(), "journal");
    const res = writeBackupFile({ dir, tables: tables(), key, now: at("2026-12-22T10:15:00Z") });
    expect(readdirSync(dir)).toEqual(["betting-backup-20261222T101500Z.btbk"]);
    expect(res.counts.Bet).toBe(3);
    expect(decryptBackup(readFileSync(res.path), key).counts.Bet).toBe(3);
    expect(latestBackupFile(dir)).toBe(res.path);
  });

  it("skriver ingenting vid 0 spel", () => {
    const dir = tmp();
    expect(() => writeBackupFile({ dir, tables: tables(0), key, now: at("2026-12-22T10:15:00Z") })).toThrow(/0 spel/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("skriver ingenting när spelen blivit klart färre, om inte det tillåts", () => {
    const dir = tmp();
    writeBackupFile({ dir, tables: tables(40), key, now: at("2026-12-21T10:00:00Z") });
    expect(() => writeBackupFile({ dir, tables: tables(10), key, now: at("2026-12-22T10:00:00Z") })).toThrow(/färre/);
    expect(readdirSync(dir)).toHaveLength(1);
    writeBackupFile({ dir, tables: tables(10), key, now: at("2026-12-22T10:00:01Z"), allowFewer: true });
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("säger till när förra filen inte kan läsas", () => {
    const dir = tmp();
    writeBackupFile({ dir, tables: tables(), key, now: at("2026-12-21T10:00:00Z") });
    expect(() => writeBackupFile({ dir, tables: tables(), key: randomBytes(32), now: at("2026-12-22T10:00:00Z") })).toThrow(/förra/i);
  });
});

describe("gallring", () => {
  const day = (iso: string) => backupFileName(new Date(iso));

  it("behåller 30 dagliga och 12 månatliga", () => {
    const names: string[] = [];
    // 800 dagar bakåt, två filer per dag.
    for (let i = 0; i < 800; i++) {
      const d = new Date(Date.UTC(2026, 11, 22) - i * 86_400_000).toISOString().slice(0, 10);
      names.push(day(`${d}T06:00:00Z`), day(`${d}T18:00:00Z`));
    }
    const removed = new Set(selectForPruning(names));
    const kept = names.filter((n) => !removed.has(n)).sort().reverse();
    // 30 dagar (22 dec – 23 nov) + nyaste i de 12 senaste månaderna, varav dec och nov redan finns.
    expect(kept).toHaveLength(40);
    expect(kept[0]).toBe(day("2026-12-22T18:00:00Z"));
    expect(kept).toContain(day("2026-11-23T18:00:00Z"));
    expect(kept).not.toContain(day("2026-11-22T18:00:00Z"));
    expect(kept).toContain(day("2026-10-31T18:00:00Z"));
    expect(kept).toContain(day("2026-01-31T18:00:00Z"));
    expect(kept).not.toContain(day("2025-12-31T18:00:00Z"));
  });

  it("rör bara filer med backupens namnmönster", () => {
    const dir = tmp();
    const other = ["data-export.json", "betting-backup-old.btbk", "betting-backup-20200101T000000Z.btbk.tmp", "annat.txt"];
    for (const n of other) writeFileSync(join(dir, n), "x");
    for (let i = 1; i <= 28; i++) {
      for (const m of ["2024-01", "2026-12"]) writeFileSync(join(dir, day(`${m}-${String(i).padStart(2, "0")}T10:00:00Z`)), "x");
    }
    expect(other.some(isBackupFile)).toBe(false);
    const removed = pruneBackups(dir);
    expect(removed.length).toBeGreaterThan(0);
    expect(removed.every(isBackupFile)).toBe(true);
    expect(readdirSync(dir)).toEqual(expect.arrayContaining(other));
  });
});

describe("felutskrifter", () => {
  it("döljer anslutningssträngar och värdnamn", () => {
    const out = redact("Can't reach `ep-x-pooler.eu.aws.neon.tech:5432` via postgresql://a:pw@h/db?password=pw");
    expect(out).not.toMatch(/neon\.tech|pw|postgresql:/);
    expect(out).toContain("Can't reach");
  });
});

describe("återställningens spärrar", () => {
  const prod = "postgresql://app:pw@ep-x-pooler.eu.aws.neon.tech/neondb?sslmode=require";
  const direct = "postgresql://other:pw2@ep-x.eu.aws.neon.tech:5432/neondb";
  const local = "postgresql://t:t@localhost:5432/restore";
  const env = { DATABASE_URL: prod, DIRECT_URL: direct, TARGET: local, PRODCOPY: direct };

  it("känner igen samma databas trots pooler, port och användare", () => {
    expect(sameDatabase(prod, direct)).toBe(true);
    expect(sameDatabase(local, "postgres://a:b@127.0.0.1/restore")).toBe(true);
    expect(sameDatabase(prod, local)).toBe(false);
    expect(sameDatabase(prod, `${direct}?schema=kopia`)).toBe(false);
    expect(sameDatabase("skräp", local)).toBe(true);
  });

  it("kräver --target-env som pekar på en satt variabel", () => {
    expect(() => restoreGate([], env)).toThrow(/--target-env/);
    expect(() => restoreGate(["--target-env"], env)).toThrow(/--target-env/);
    expect(() => restoreGate(["--target-env", "SAKNAS"], env)).toThrow(/SAKNAS/);
  });

  it("skriver inte utan --confirm", () => {
    expect(restoreGate(["--target-env", "TARGET"], env)).toEqual({ targetUrl: local, write: false, sameAsSource: false });
    expect(restoreGate(["--target-env", "TARGET", "--confirm"], env).write).toBe(true);
  });

  it("vägrar produktionsdatabasen utan --confirm, utan att skriva ut strängen", () => {
    let message = "";
    try {
      restoreGate(["--target-env", "PRODCOPY"], env);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/--confirm/);
    expect(message).not.toMatch(/neon\.tech|pw2/);
    expect(restoreGate(["--target-env", "PRODCOPY", "--confirm"], env).sameAsSource).toBe(true);
  });
});

describe("restoreTables", () => {
  function fakeDb(existing: Partial<Record<string, number>> = {}, dropInsert = "") {
    const counts: Record<string, number> = { User: 0, Setting: 0, Bet: 0, BetSettlement: 0, SyncLog: 0, CashEntry: 0, ...existing };
    const statements: string[] = [];
    const db: RestoreDb = {
      async query(sql) {
        if (sql.startsWith("SELECT setval")) {
          statements.push(sql);
          return [];
        }
        const t = /FROM "(\w+)"/.exec(sql)![1];
        return [{ n: counts[t] }] as never;
      },
      async execute(sql, ...params) {
        statements.push(sql);
        const t = /^INSERT INTO "(\w+)"/.exec(sql)?.[1];
        if (t && t !== dropInsert) counts[t] += JSON.parse(params[0] as string).length;
        return 0;
      },
    };
    return { db, statements };
  }
  const payload = () => decryptBackup(encryptBackup(buildPayload(tables(1201), new Date()), key), key);

  it("lägger in i rätt ordning, i bitar, och flyttar fram Settings räknare", async () => {
    const { db, statements } = fakeDb();
    await restoreTables(db, payload());
    const order = statements.map((s) => /^INSERT INTO "(\w+)"/.exec(s)?.[1] ?? "setval");
    expect(order).toEqual(["User", "Setting", "Bet", "Bet", "Bet", "BetSettlement", "SyncLog", "CashEntry", "setval"]);
    expect(statements[0]).toBe(
      'INSERT INTO "User" ("id", "username", "passwordHash") SELECT "id", "username", "passwordHash" FROM json_populate_recordset(NULL::"User", $1::text::json)'
    );
    expect(BACKUP_TABLES).toEqual(["User", "Setting", "Bet", "BetSettlement", "SyncLog", "CashEntry"]);
  });

  it("läser in en backup från före kassaboken", async () => {
    const { db, statements } = fakeDb();
    const { CashEntry: _, ...rest } = tables();
    const p = buildPayload(rest as BackupTables, new Date());
    delete (p.counts as Partial<typeof p.counts>).CashEntry;
    await restoreTables(db, p);
    expect(statements.some((s) => s.includes("CashEntry"))).toBe(false);
  });

  it("vägrar när en måltabell inte är tom", async () => {
    const { db, statements } = fakeDb({ SyncLog: 2 });
    await expect(restoreTables(db, payload())).rejects.toThrow(/inte tom: SyncLog/);
    expect(statements).toEqual([]);
  });

  it("faller när antalet efteråt inte stämmer, så att transaktionen backas", async () => {
    const { db } = fakeDb({}, "BetSettlement");
    await expect(restoreTables(db, payload())).rejects.toThrow(/BetSettlement/);
  });

  it("vägrar kolumnnamn som inte är rena identifierare", async () => {
    const t = tables();
    t.User = [{ id: "u1", 'x"; DROP TABLE "Bet': 1 }];
    const { db, statements } = fakeDb();
    await expect(restoreTables(db, buildPayload(t, new Date()))).rejects.toThrow(/kolumn/i);
    expect(statements).toEqual([]);
  });
});
