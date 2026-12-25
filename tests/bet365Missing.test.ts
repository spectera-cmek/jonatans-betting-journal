import { describe, it, expect } from "vitest";
import { slipToRecord, type Leg, type Slip } from "../lib/bet365";
import { planMissing, statementTotals, type StoredBet } from "../lib/bet365Missing";

// Påhittade spel.
const leg = (n: number, odds = 2): Leg => ({
  selection: `Lag ${n} - ${odds.toFixed(2)}`, event: `Lag ${n} v Motstånd ${n} (Fulltidsresultat)`, market: "Fulltidsresultat", odds, outcome: "Vinnande",
});
const slip = (ref: string, type: string, legs: Leg[], stakeKr = 100): Slip => ({
  date: "10/01/2026 18:00:00", ref, type, stakeKr, payoutKr: 0, legs,
});
const stored = (s: Slip, over: Partial<StoredBet> = {}): StoredBet =>
  ({ id: s.ref, ...slipToRecord(s).data, ...over }) as StoredBet;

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
    expect(plan.glued[0].changes).toEqual([{ field: "odds", from: 256, to: 4 }]);
  });

  it("visar fel odds även när en vunnen rads rätta odds går att räkna ur utbetalningen", () => {
    const won = { ...double, payoutKr: 400 };
    const plan = planMissing([won, seven], [stored({ ...glued, payoutKr: 400 }, { odds: 32 })]);
    expect(plan.glued[0].changes).toEqual([{ field: "odds", from: 32, to: 4 }]);
  });

  it("visar inte fält som rättats för hand eller som benen inte påverkade", () => {
    const bet = stored(glued, { odds: 4, league: "Egen liga" });
    expect(planMissing([double, seven], [bet]).glued[0]).toMatchObject({ changes: [] });
  });

  it("säger till när benen i databasen inte är de importen skrev", () => {
    const plan = planMissing([double, seven], [stored(double, { legs: "[]" })]);
    expect(plan.glued[0].asImported).toBe(false);
  });

  it("är tom när allt redan är rättat", () => {
    const all = [double, seven, trixie, single];
    expect(planMissing(all, all.map((s) => stored(s)))).toEqual({ missing: [], otherMissing: [], glued: [] });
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

describe("statementTotals", () => {
  const row = (...cells: string[]) => ({ y: 0, cells: cells.map((str, i) => ({ x: 24 + i * 200, str })) });

  it("läser huvudets insatser och utbetalningar", () => {
    expect(statementTotals([row("Insatser", "12.345,60 kr"), row("Utbetalningar", "1.000,05 kr")])).toEqual({ stakeKr: 12345.6, payoutKr: 1000.05 });
    expect(statementTotals([])).toEqual({ stakeKr: null, payoutKr: null });
  });
});
