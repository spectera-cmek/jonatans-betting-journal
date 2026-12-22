import { describe, it, expect } from "vitest";
import { serializeBet, serializeBetList } from "../lib/types";

const row = {
  id: "1",
  placedAt: new Date("2026-08-24T18:10:00Z"),
  eventAt: null,
  sportKey: null,
  sport: null,
  league: null,
  event: "A - B",
  homeTeam: null,
  awayTeam: null,
  market: "h2h",
  marketCategory: null,
  marketScope: null,
  eventKind: "match",
  tournamentStage: null,
  selection: "A",
  selectionSide: "home",
  line: null,
  betType: "single",
  odds: 2,
  closingOdds: 1.8,
  boosted: false,
  stakeUnits: 1,
  outcome: "pending",
  profitUnits: null,
  externalRef: null,
  resultProvider: null,
  resultEventRef: null,
  bookmaker: null,
  tipster: null,
  notes: null,
  legs: null,
  gradedAt: null,
  createdAt: new Date("2026-08-24T18:10:00Z"),
};

describe("serialisering av boostade spel", () => {
  it("skickar med flaggan och räknar aldrig CLV", () => {
    const boosted = { ...row, boosted: true };
    expect(serializeBet(boosted)).toMatchObject({ boosted: true, clvPct: null });
    expect(serializeBetList(boosted).clvPct).toBeNull();
    expect(serializeBet(row).clvPct).toBeCloseTo(11.11, 1);
  });
});
