import { describe, it, expect } from "vitest";
import { matchPlayer, matchTeam, matchTeams, skipReason } from "../lib/cs2/propsMatch";

const TEAMS = [
  { id: 4608, name: "Natus Vincere" },
  { id: 6667, name: "FaZe" },
];

describe("lag ur bokens skärmdump", () => {
  it("klarar Team-/Esports-prefix, alias och stavning", () => {
    expect(matchTeam("Team Vitality", [{ id: 1, name: "Vitality" }])).toBe(1);
    expect(matchTeam("Falcons", [{ id: 2, name: "Team Falcons" }])).toBe(2);
    expect(matchTeam("NAVI", TEAMS)).toBe(4608);
    expect(matchTeam("FaZe Clan", TEAMS)).toBe(6667);
    expect(matchTeam("G2 Esports", [{ id: 5995, name: "G2" }])).toBe(5995);
    expect(matchTeam("Astralis", TEAMS)).toBeNull();
  });

  it("känner igen Kambis egna namn på 1win och MIBR", () => {
    expect(matchTeam("1w Team", [{ id: 1, name: "Aurora" }, { id: 10621, name: "1win" }])).toBe(10621);
    expect(matchTeam("Made in Brazil", [{ id: 2, name: "Nemiga" }, { id: 9215, name: "MIBR" }])).toBe(9215);
    expect(matchTeam("Aurora Gaming", [{ id: 1, name: "Aurora" }, { id: 10621, name: "1win" }])).toBe(1);
  });

  it("det okända namnet blir motståndaren när det andra känns igen", () => {
    const m = matchTeams(["Spirit", "BetBoom Team", "Spirit"], [
      { id: 7020, name: "Spirit" },
      { id: 12345, name: "BETBOOM" },
    ]);
    expect(m.get("Spirit")).toBe(7020);
    expect(m.get("BetBoom Team")).toBe(12345);
    // Två okända namn gissas inte.
    expect(matchTeams(["A", "B"], TEAMS).size).toBe(0);
  });

  it("spelare matchas på nick", () => {
    const players = [
      { id: 11893, nickname: "ZywOo" },
      { id: 7998, nickname: "ropz" },
    ];
    expect(matchPlayer("zywoo", players)).toBe(11893);
    expect(matchPlayer("Vitality.ZywOo", players)).toBe(11893);
    expect(matchPlayer("s1mple", players)).toBeNull();
  });
});

describe("vilka rader som sparas", () => {
  const base = { playerId: null, teamId: null, line: null, overOdds: 1.9, underOdds: 1.9 };
  it("spelar- och lagmarknader kräver spelare respektive lag", () => {
    expect(skipReason({ ...base, market: "kills", line: 34.5 })).toBe("spelaren hittades inte i trupperna");
    expect(skipReason({ ...base, market: "kills", line: 34.5, playerId: 1 })).toBeNull();
    expect(skipReason({ ...base, market: "match_winner" })).toBe("laget kändes inte igen");
    expect(skipReason({ ...base, market: "match_winner", teamId: 1 })).toBeNull();
  });
  it("totaler och handikapp kräver linje, allt kräver odds", () => {
    expect(skipReason({ ...base, market: "rounds" })).toBe("linje saknas");
    expect(skipReason({ ...base, market: "total_maps", line: 2.5 })).toBeNull();
    expect(skipReason({ ...base, market: "map_handicap", teamId: 1 })).toBe("linje saknas");
    expect(skipReason({ ...base, market: "rounds", line: 21.5, overOdds: null, underOdds: null })).toBe("odds saknas");
    expect(skipReason({ ...base, market: "other" })).toBe("marknaden finns inte i modellen");
  });
});

import { exactTeam } from "../lib/cs2/propsMatch";

describe("exactTeam — samma lag, inte ett akademilag", () => {
  const teams = [
    { id: 7020, name: "Spirit" },
    { id: 5995, name: "G2" },
    { id: 4608, name: "Natus Vincere" },
    { id: 9565, name: "Aurora" },
  ];
  it("tål Team/Gaming/Esports och kända alias", () => {
    expect(exactTeam("Team Spirit", teams)).toBe(7020);
    expect(exactTeam("Aurora Gaming", teams)).toBe(9565);
    expect(exactTeam("NAVI", teams)).toBe(4608);
  });
  it("parar inte ett akademi- eller damlag med huvudlaget", () => {
    expect(exactTeam("Spirit Academy Green", teams)).toBeNull();
    expect(exactTeam("G2 Ares", teams)).toBeNull();
  });
});

import { sameVariant } from "../lib/cs2/propsMatch";

describe("andralag är aldrig A-laget", () => {
  const navi = { id: 4608, name: "Natus Vincere" };
  const junior = { id: 11861, name: "NAVI Junior" };
  it("Natus Vincere Junior är inte Natus Vincere (2401110, 2026-12-21)", () => {
    expect(matchTeam("Natus Vincere Junior", [navi])).toBeNull();
    expect(matchTeam("Natus Vincere Junior", [navi, junior])).toBe(junior.id);
    expect(exactTeam("Natus Vincere Junior", [navi, junior])).toBe(junior.id);
    expect(matchTeam("Natus Vincere", [junior, navi])).toBe(navi.id);
    expect(matchTeam("Natus Vincere", [junior])).toBeNull();
  });
  it.each([["MOUZ NXT", "MOUZ"], ["Spirit Academy", "Team Spirit"], ["G2 Ares", "G2"], ["Imperial fe", "Imperial"], ["BIG Academy", "BIG"], ["Astralis Talent", "Astralis"]])("%s är inte %s", (a, b) => {
    expect(matchTeam(a, [{ id: 1, name: b }])).toBeNull();
    expect(matchTeam(b, [{ id: 1, name: a }])).toBeNull();
    expect(sameVariant(a, b)).toBe(false);
  });
  it("ett lag som bara heter ett av orden behåller sitt namn", () => {
    expect(matchTeam("Ares", [{ id: 1, name: "Ares" }])).toBe(1);
    expect(exactTeam("Team Rising", [{ id: 1, name: "Rising" }])).toBe(1);
  });
});
