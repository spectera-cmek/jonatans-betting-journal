import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMatchTicker, parseTournamentMatches, planNewMatches, type LpMatch } from "../lib/cs2/liquipedia";

const ticker = readFileSync("tests/fixtures/cs2/liquipedia-matches.html", "utf8");
const stage3 = readFileSync("tests/fixtures/cs2/liquipedia-stage3.html", "utf8");

describe("Liquipedia:Matches", () => {
  it("läser tid, lag, BoN och turneringssida ur matchkorten", () => {
    const cards = parseMatchTicker(ticker);
    expect(cards[0]).toEqual({
      startAt: new Date("2026-12-04T04:00:00Z"),
      team1: "G2 Esports",
      team2: "Legacy",
      bestOf: 3,
      tournamentPage: "PGL/2026/Singapore/Stage 3",
    });
    expect(cards.map((c) => `${c.team1}–${c.team2}`)).toContain("FUT Esports–Team Spirit");
  });

  it("hoppar över kort där lagen inte är klara", () => {
    expect(parseMatchTicker(ticker).some((c) => c.team1 === "TBD" || c.team2 === "TBD")).toBe(false);
  });
});

describe("turneringssidans matchrutor", () => {
  it("ger HLTV:s match-id, tid, lag och BoN", () => {
    expect(parseTournamentMatches(stage3)).toContainEqual({
      hltvId: 2400776,
      startAt: new Date("2026-12-04T09:00:00Z"),
      team1: "FUT Esports",
      team2: "Team Spirit",
      bestOf: 3,
    });
  });

  it("utelämnar rutor utan HLTV-länk", () => {
    const ids = parseTournamentMatches(stage3).map((m) => m.hltvId);
    expect(ids).toEqual([2400776, 2400757]);
  });
});

describe("planNewMatches", () => {
  const now = new Date("2026-12-04T03:00:00Z");
  const teams = [
    { id: 11111, name: "FUT Esports", tracked: false },
    { id: 7020, name: "Spirit", tracked: true },
    { id: 5995, name: "G2", tracked: true },
  ];
  const m = (o: Partial<LpMatch>): LpMatch => ({ hltvId: 1, startAt: new Date("2026-12-04T09:00:00Z"), team1: "FUT Esports", team2: "Team Spirit", bestOf: 3, ...o });

  it("skapar en saknad match med HLTV:s id och lagens id", () => {
    expect(planNewMatches([m({ hltvId: 2400776 })], new Set(), teams, now)).toEqual([
      {
        id: 2400776,
        startAt: new Date("2026-12-04T09:00:00Z"),
        format: "bo3",
        team1Id: 11111,
        team2Id: 7020,
        team1Name: "FUT Esports",
        team2Name: "Team Spirit",
        status: "scheduled",
      },
    ]);
  });

  it("rör aldrig en match som redan finns", () => {
    expect(planNewMatches([m({ hltvId: 2400776 })], new Set([2400776]), teams, now)).toEqual([]);
  });

  it("bara inom 48 h och med ett bevakat lag", () => {
    const later = m({ hltvId: 2, startAt: new Date("2026-12-06T04:00:00Z") });
    const untracked = m({ hltvId: 3, team1: "Okänt lag", team2: "Annat lag" });
    const started = m({ hltvId: 4, startAt: new Date("2026-12-04T01:30:00Z") });
    expect(planNewMatches([later, untracked, started], new Set(), teams, now)).toEqual([]);
  });

  it("okänt lag får null-id, okänt BoN blir bo3, tid saknas hoppas över", () => {
    const [row] = planNewMatches([m({ hltvId: 5, team1: "Okänt lag", bestOf: null })], new Set(), teams, now);
    expect(row.team1Id).toBeNull();
    expect(row.format).toBe("bo3");
    expect(planNewMatches([m({ hltvId: 6, startAt: null })], new Set(), teams, now)).toEqual([]);
  });
});
