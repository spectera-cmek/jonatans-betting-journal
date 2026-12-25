import { describe, it, expect } from "vitest";
import { slipToRecord, type Leg, type Slip } from "../lib/bet365";
import { oldOdds, type StoredBet } from "../lib/bet365Missing";
import { payoutCheck, planComboOdds } from "../lib/comboOdds";

// Påhittade spel.
const leg = (match: number, odds: number, outcome = "Förlorande"): Leg => ({
  selection: `Val - ${odds.toFixed(2)}`, event: `Lag ${match} v Motstånd ${match} (Marknad)`, market: "Marknad", odds, outcome,
});
const cut = (match: number): Leg => ({ ...leg(match, 2), selection: "Spelare Ett - Över 1.5 -", odds: null });
const slip = (ref: string, type: string, legs: Leg[], payoutKr = 0): Slip => ({
  date: "10/01/2026 18:00:00", ref, type, stakeKr: 100, payoutKr, legs,
});
const stored = (s: Slip, over: Partial<StoredBet> = {}): StoredBet =>
  ({ id: s.ref, ...slipToRecord(s).data, odds: oldOdds(s), ...over }) as StoredBet;

const builder = slip("A1", "Dubblar", [leg(1, 3), leg(1, 3), leg(2, 2)]);
const plain = slip("A2", "Dubblar", [leg(3, 2), leg(4, 2)]);
const unknown = slip("A3", "Dubblar", [leg(5, 2), cut(6)]);

describe("planComboOdds", () => {
  it("ger nytt odds bara där regeln ändrar något", () => {
    const slips = [builder, plain, unknown, slip("A4", "Singlar", [leg(7, 2), leg(7, 2)])];
    const plan = planComboOdds(slips, slips.map((s) => stored(s)));
    expect(plan.changes.map((c) => [c.bet.id, c.from, c.to, c.why])).toEqual([
      ["A1", 18, 6, "bygge"],
      ["A3", 2, 1.01, "okänt"],
    ]);
    expect(plan).toMatchObject({ unchanged: 1, edited: [], glued: [], open: [] });
  });

  it("en vinst med okänt odds får utbetalning delat med insats", () => {
    const won = slip("A5", "Dubblar", [leg(5, 2, "Vinnande"), cut(6)], 370);
    expect(planComboOdds([won], [stored(won)]).changes).toMatchObject([{ from: 2, to: 3.7, why: "utbetalning" }]);
  });

  it("rör inte odds som någon har ändrat", () => {
    const plan = planComboOdds([builder], [stored(builder, { odds: 5.5 })]);
    expect(plan.changes).toEqual([]);
    expect(plan.edited.map((b) => b.id)).toEqual(["A1"]);
  });

  it("räknar en rad som redan har rätt odds som klar", () => {
    expect(planComboOdds([builder], [stored(builder, { odds: 6 })])).toMatchObject({ changes: [], edited: [], unchanged: 1 });
  });

  it("rör inte rader med påklistrade ben, och inte kuponger utan rad", () => {
    const seven = slip("A6", "7-val", [leg(8, 2), leg(9, 2)]);
    const glued = { ...builder, legs: [...builder.legs, ...seven.legs] };
    const plan = planComboOdds([builder, seven, plain], [stored(glued)]);
    expect(plan.changes).toEqual([]);
    expect(plan.glued.map((b) => b.id)).toEqual(["A1"]);
  });

  it("en kupong som var öppen i utdraget får inget okänt odds: utbetalningen saknas där", () => {
    const open = slip("A7", "Dubblar", [leg(5, 2, "Pågående"), cut(6)]);
    const plan = planComboOdds([open], [stored(open, { outcome: "win" })]);
    expect(plan.changes).toEqual([]);
    expect(plan.open.map((b) => b.id)).toEqual(["A7"]);
  });
});

describe("payoutCheck", () => {
  it("jämför bara vunna kombinationer utan annullerade ben", () => {
    const won = (ref: string, payoutKr: number, last = "Vinnande") =>
      slip(ref, "Dubblar", [leg(1, 3, "Vinnande"), leg(1, 3, "Vinnande"), leg(2, 2, last)], payoutKr);
    const slips = [won("B1", 600), won("B2", 650), won("B3", 300, "Annullerat"), won("B4", 420), plain];
    expect(payoutCheck(slips, () => 6)).toEqual({ won: 3, known: 3, hits: 2, low: 0, high: 1 });
    expect(payoutCheck(slips, () => null)).toEqual({ won: 3, known: 0, hits: 0, low: 0, high: 0 });
    expect(payoutCheck(slips, () => 2)).toMatchObject({ hits: 0, low: 3 });
  });
});
