import { describe, it, expect } from "vitest";
import { slipToRecord, type Leg, type Slip } from "../lib/bet365";
import { isSameMatchBuilder } from "../lib/betTaxonomy";
import { computeEdgeSegments, type EdgeBetInput } from "../lib/edge";

// Påhittade spel. Utdraget upprepar det kombinerade oddset på varje ben.
const leg = (selection: string, event: string, market: string, odds = 5): Leg => ({
  selection: `${selection} - ${odds.toFixed(2)}`,
  event: `${event} (${market})`,
  market,
  odds,
  outcome: "Vinnande",
});
const slip = (type: string, legs: Leg[]): Slip => ({
  date: "10/01/2026 18:00:00", ref: "X1", type, stakeKr: 100, payoutKr: 500, legs,
});
const foul = leg("Spelare A: 2+ fouls", "Lag A v Lag B", "Spelare - Gjorda fouls");
const corners = leg("Över 4 hörnor för Lag B", "Lag A v Lag B", "Bortalag - Totalt antal hörnor");

describe("bet365-importen: Singlar med flera ben", () => {
  it("på samma match blir bet builder i kategorin Kombination", () => {
    expect(slipToRecord(slip("Singlar", [foul, corners])).data).toMatchObject({
      betType: "betbuilder", marketCategory: "Kombination", marketScope: "match", market: "other",
    });
  });

  it("behåller odds, insats och utbetalning", () => {
    expect(slipToRecord(slip("Singlar", [foul, corners])).data).toMatchObject({
      odds: 5, stakeUnits: 1, profitUnits: 4, outcome: "win",
    });
  });

  it("ett ben är fortfarande en singel med benets kategori", () => {
    expect(slipToRecord(slip("Singlar", [foul])).data).toMatchObject({
      betType: "single", marketCategory: "Kort & fouls", marketScope: "player",
    });
  });

  // En kupongtyp parsern inte känner igen får sina ben påklistrade på singeln före.
  it("ben från andra matcher gör ingen bet builder", () => {
    const other = leg("Lag C", "Lag C v Lag D", "Fulltidsresultat", 2);
    expect(slipToRecord(slip("Singlar", [foul, other])).data.betType).toBe("single");
    expect(slipToRecord(slip("Singlar", [foul, corners, other])).data.betType).toBe("single");
  });

  it("Dubblar är fortfarande en kombination", () => {
    const other = leg("Lag C", "Lag C v Lag D", "Fulltidsresultat", 2);
    expect(slipToRecord(slip("Dubblar", [foul, other])).data.betType).toBe("accumulator");
  });
});

describe("bet365-importen: kombinationer", () => {
  const assists = leg("Spelare A - 7+ assists", "Lag A @ Lag B", "Assists", 2);
  const winner = leg("Lag C", "Lag C v Lag D", "Fulltidsresultat", 3);
  const total = leg("Över 2.5", "Lag E v Lag F", "Totalt antal mål", 1.5);

  it.each([
    ["Dubblar", [assists, winner]],
    ["Tripplar", [assists, winner, total]],
    ["Tripplar", [total, winner, assists]],
  ])("%s får kategorin Kombination oavsett första benet", (type, legs) => {
    expect(slipToRecord(slip(type, legs)).data).toMatchObject({
      betType: "accumulator", marketCategory: "Kombination", marketScope: "match", market: "other",
    });
  });

  it("med alla ben på samma match är fortfarande en kombination, inte en bet builder", () => {
    expect(slipToRecord(slip("Dubblar", [foul, corners])).data).toMatchObject({
      betType: "accumulator", marketCategory: "Kombination", marketScope: "match",
    });
  });

  it("behåller odds, insats och utbetalning", () => {
    expect(slipToRecord(slip("Tripplar", [assists, winner, total])).data).toMatchObject({
      odds: 9, stakeUnits: 1, profitUnits: 4, outcome: "win",
    });
  });
});

describe("isSameMatchBuilder", () => {
  it("kräver minst två ben med samma kända match", () => {
    expect(isSameMatchBuilder([foul, corners])).toBe(true);
    expect(isSameMatchBuilder([{ event: "Lag A vs Lag B" }, { event: "lag a vs lag b " }])).toBe(true);
    expect(isSameMatchBuilder([foul])).toBe(false);
    expect(isSameMatchBuilder([])).toBe(false);
    expect(isSameMatchBuilder([{ event: "" }, { event: null }])).toBe(false);
    expect(isSameMatchBuilder([foul, { event: null }])).toBe(false);
  });
});

describe("bet builder räknas inte som singel", () => {
  const rows = (betType: string): EdgeBetInput[] =>
    Array.from({ length: 40 }, () => ({ odds: 5, stakeUnits: 1, outcome: "loss" as const, betType }));

  it.each(["betbuilder", "accumulator", "combo"])("segmentet Typ: %s", (betType) => {
    const typ = computeEdgeSegments(rows(betType), 40).leaks.filter((s) => s.dim === "Typ");
    expect(typ.map((s) => s.key)).toEqual(["Ackumulator"]);
  });
});
