import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireLock,
  archiveRoot,
  csvPlan,
  hasRaw,
  mergeFixtures,
  rawFile,
  readJson,
  optionalJson,
  removeTmp,
  replaceCsv,
  trimToStart,
  writeJson,
  writeText,
  type FixtureRow,
} from "../lib/dataset/archive";
import { BOOK_GROUPS, COMPETITIONS } from "../lib/dataset/config";

// renameSync går att få att fallera: så ser ett avbrott eller ett Windows-lås ut.
const rename = vi.hoisted(() => ({ failures: 0, code: "EPERM" }));
const read = vi.hoisted(() => ({ failures: 0, code: "EBUSY" }));
const writes = vi.hoisted(() => [] as unknown[]);
const write = vi.hoisted(() => ({ failures: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const renameSync = (from: string, to: string) => {
    if (rename.failures > 0) {
      rename.failures--;
      throw Object.assign(new Error("rename"), { code: rename.code });
    }
    fs.renameSync(from, to);
  };
  const readFileSync = (...args: Parameters<typeof fs.readFileSync>) => {
    if (read.failures > 0) {
      read.failures--;
      throw Object.assign(new Error("read"), { code: read.code });
    }
    return fs.readFileSync(...args);
  };
  const writeFileSync = (...args: Parameters<typeof fs.writeFileSync>) => {
    writes.push(args[2]);
    if (write.failures > 0) {
      write.failures--;
      fs.writeFileSync(args[0], "halv");
      throw Object.assign(new Error("write"), { code: "ENOSPC" });
    }
    fs.writeFileSync(...args);
  };
  const patched = { renameSync, readFileSync, writeFileSync };
  return { ...fs, ...patched, default: { ...fs, ...patched } };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "odds-arkiv-"));
  rename.failures = 0;
  rename.code = "EPERM";
  read.failures = 0;
  read.code = "EBUSY";
  writes.length = 0;
  write.failures = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

describe("CSV-filer som kan vara öppna i Excel", () => {
  it("skriver filen, tömd till disk före rename", () => {
    const f = path.join(root, "csv", "a.csv");
    expect(writeText(f, "ny")).toBe(true);
    expect(readFileSync(f, "utf8")).toBe("ny");
    expect(writes).toEqual([{ flush: true }]);
    expect(readdirSync(path.dirname(f))).toEqual(["a.csv"]);
  });

  it.each(["EBUSY", "EPERM", "EACCES"])("öppen fil (%s): den gamla är kvar, ingen tmp-fil, inget fel", (code) => {
    const f = path.join(root, "a.csv");
    writeText(f, "gammal");
    rename.code = code;
    rename.failures = 99;
    expect(writeText(f, "ny")).toBe(false);
    expect(readFileSync(f, "utf8")).toBe("gammal");
    expect(readdirSync(root)).toEqual(["a.csv"]);
  });

  it("andra fel kastas, men tmp-filen städas", () => {
    const tmp = path.join(root, "a.csv.tmp");
    writeFileSync(tmp, "ny");
    rename.code = "ENOSPC";
    rename.failures = 1;
    expect(() => replaceCsv(tmp, path.join(root, "a.csv"))).toThrow("rename");
    expect(readdirSync(root)).toEqual([]);
  });

  it("tar disken slut mitt i skrivningen städas tmp-filen", () => {
    write.failures = 1;
    expect(() => writeText(path.join(root, "a.csv"), "ny")).toThrow("write");
    expect(readdirSync(root)).toEqual([]);
  });

  it("tmp-filer från avbrutna körningar tas bort, inte den som skrivs nu", () => {
    const put = (name: string, minutes = 0) => {
      const file = path.join(root, name);
      writeFileSync(file, "x");
      const at = new Date(Date.now() - minutes * 60_000);
      utimesSync(file, at, at);
    };
    put("a.csv");
    put(`dod.csv.${deadPid()}.tmp`);
    put(`lever.csv.${process.pid}.tmp`);
    // Numret kan ha återanvänts av ett annat program.
    put(`gammal.csv.${process.pid}.tmp`, 40);
    put("utan-nummer.tmp");
    removeTmp(root);
    expect(readdirSync(root).sort()).toEqual(["a.csv", `lever.csv.${process.pid}.tmp`]);
    expect(() => removeTmp(path.join(root, "saknas"))).not.toThrow();
  });
});

describe("csvPlan", () => {
  const index = (months: Record<string, string>, calibrationAt = "k1") => ({ calibrationAt, months });
  const all = () => true;

  it("bara månader med ny signatur skrivs", () => {
    expect(csvPlan(index({ a: "1", b: "1" }), index({ b: "2", a: "1", c: "1" }), all, false)).toEqual({ write: ["b", "c"], empty: [] });
  });

  it("ny uppskattning, full körning och saknat index skriver allt", () => {
    const now = index({ a: "1", b: "1" });
    expect(csvPlan(index({ a: "1", b: "1" }, "k0"), now, all, false).write).toEqual(["a", "b"]);
    expect(csvPlan(now, now, all, true).write).toEqual(["a", "b"]);
    expect(csvPlan(null, now, all, false).write).toEqual(["a", "b"]);
  });

  it("en borttagen CSV byggs om", () => {
    const now = index({ a: "1", b: "1" });
    expect(csvPlan(now, now, (name) => name !== "a", false).write).toEqual(["a"]);
  });

  it("en månad som tömts på matcher ska skrivas tom", () => {
    expect(csvPlan(index({ a: "1", b: "1" }), index({ a: "1" }), all, false)).toEqual({ write: [], empty: ["b"] });
  });
});

describe("filer", () => {
  it("en halv fil räknas inte som hämtad", () => {
    const f = rawFile(root, "football", "id1", 0);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, gzipSync("{}").subarray(0, 8));
    expect(readJson(f)).toBeNull();
    expect(hasRaw(root, "football", "id1", 0)).toBe(false);
  });

  it("skriver, komprimerar .gz och skapar mappar", () => {
    const f = rawFile(root, "nba", "id1", -1);
    expect(f).toBe(path.join(root, "ra", "nba", "id1.-1.json.gz"));
    writeJson(f, { a: 1 });
    expect(readFileSync(f).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    expect(readJson(f)).toEqual({ a: 1 });
    expect(hasRaw(root, "nba", "id1", -1)).toBe(true);
    expect(hasRaw(root, "nba", "id1", 0)).toBe(false);

    const plain = path.join(root, "matcher", "a.json");
    writeJson(plain, [1]);
    expect(readFileSync(plain, "utf8")).toBe("[1]");
    expect(readJson(path.join(root, "saknas.json"))).toBeNull();
  });

  it("ett kort fillås vid rename ger nytt försök", () => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: "gammal" });
    rename.failures = 2;
    writeJson(f, { v: "ny" });
    expect(readJson(f)).toEqual({ v: "ny" });
    expect(readdirSync(root)).toEqual(["a.json"]);
  });

  it("en misslyckad skrivning lämnar den gamla filen orörd", () => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: "gammal" });
    rename.failures = 1;
    rename.code = "ENOSPC";
    expect(() => writeJson(f, { v: "ny" })).toThrow("rename");
    expect(readJson(f)).toEqual({ v: "gammal" });
    expect(readdirSync(root)).toEqual(["a.json"]);
  });

  it("tmp-filen töms till disk före rename", () => {
    writeJson(path.join(root, "a.json"), {});
    expect(writes).toEqual([{ flush: true }]);
  });

  it("ett kort fillås vid läsning ger nytt försök", () => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: 1 });
    read.failures = 2;
    expect(readJson(f)).toEqual({ v: 1 });
  });

  it.each(["EBUSY", "EPERM", "EACCES"])("%s som inte går över kastas, inte null", (code) => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: 1 });
    read.code = code;
    read.failures = 99;
    expect(() => readJson(f)).toThrow("read");
  });

  it("optionalJson: en fil får saknas, men inte vara trasig", () => {
    const f = path.join(root, "a.json");
    expect(optionalJson(f)).toBeNull();
    writeJson(f, [1]);
    expect(optionalJson(f)).toEqual([1]);
    writeFileSync(f, "[1");
    expect(() => optionalJson(f)).toThrow("a.json");
  });

  it("trasig JSON ger null", () => {
    const f = path.join(root, "a.json");
    writeFileSync(f, "{");
    expect(readJson(f)).toBeNull();
  });

  it("ODDS_ARKIV flyttar arkivet", () => {
    vi.stubEnv("ODDS_ARKIV", "");
    expect(archiveRoot()).toBe(path.resolve(".cache", "odds"));
    vi.stubEnv("ODDS_ARKIV", root);
    expect(archiveRoot()).toBe(root);
  });
});

describe("priser och matcher", () => {
  const history = (players: Record<string, unknown[]>) =>
    ({ fixtureId: "id1", bookmakers: { coolbet: { markets: { "101": { outcomes: { "101": { players } } } } } } }) as never;
  const start = Date.parse("2026-12-01T18:00:00Z");

  it("sparar bara priser före start", () => {
    const h = history({
      "0": [
        { createdAt: "2026-12-01T17:00:00Z", price: 2, active: true },
        { createdAt: "2026-12-01T18:30:00Z", price: 5, active: true },
      ],
    });
    const b = trimToStart(h, start);
    expect(b.coolbet["101"]["101"]["0"]).toEqual([[Date.parse("2026-12-01T17:00:00Z"), 2, 1]]);
  });

  it("sorterar på tid och kastar trasiga priser", () => {
    const h = history({
      "0": [
        { createdAt: "2026-12-01T17:00:00Z", price: 2.5, active: false },
        { createdAt: "2026-12-01T16:00:00Z", price: 2, active: true },
        { createdAt: "2026-12-01T16:30:00Z", price: null, active: true },
        { createdAt: "2026-12-01T16:40:00Z", price: "3", active: true },
        { createdAt: "trasig", price: 3, active: true },
        { createdAt: "2026-12-01T18:00:00Z", price: 4, active: true },
      ],
    });
    expect(trimToStart(h, start).coolbet["101"]["101"]["0"]).toEqual([
      [Date.parse("2026-12-01T16:00:00Z"), 2, 1],
      [Date.parse("2026-12-01T17:00:00Z"), 2.5, 0],
    ]);
  });

  it("tomma utfall, marknader och bolag försvinner", () => {
    const h = history({ "7": [{ createdAt: "2026-12-01T19:00:00Z", price: 2, active: true }] });
    expect(trimToStart(h, start)).toEqual({});
  });

  it("en trasig starttid kastar i stället för att tömma matchen", () => {
    expect(() => trimToStart(history({}), Date.parse("trasig"))).toThrow("starttid");
  });

  it("ny matchtid ersätter gammal", () => {
    const row = (fixtureId: string, at: string) => ({ fixtureId, start: at }) as FixtureRow;
    const merged = mergeFixtures(
      [row("id1", "2026-12-01T18:00:00Z"), row("id2", "2026-12-02T18:00:00Z")],
      [row("id1", "2026-12-01T20:00:00Z")],
    );
    expect(merged).toHaveLength(2);
    expect(merged.find((f) => f.fixtureId === "id1")?.start).toBe("2026-12-01T20:00:00Z");
  });
});

describe("lås", () => {
  const lockFile = () => path.join(root, "fetch.lock");

  it("låset släpps och ett dött lås tas över", () => {
    const release = acquireLock(root);
    expect(release).not.toBeNull();
    expect(acquireLock(root)).toBeNull();
    release!();
    expect(existsSync(lockFile())).toBe(false);

    expect(acquireLock(root, deadPid())).not.toBeNull();
    const taken = acquireLock(root);
    expect(taken).not.toBeNull();
    expect(readJson<{ pid: number }>(lockFile())?.pid).toBe(process.pid);
    expect(readdirSync(root)).toEqual(["fetch.lock"]);
  });

  it("släpp tar inte bort någon annans lås", () => {
    const old = acquireLock(root, deadPid())!;
    const mine = acquireLock(root)!;
    old();
    expect(existsSync(lockFile())).toBe(true);
    mine();
    const next = acquireLock(root)!;
    mine();
    expect(existsSync(lockFile())).toBe(true);
    next();
  });

  const age = (minutes: number) => {
    const then = new Date(Date.now() - minutes * 60_000);
    utimesSync(lockFile(), then, then);
  };
  const minutesOld = () => (Date.now() - statSync(lockFile()).mtimeMs) / 60_000;

  it("ett lås med levande pid men gammal puls tas över", () => {
    writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, at: "2026-01-01T00:00:00.000Z" }));
    age(29);
    expect(acquireLock(root)).toBeNull();
    age(31);
    const release = acquireLock(root);
    expect(release).not.toBeNull();
    release!();
  });

  it("innehavaren håller pulsen vid liv och slutar när låset släpps", () => {
    vi.useFakeTimers();
    const release = acquireLock(root)!;
    age(20);
    vi.advanceTimersByTime(60_000);
    expect(minutesOld()).toBeLessThan(2);
    release();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pulsen rör inte ett lås som inte är vårt och kastar aldrig", () => {
    vi.useFakeTimers();
    const release = acquireLock(root)!;
    writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, at: "någon annans" }));
    age(20);
    vi.advanceTimersByTime(60_000);
    expect(minutesOld()).toBeGreaterThan(18);

    read.failures = 99;
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    read.failures = 0;

    rmSync(lockFile());
    vi.advanceTimersByTime(60_000);
    expect(existsSync(lockFile())).toBe(false);
    release();
  });

  it("släpp kastar inte när låsfilen inte går att läsa", () => {
    const release = acquireLock(root)!;
    read.failures = 99;
    expect(release).not.toThrow();
  });

  it("ett halvskrivet lås respekteras tills det är gammalt", () => {
    writeFileSync(lockFile(), "");
    expect(acquireLock(root)).toBeNull();
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockFile(), old, old);
    expect(acquireLock(root)).not.toBeNull();
  });
});

describe("config", () => {
  it("bolag i varje grupp är högst tre", () => {
    for (const groups of Object.values(BOOK_GROUPS)) for (const g of groups) expect(g.length).toBeLessThanOrEqual(3);
    expect(BOOK_GROUPS.cs2).toHaveLength(1);
  });

  it("tävlingsnycklarna är unika och turneringen saknas bara där den slås upp eller inte finns", () => {
    expect(new Set(COMPETITIONS.map((c) => c.key)).size).toBe(COMPETITIONS.length);
    expect(COMPETITIONS.filter((c) => c.tournamentId === null).map((c) => c.key)).toEqual(["europa-league", "nations-league", "cs2"]);
  });
});
