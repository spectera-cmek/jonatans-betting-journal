import { describe, it, expect } from "vitest";
import { auditBet, summarize, type AuditInput } from "../scripts/auditSettlements";

const base: AuditInput = {
  bet: {
    id: "b1",
    event: "Arsenal vs Chelsea",
    selection: "Över 2.25",
    market: "totals",
    selectionSide: "over",
    line: 2.25,
    marketCategory: "Totalt",
    marketScope: "match",
    betType: "single",
    eventKind: "match",
    sport: "Football",
    homeTeam: "Arsenal",
    awayTeam: "Chelsea",
    legs: null,
    odds: 2,
    stakeUnits: 2,
    outcome: "loss",
    profitUnits: -2,
  },
  settlement: { source: "espn", toOutcome: "loss", reason: "1-1 via ESPN" },
  score: { homeScore: 1, awayScore: 1 },
};
const run = (bet: Partial<AuditInput["bet"]> = {}, rest: Partial<AuditInput> = {}) =>
  auditBet({ ...base, ...rest, bet: { ...base.bet, ...bet } });

describe("auditBet", () => {
  it("hittar kvartslinje rättad som hel förlust", () => {
    expect(run()).toMatchObject({ id: "b1", current: "loss", expected: "half_loss", diffUnits: 1 });
    expect(run()?.reasons).toContain("kvartslinje");
  });

  it("hoppar över manuella rättningar och redan korrekta utfall", () => {
    expect(run({}, { settlement: { ...base.settlement, source: "manual" } })).toBeNull();
    expect(run({ outcome: "half_loss", profitUnits: -1 }, { settlement: { ...base.settlement, toOutcome: "half_loss" } })).toBeNull();
  });

  it("hittar marknad som inte längre får autorättas", () => {
    const hit = run({ selection: "Över 9.5 hörnor", line: 9.5, marketCategory: "Hörnor" });
    expect(hit).toMatchObject({ expected: null, diffUnits: null });
    expect(hit?.reasons).toContain("marknad");
  });

  it("hittar fel match", () => {
    const hit = run(
      { selection: "Över 2.5", line: 2.5, outcome: "win", profitUnits: 2 },
      { settlement: { source: "cron", toOutcome: "win", reason: "6-7 via ESPN" } }
    );
    expect(hit?.reasons).toContain("match");
    expect(hit).toMatchObject({ expected: "loss", diffUnits: -4 });
  });

  it("flaggar när matchvalet inte längre ger något resultat", () => {
    const hit = run({ selection: "Över 2.5", line: 2.5 }, { score: null });
    expect(hit).toMatchObject({ expected: null });
    expect(hit?.reasons).toContain("match");
  });

  it("hittar sida som texten motsäger", () => {
    const hit = run(
      { market: "h2h", selectionSide: "home", line: null, selection: "Chelsea", marketCategory: "Matchvinnare", outcome: "win", profitUnits: 2 },
      { score: { homeScore: 2, awayScore: 1 }, settlement: { source: "espn", toOutcome: "win", reason: "2-1 via ESPN" } }
    );
    expect(hit?.reasons).toContain("sida");
    expect(hit).toMatchObject({ expected: "loss", diffUnits: -4 });
  });

  it("summerar antal och skillnad", () => {
    const rows = [run()!, run({ marketCategory: "Hörnor" })!];
    expect(summarize(rows)).toMatchObject({ count: 2, unknown: 1, diffUnits: 1 });
  });
});
