import { describe, it, expect } from "vitest";
import { slipToRecord, type Leg, type Slip } from "../lib/bet365";
import { applyRepair, buildRepair, oldOdds, planMissing, readRepairFile, repairFile, statementTotals, undoRepair, type StoredBet } from "../lib/bet365Missing";

// Påhittade spel.
const leg = (n: number, odds = 2): Leg => ({
  selection: `Lag ${n} - ${odds.toFixed(2)}`, event: `Lag ${n} v Motstånd ${n} (Fulltidsresultat)`, market: "Fulltidsresultat", odds, outcome: "Vinnande",
});
const slip = (ref: string, type: string, legs: Leg[], stakeKr = 100): Slip => ({
  date: "10/01/2026 18:00:00", ref, type, stakeKr, payoutKr: 0, legs,
});
/** Raden som importen skrev den när felet fanns, alltså med det gamla oddset. */
const stored = (s: Slip, over: Partial<StoredBet> = {}): StoredBet =>
  ({ id: s.ref, ...slipToRecord(s).data, odds: oldOdds(s), ...over }) as StoredBet;

const double = slip("A1", "Dubblar", [leg(1), leg(2)]);
const seven = slip("A2", "7-val", [leg(3), leg(4), leg(5)], 40);
const trixie = slip("A3", "Trixie", [leg(6), leg(7), leg(8)], 60);
const single = slip("A4", "Singlar", [leg(9)]);
const glued = { ...double, legs: [...double.legs, ...seven.legs, ...trixie.legs] };

describe("planMissing", () => {
  it("hittar tappade kuponger och raden som fick deras ben", () => {
    const plan = planMissing([double, seven, trixie, single], [stored(glued, { odds: 256 }), stored(single)]);
    expect(plan.missing.map((m) => m.slip.ref)).toEqual(["A2", "A3"]);
    expect(plan.otherMissing).toEqual([]);
    expect(plan.glued).toHaveLength(1);
    expect(plan.glued[0]).toMatchObject({ extraLegs: 6, asImported: true, slip: { ref: "A1" } });
    expect(plan.glued[0].changes).toEqual([
      { field: "selection", from: slipToRecord(glued).data.selection, to: "Lag 1 - 2.00 + Lag 2 - 2.00" },
      { field: "odds", from: 256, to: 4 },
    ]);
  });

  it("visar fel odds även när en vunnen rads rätta odds går att räkna ur utbetalningen", () => {
    const won = { ...double, payoutKr: 400 };
    const [row] = planMissing([won, seven, trixie], [stored({ ...glued, payoutKr: 400 }, { odds: 256 })]).glued;
    expect(row.asImported).toBe(true);
    expect(row.changes).toContainEqual({ field: "odds", from: 256, to: 4 });
  });

  it("rör inte fält som redan är rätt eller som benen inte påverkade", () => {
    const bet = stored(glued, { odds: 4, league: "Egen liga" });
    const [row] = planMissing([double, seven, trixie], [bet]).glued;
    expect(row.asImported).toBe(true);
    expect(row.changes.map((c) => c.field)).toEqual(["selection"]);
  });

  it("säger till när raden är ändrad för hand", () => {
    const own = (over: Partial<StoredBet>) => planMissing([double, seven, trixie], [stored(glued, over)]).glued[0].asImported;
    expect(own({ legs: "[]" })).toBe(false);
    expect(own({ odds: 7 })).toBe(false);
    expect(own({ marketCategory: "Kombination" })).toBe(true);
  });

  it("är tom när allt redan är rättat", () => {
    const all = [double, seven, trixie, single];
    expect(planMissing(all, all.map((s) => stored(s)))).toEqual({ missing: [], otherMissing: [], glued: [] });
  });

  // Den gamla parsern kände inte heller till "Placerat" och slog ihop det benet med det före.
  it("känner igen importens rad även när två påklistrade ben är ihopslagna", () => {
    const [a, b, c] = trixie.legs;
    const merged = { ...a, selection: `${a.selection} ${b.selection}`, event: `${a.event} ${b.event}` };
    const wrong = { ...single, legs: [...single.legs, merged, c] };
    const [row] = planMissing([single, trixie], [stored(wrong)]).glued;
    expect(row).toMatchObject({ asImported: true, extraLegs: 3 });
    expect(row.changes.map((x) => x.field)).toEqual(["selection"]);
    const edited = { ...wrong, legs: [...single.legs, { ...merged, selection: "Annat lag" }, c] };
    expect(planMissing([single, trixie], [stored(edited)]).glued[0].asImported).toBe(false);
  });

  it("en saknad kupong av känd typ hålls isär: den kan vara borttagen med flit", () => {
    const plan = planMissing([double, single], [stored(double)]);
    expect(plan.missing).toEqual([]);
    expect(plan.otherMissing.map((s) => s.ref)).toEqual(["A4"]);
  });

  it("pekar ut spel utan referens som kan vara samma kupong", () => {
    const manual = stored(seven, { id: "m1", importRef: null, notes: null });
    const other = stored(seven, { id: "m2", importRef: null, notes: null, stakeUnits: 3 });
    expect(planMissing([seven], [manual, other]).missing[0].lookalikes.map((b) => b.id)).toEqual(["m1"]);
  });
});

/** Databas i minnet med det applyRepair använder. En transaktion som faller rullas tillbaka. */
function memoryDb(initial: Record<string, unknown>[], sabotage?: (rows: Record<string, unknown>[]) => void) {
  const db = { rows: structuredClone(initial) as Record<string, unknown>[] };
  const hit = (r: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "in" in v ? (v.in as unknown[]).includes(r[k]) : r[k] === v));
  const bet = {
    findMany: async ({ where }: { where: Record<string, unknown> }) => structuredClone(db.rows.filter((r) => hit(r, where))),
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
      const rows = db.rows.filter((r) => hit(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    },
    createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
      data.forEach((d) => db.rows.push({ id: `ny-${d.importRef}`, closingOdds: null, ...structuredClone(d) }));
      sabotage?.(db.rows);
      return { count: data.length };
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const n = db.rows.length;
      db.rows = db.rows.filter((r) => !hit(r, where));
      return { count: n - db.rows.length };
    },
  };
  const prisma = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const saved = structuredClone(db.rows);
      try {
        return await fn({ bet });
      } catch (e) {
        db.rows = saved;
        throw e;
      }
    },
  } as never;
  return { db, prisma };
}

describe("applyRepair och undoRepair", () => {
  const slips = [double, seven, trixie, single];
  const row = (s: Slip, over = {}) => ({ ...stored(s, { marketCategory: "Kombination", marketScope: "match", ...over }), userId: "u1", closingOdds: null }) as Record<string, unknown> & StoredBet;
  const start = [row(glued), row(single), { ...row(slip("B1", "Singlar", [leg(1)])), userId: "u2" }];
  const repair = () => buildRepair(planMissing(slips, start.filter((r) => r.userId === "u1")));

  it("lägger in kupongerna, rättar benen och rör inget annat", async () => {
    const { db, prisma } = memoryDb(start);
    expect(await applyRepair(prisma, "u1", repair())).toEqual({ inserted: 2, updated: 1 });
    expect(db.rows).toHaveLength(5);
    expect(db.rows[0]).toMatchObject({ odds: 4, legs: JSON.stringify(double.legs), selection: "Lag 1 - 2.00 + Lag 2 - 2.00", outcome: start[0].outcome, profitUnits: start[0].profitUnits });
    expect(db.rows.slice(1, 3)).toEqual(start.slice(1));
    expect(db.rows[3]).toMatchObject({ userId: "u1", importRef: "A2", stakeUnits: 0.4, profitUnits: -0.4, outcome: "loss", betType: "accumulator", marketCategory: "Kombination", marketScope: "match" });
    expect(planMissing(slips, db.rows as never[]).missing).toEqual([]);
  });

  it("går att ångra helt, via filen", async () => {
    const { db, prisma } = memoryDb(start);
    const r = repair();
    await applyRepair(prisma, "u1", r);
    await undoRepair(prisma, "u1", readRepairFile(repairFile("jonna", r), "jonna"));
    expect(db.rows).toEqual(start);
    expect(() => readRepairFile(repairFile("jonna", r), "annan")).toThrow(/annat konto/);
  });

  it("ångrar inget om en rad har ändrats efteråt", async () => {
    const { db, prisma } = memoryDb(start);
    const r = repair();
    await applyRepair(prisma, "u1", r);
    db.rows[3].odds = 9;
    const changed = structuredClone(db.rows);
    await expect(undoRepair(prisma, "u1", r)).rejects.toThrow(/ändrats/);
    expect(db.rows).toEqual(changed);
  });

  it("kan inte köras två gånger", async () => {
    const { db, prisma } = memoryDb(start);
    const r = repair();
    await applyRepair(prisma, "u1", r);
    const once = structuredClone(db.rows);
    await expect(applyRepair(prisma, "u1", r)).rejects.toThrow(/finns redan/);
    expect(db.rows).toEqual(once);
  });

  it("rullar tillbaka om pengarna på något annat spel ändras", async () => {
    const { db, prisma } = memoryDb(start, (rows) => (rows[1].profitUnits = 99));
    await expect(applyRepair(prisma, "u1", repair())).rejects.toThrow(/Inget är skrivet/);
    expect(db.rows).toEqual(start);
  });

  it("vägrar när en kupong kan vara loggad för hand eller benen har ändrats", () => {
    const manual = row(seven, { id: "m1", importRef: null, notes: null });
    expect(() => buildRepair(planMissing(slips, [...start.slice(0, 2), manual]))).toThrow(/dubblett/);
    expect(() => buildRepair(planMissing(slips, [row(double, { legs: "[]" }), start[1]]))).toThrow(/ändrade/);
  });
});

describe("statementTotals", () => {
  const row = (...cells: string[]) => ({ y: 0, cells: cells.map((str, i) => ({ x: 24 + i * 200, str })) });

  it("läser huvudets insatser och utbetalningar", () => {
    expect(statementTotals([row("Insatser", "12.345,60 kr"), row("Utbetalningar", "1.000,05 kr")])).toEqual({ stakeKr: 12345.6, payoutKr: 1000.05 });
    expect(statementTotals([])).toEqual({ stakeKr: null, payoutKr: null });
  });
});
