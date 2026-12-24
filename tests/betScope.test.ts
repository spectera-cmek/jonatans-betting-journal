import { describe, expect, it } from "vitest";
import { outOfScope } from "../lib/betScope";

const bet = (over: Partial<Parameters<typeof outOfScope>[0]> = {}) => ({
  sport: "Esports",
  league: null,
  event: "Norrby vs Söder",
  market: "moneyline",
  selection: "Norrby",
  ...over,
});

const OTHER = "annat spel än CS2";

describe("outOfScope", () => {
  it("andra spel och deras ligor är inte CS2", () => {
    for (const name of ["LoL", "League of Legends", "LEC", "LCK", "LPL", "LCS", "LTA", "MSI", "CBLOL", "Rift Legends", "Demacia Cup", "Valorant", "VCT", "Dota 2"]) {
      expect(outOfScope(bet({ league: name })), name).toBe(OTHER);
    }
  });

  it("alla textfält räknas, oavsett skiftläge", () => {
    expect(outOfScope(bet({ event: "Norrby vs Söder (lol)" }))).toBe(OTHER);
    expect(outOfScope(bet({ market: "VALORANT: matchvinnare" }))).toBe(OTHER);
    expect(outOfScope(bet({ selection: "Norrby, Dota" }))).toBe(OTHER);
  });

  it("bara hela ord", () => {
    expect(outOfScope(bet({ event: "Lollipop vs Electra", league: "CS2 Elite" }))).toBeNull();
    expect(outOfScope(bet())).toBeNull();
  });

  it("basket: bara NBA eller tom liga", () => {
    const basket = (league: string | null) => outOfScope(bet({ sport: "Basketball", league }));
    for (const league of [null, "", "NBA", "nba", "NBA Playoffs"]) expect(basket(league), String(league)).toBeNull();
    for (const league of ["WNBA", "Euroleague", "NBAx", "SBL NBA"]) expect(basket(league), league).toBe("annan liga än NBA");
  });

  it("andra sporter rörs inte", () => {
    expect(outOfScope(bet({ sport: "Football", league: "MSI Cup" }))).toBeNull();
    expect(outOfScope(bet({ sport: null, league: "LEC" }))).toBeNull();
  });
});
