import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeJson } from "../lib/dataset/archive";
import { logFile, openLogs, readLog, stoppedText, undoAll, undoFile, undoPrices, writePrices, type BetWriter, type WriteLog } from "../lib/dataset/writePrices";

const item = (id: string) => ({
  id,
  closingOdds: 1.95,
  closingCapturedAt: "2026-12-01T17:58:00Z",
  closingSource: "fair:coolbet",
  raw: 1.85,
  book: "coolbet",
  odds: 2.05,
  oldSource: null as string | null,
  updatedAt: new Date("2026-12-02T07:00:00Z"),
});

function fake(counts: number[] = []) {
  const calls: { where: object; data: object }[] = [];
  const db: BetWriter & { calls: typeof calls } = {
    calls,
    bet: {
      async updateMany(a) {
        calls.push(a);
        return { count: counts[calls.length - 1] ?? 1 };
      },
    },
  };
  return db;
}

const hand = { userId: "u1", by: "hand" as const };

describe("writePrices", () => {
  it("ett spel som fått stängning eller rättats under tiden rörs inte", async () => {
    const db = fake();
    await writePrices(db, hand, [item("b1")]);
    expect(db.calls[0]).toEqual({
      where: { id: "b1", userId: "u1", closingOdds: null, boosted: false, odds: 2.05, closingSource: null, updatedAt: new Date("2026-12-02T07:00:00Z") },
      data: { closingOdds: 1.95, closingCapturedAt: new Date("2026-12-01T17:58:00Z"), closingSource: "fair:coolbet" },
    });
  });

  it("loggen tar bara med rader som skrevs", async () => {
    const log = await writePrices(fake([1, 0, 1]), hand, [item("b1"), item("b2"), item("b3")]);
    expect(log.userId).toBe("u1");
    expect(log.items).toEqual([
      { id: "b1", closingOdds: 1.95, closingSource: "fair:coolbet", oldSource: null },
      { id: "b3", closingOdds: 1.95, closingSource: "fair:coolbet", oldSource: null },
    ]);
  });

  it("loggen sparas före varje skrivning, så ett avbrott lämnar allt som kan vara skrivet", async () => {
    const saved: string[][] = [];
    const save = (log: WriteLog) => saved.push(log.items.map((i) => i.id));
    let n = 0;
    const db: BetWriter = {
      bet: {
        async updateMany() {
          if (++n === 2) throw new Error("avbrott");
          return { count: 1 };
        },
      },
    };
    await expect(writePrices(db, hand, [item("b1"), item("b2"), item("b3")], save)).rejects.toThrow("avbrott");
    expect(saved.at(-1)).toEqual(["b1", "b2"]);
  });

  it("går loggen inte att spara skrivs ingenting", async () => {
    const db = fake();
    const save = () => {
      throw new Error("disken full");
    };
    await expect(writePrices(db, hand, [item("b1")], save)).rejects.toThrow("disken full");
    expect(db.calls).toHaveLength(0);
  });

  it("loggen säger vem som skrev", async () => {
    expect((await writePrices(fake(), hand, [item("b1")])).by).toBe("hand");
    expect((await writePrices(fake(), { userId: "u1", by: "dag" }, [item("b1")])).by).toBe("dag");
  });

  it("0 priser ger ingen logg på disk", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "odds-logg-"));
    try {
      const file = path.join(dir, "skrivet", "a.json");
      await writePrices(fake(), hand, [], logFile(file));
      expect(existsSync(file)).toBe(false);
      await writePrices(fake([0, 0]), hand, [item("b1"), item("b2")], logFile(file));
      expect(existsSync(file)).toBe(false);
      const log = await writePrices(fake([1, 0]), hand, [item("b1"), item("b2")], logFile(file));
      expect(readLog(file)).toEqual(log);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("avbruten skrivning", () => {
  it("säger hur många priser som kan vara skrivna, ur loggen på disk", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "odds-avbrott-"));
    try {
      const file = path.join(dir, "a.json");
      expect(stoppedText(file, 40, "disken full")).toBe("Skrev 0 av 40 priser, sedan avbröts det: disken full.");
      let n = 0;
      const db: BetWriter = {
        bet: {
          async updateMany() {
            if (++n === 3) throw new Error("avbrott");
            return { count: 1 };
          },
        },
      };
      await expect(writePrices(db, hand, ["b1", "b2", "b3", "b4"].map(item), logFile(file))).rejects.toThrow("avbrott");
      // Den tredje kan ha hunnit fram till databasen, och ångras med de andra.
      expect(stoppedText(file, 4, "avbrott")).toBe("Skrev högst 3 av 4 priser, sedan avbröts det: avbrott.");
      expect(await undoFile(fake(), file, "u1")).toEqual({ undone: 3, total: 3 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("undoPrices", () => {
  const log = (): WriteLog => ({
    at: "2026-12-02T08:00:00Z",
    by: "hand",
    userId: "u1",
    items: [{ id: "b1", closingOdds: 1.95, closingSource: "fair:coolbet", oldSource: null }],
  });

  it("loggen märks som ångrad innan något tas bort, så ett avbrott inte lämnar den som gällande", async () => {
    const saved: (string | undefined)[] = [];
    const db: BetWriter = {
      bet: {
        async updateMany() {
          throw new Error("avbrott");
        },
      },
    };
    await expect(undoPrices(db, log(), (l) => saved.push(l.undoneAt))).rejects.toThrow("avbrott");
    expect(saved).toHaveLength(1);
    expect(Date.parse(saved[0]!)).toBeGreaterThan(Date.parse("2026-01-01"));
  });

  it("går märkningen inte att spara rörs inget pris", async () => {
    const db = fake();
    const save = () => {
      throw new Error("disken full");
    };
    await expect(undoPrices(db, log(), save)).rejects.toThrow("disken full");
    expect(db.calls).toHaveLength(0);
  });

  it("ångra tar bara bort värden som fortfarande är skriptets", async () => {
    const db = fake([1, 0]);
    const log: WriteLog = {
      at: "2026-12-02T08:00:00Z",
      by: "dag",
      userId: "u1",
      items: [
        { id: "b1", closingOdds: 1.95, closingSource: "fair:coolbet", oldSource: null },
        { id: "b2", closingOdds: 2.4, closingSource: "est:svenskaspel", oldSource: "legacy" },
      ],
    };
    expect(await undoPrices(db, log)).toBe(1);
    expect(db.calls[0]).toEqual({
      where: { id: "b1", userId: "u1", closingOdds: 1.95, closingSource: "fair:coolbet" },
      data: { closingOdds: null, closingCapturedAt: null, closingSource: null },
    });
    expect(db.calls[1].where).toMatchObject({ id: "b2", closingOdds: 2.4, closingSource: "est:svenskaspel" });
    // Den källa som stod där före skrivningen läggs tillbaka.
    expect(db.calls[1].data).toMatchObject({ closingOdds: null, closingSource: "legacy" });
  });
});

describe("openLogs", () => {
  it("de som är kvar, nyast först", () => {
    const names = ["2026-12-02T08-00-00-000Z.json", "2026-12-01T08-00-00-000Z.angrad.json", "2026-12-10T08-00-00-000Z.json", "2026-11-30T08-00-00-000Z.json", "2026-12-11T08-00-00-000Z.json.123.tmp"];
    expect(openLogs(names)).toEqual(["2026-12-10T08-00-00-000Z.json", "2026-12-02T08-00-00-000Z.json", "2026-11-30T08-00-00-000Z.json"]);
    expect(openLogs([])).toEqual([]);
  });
});

describe("ångra loggar på disk", () => {
  let dir = "";
  beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), "odds-angra-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const put = (name: string, ids: string[], over: Partial<WriteLog> = {}) => {
    const items = ids.map((id) => ({ id, closingOdds: 1.95, closingSource: "fair:coolbet", oldSource: null }));
    writeJson(path.join(dir, name), { at: "2026-12-02T08:00:00Z", by: "dag", userId: "u1", items, ...over } satisfies WriteLog);
  };
  const names = () => readdirSync(dir).sort();
  const touched = (db: ReturnType<typeof fake>) => db.calls.map((c) => (c.where as { id: string }).id);

  it("en fil: döps om när allt är gjort, och kan inte ångras igen", async () => {
    put("a.json", ["b1", "b2"]);
    expect(await undoFile(fake([1, 0]), path.join(dir, "a.json"), "u1")).toEqual({ undone: 1, total: 2 });
    expect(names()).toEqual(["a.angrad.json"]);
    await expect(undoFile(fake(), path.join(dir, "a.angrad.json"), "u1")).rejects.toThrow("redan ångrad");
  });

  it("en annan användares logg rörs inte", async () => {
    put("a.json", ["b1"]);
    const db = fake();
    await expect(undoFile(db, path.join(dir, "a.json"), "u2")).rejects.toThrow("annan användare");
    expect(db.calls).toHaveLength(0);
    expect(names()).toEqual(["a.json"]);
  });

  it("alla: nyast först, redan ångrade lämnas, summan stämmer", async () => {
    put("1.json", ["b1"]);
    put("2.angrad.json", ["b2"], { undoneAt: "2026-12-03T08:00:00Z" });
    put("3.json", ["b3", "b4"]);
    const db = fake([1, 0, 1]);
    expect(await undoAll(db, dir, names(), "u1")).toEqual({ logs: 2, undone: 2, total: 3, skipped: [] });
    expect(touched(db)).toEqual(["b3", "b4", "b1"]);
    expect(names()).toEqual(["1.angrad.json", "2.angrad.json", "3.angrad.json"]);
  });

  it("avbryts det mitt i tar nästa körning vid där det slutade", async () => {
    for (const n of [1, 2, 3]) put(`${n}.json`, [`b${n}`]);
    let calls = 0;
    const broken: BetWriter = {
      bet: {
        async updateMany() {
          if (++calls === 2) throw new Error("avbrott");
          return { count: 1 };
        },
      },
    };
    await expect(undoAll(broken, dir, names(), "u1")).rejects.toThrow("avbrott");
    // Den andra är märkt men heter som förut.
    expect(names()).toEqual(["1.json", "2.json", "3.angrad.json"]);
    expect(readLog(path.join(dir, "2.json")).undoneAt).toBeDefined();
    const db = fake();
    expect(await undoAll(db, dir, names(), "u1")).toEqual({ logs: 2, undone: 2, total: 2, skipped: [] });
    expect(touched(db)).toEqual(["b2", "b1"]);
  });

  it("en logg som inte går att läsa stoppar inte de andra", async () => {
    put("1.json", ["b1"]);
    writeFileSync(path.join(dir, "2.json"), "{");
    put("3.json", ["b3"], { userId: "u2" });
    expect(await undoAll(fake(), dir, names(), "u1")).toEqual({ logs: 1, undone: 1, total: 1, skipped: ["3.json", "2.json"] });
    expect(names()).toEqual(["1.angrad.json", "2.json", "3.json"]);
  });
});
