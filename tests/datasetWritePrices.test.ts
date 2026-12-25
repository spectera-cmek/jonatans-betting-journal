import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { logFile, readLog, undoPrices, writePrices, type BetWriter, type WriteLog } from "../lib/dataset/writePrices";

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
