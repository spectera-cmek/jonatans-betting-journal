import { describe, expect, it } from "vitest";
import { undoPrices, writePrices, type BetWriter, type WriteLog } from "../lib/dataset/writePrices";

const item = (id: string) => ({
  id,
  closingOdds: 1.95,
  closingCapturedAt: "2026-12-01T17:58:00Z",
  closingSource: "fair:coolbet",
  raw: 1.85,
  book: "coolbet",
  odds: 2.05,
  oldSource: null as string | null,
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

describe("writePrices", () => {
  it("ett spel som fått stängning under tiden rörs inte", async () => {
    const db = fake();
    await writePrices(db, "u1", [item("b1")]);
    expect(db.calls[0]).toEqual({
      where: { id: "b1", userId: "u1", closingOdds: null, boosted: false, odds: 2.05, closingSource: null },
      data: { closingOdds: 1.95, closingCapturedAt: new Date("2026-12-01T17:58:00Z"), closingSource: "fair:coolbet" },
    });
  });

  it("loggen tar bara med rader som skrevs", async () => {
    const log = await writePrices(fake([1, 0, 1]), "u1", [item("b1"), item("b2"), item("b3")]);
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
    await expect(writePrices(db, "u1", [item("b1"), item("b2"), item("b3")], save)).rejects.toThrow("avbrott");
    expect(saved.at(-1)).toEqual(["b1", "b2"]);
  });

  it("går loggen inte att spara skrivs ingenting", async () => {
    const db = fake();
    const save = () => {
      throw new Error("disken full");
    };
    await expect(writePrices(db, "u1", [item("b1")], save)).rejects.toThrow("disken full");
    expect(db.calls).toHaveLength(0);
  });
});

describe("undoPrices", () => {
  it("ångra tar bara bort värden som fortfarande är skriptets", async () => {
    const db = fake([1, 0]);
    const log: WriteLog = {
      at: "2026-12-02T08:00:00Z",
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
