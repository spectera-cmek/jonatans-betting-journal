import { describe, expect, it } from "vitest";
import { cs2Facit, findByName, footballFacit, nbaFacit, overUnderResult, sameName, type Cs2Result, type NbaBox } from "../lib/dataset/facit";
import type { FixtureRow } from "../lib/dataset/archive";
import type { MatchEvent } from "../lib/matchData";

const names = (...list: string[]) => list.map((name) => ({ name }));

describe("findByName", () => {
  it("OddsPapis 'Efternamn, Förnamn' hittar 'Förnamn Efternamn'", () => {
    const squad = names("Åke Öström", "Bjørn Ægir", "Luka Perić", "Jean-Pierre Noël", "Ola Norén");
    expect(findByName("Ostrom, Ake", squad)).toBe(0);
    expect(findByName("Aegir, Bjorn", squad)).toBe(1);
    expect(findByName("Peric, Luka", squad)).toBe(2);
    expect(findByName("Noel, Jean Pierre", squad)).toBe(3);
    expect(findByName("Ola Noren", names("Norén, Ola"))).toBe(0);
  });

  it("dubbla efternamn, Jr och initialer i förnamnet", () => {
    expect(findByName("Silva Pereira, Rui", names("Rui Silva", "Ola Norén"))).toBe(0);
    expect(findByName("Berg, Tor", names("Tor Berg Jr."))).toBe(0);
    expect(findByName("Berg, TJ", names("T.J. Berg"))).toBe(0);
    expect(findByName("Norén, Ola", names("O. Norén"))).toBe(0);
    expect(findByName("Norén, Alexander", names("Alex Norén"))).toBe(0);
  });

  it("två med samma efternamn och initial ger ingen träff", () => {
    expect(findByName("Norén, O.", names("Ola Norén", "Olle Norén"))).toBeNull();
    expect(findByName("Norén, Ola", names("Ola Norén", "Ola Norén"))).toBeNull();
    expect(findByName("Silva, Rui", names("Rui Costa Silva", "Rui Mota Silva"))).toBeNull();
  });

  it("annat förnamn med samma initial eller bara ett gemensamt namn är inte samma spelare", () => {
    expect(findByName("Norén, Ola", names("Oskar Norén"))).toBeNull();
    expect(findByName("Norén, Ola", names("Ola Berg"))).toBeNull();
    expect(findByName("Ola", names("Ola Norén"))).toBeNull();
  });
});

describe("overUnderResult", () => {
  it("heltalslinje kan ge push, kvartslinje halv vinst", () => {
    expect(overUnderResult(3, 3)).toEqual({ over: "push", under: "push" });
    expect(overUnderResult(3, 2.75)).toEqual({ over: "half_win", under: "half_loss" });
    expect(overUnderResult(3, 2.5)).toEqual({ over: "win", under: "loss" });
  });
});

const event = (p: Partial<MatchEvent> = {}): MatchEvent => ({
  id: 77,
  startAt: new Date("2026-03-01T15:00:00Z"),
  status: "finished",
  statusDescription: "FT",
  homeTeam: { id: 1, name: "Norrby Bears", shortName: null },
  awayTeam: { id: 2, name: "Söder Hawks", shortName: null },
  homeScore: 3,
  awayScore: 1,
  homeScoreFinal: 3,
  awayScoreFinal: 1,
  tournamentName: null,
  uniqueTournamentId: null,
  seasonId: null,
  round: null,
  ...p,
});

const stat = (name: string, value: number) => ({ name, value, displayValue: String(value) });
const teamBlock = (homeAway: string, shots: number, corners: number) => ({
  homeAway,
  team: { id: homeAway === "home" ? "1" : "2" },
  statistics: [stat("totalShots", shots), stat("wonCorners", corners), stat("redCards", homeAway === "home" ? 1 : 0)],
});
const summary = (homeShots = 14, awayShots = 9) => ({
  header: { id: "77", competitions: [{ competitors: [{ homeAway: "home", team: { id: "1" } }, { homeAway: "away", team: { id: "2" } }] }] },
  boxscore: { teams: [teamBlock("home", homeShots, 7), teamBlock("away", awayShots, 2)] },
  rosters: [
    {
      homeAway: "home",
      roster: [
        { starter: true, athlete: { id: "10", displayName: "Ola Norén" }, stats: [stat("appearances", 1), stat("totalShots", 4), stat("redCards", 1), stat("yellowCards", 0)] },
        { starter: false, athlete: { id: "11", displayName: "Bo Bänk" }, stats: [stat("appearances", 0), stat("totalShots", 0)] },
      ],
    },
  ],
});

describe("footballFacit", () => {
  it("fasta nycklar, saknad statistik saknar nyckel och bänkspelare får inga siffror", () => {
    const f = footballFacit("fx1", false, event(), summary());
    expect(f.skip).toBeNull();
    expect(f.score).toEqual({ home: 3, away: 1 });
    expect(f.sourceStart).toBe("2026-03-01T15:00:00.000Z");
    expect(f.team).toEqual({ corners: { home: 7, away: 2 }, shots: { home: 14, away: 9 }, red: { home: 1, away: 0 } });
    expect(f.players[0]).toEqual({ name: "Ola Norén", id: "10", side: "home", started: true, played: true, stats: { shots: 4, red: 1, yellow: 0 } });
    expect(f.players[1]).toMatchObject({ started: false, played: false, stats: {} });
  });

  it("omvända lag hos källan vänds rätt", () => {
    const f = footballFacit("fx1", true, event(), summary());
    expect(f.score).toEqual({ home: 1, away: 3 });
    expect(f.team.corners).toEqual({ home: 2, away: 7 });
    expect(f.players[0].side).toBe("away");
  });

  it("förlängning i fotboll ger skip", () => {
    const f = footballFacit("fx1", false, event({ homeScore: null, awayScore: null }), null);
    expect(f.skip).toBe("förlängning");
    expect(f.score).toBeNull();
    expect(f.team).toEqual({});
  });

  it("noll skott totalt betyder att statistiken saknas, inte att den är noll", () => {
    const f = footballFacit("fx1", false, event(), summary(0, 0));
    expect(f.team).toEqual({});
    expect(f.players[0].stats).toEqual({});
    expect(f.score).toEqual({ home: 3, away: 1 });
  });

  it("saknad boxscore eller tom lagstatistik gör inte nollor till spelarsiffror", () => {
    const none = { ...summary(), boxscore: {} };
    const empty = { ...summary(), boxscore: { teams: [{ homeAway: "home", statistics: [] }, { homeAway: "away", statistics: [] }] } };
    for (const s of [none, empty]) {
      const f = footballFacit("fx1", false, event(), s);
      expect(f.team).toEqual({});
      expect(f.players.map((p) => p.stats)).toEqual([{}, {}]);
    }
  });

  it("svar för en annan match ger fel", () => {
    expect(() => footballFacit("fx1", false, event({ id: 78 }), summary())).toThrow();
  });
});

const box: NbaBox = {
  id: 9,
  start: "2026-03-01T00:30:00.000Z",
  stints: null,
  home: 9,
  away: 3,
  players: [
    { id: 1, name: "Ola Norén", side: "home", starter: true, dnp: false, minutes: 30, fgm2: 2, fgm3: 1, ftm: 2, oreb: 1, dreb: 4, ast: 3 },
    { id: 2, name: "Bo Bänk", side: "home", starter: false, dnp: true, minutes: 0, fgm2: 0, fgm3: 0, ftm: 0, oreb: 0, dreb: 0, ast: 0 },
    { id: 3, name: "Per Berg", side: "away", starter: true, dnp: false, minutes: 12, fgm2: 0, fgm3: 1, ftm: 0, oreb: 0, dreb: 0, ast: 0 },
  ],
};

describe("nbaFacit", () => {
  it("NBA-poäng räknas ur skott", () => {
    const f = nbaFacit("fx2", false, box)!;
    expect(f.players[0].stats).toEqual({ pts: 9, reb: 5, ast: 3, threes: 1 });
    expect(f.players[1]).toMatchObject({ played: false, stats: {} });
    expect(f.score).toEqual({ home: 9, away: 3 });
  });

  it("noll minuter utan siffror räknas inte som spelat", () => {
    const idle = { id: 4, name: "Nils Noll", side: "home" as const, starter: false, dnp: false, minutes: 0, fgm2: 0, fgm3: 0, ftm: 0, oreb: 0, dreb: 0, ast: 0 };
    const last = (p: Partial<NbaBox["players"][number]>, stints: NbaBox["stints"] = null) =>
      nbaFacit("fx2", false, { ...box, stints, players: [...box.players, { ...idle, ...p }] })!.players[3];
    expect(last({})).toMatchObject({ played: false, stats: {} });
    expect(last({}, [{ homeIds: [1], awayIds: [3] }])).toMatchObject({ played: false, stats: {} });
    for (const stat of ["oreb", "dreb", "ast", "fga2", "fga3", "fta", "tov"] as const) expect(last({ [stat]: 1 }).played, stat).toBe(true);
    expect(last({}, [{ homeIds: [1, 4], awayIds: [3] }])).toMatchObject({ played: true, stats: { pts: 0, reb: 0, ast: 0, threes: 0 } });
    expect(last({ minutes: 1 }).played).toBe(true);
  });

  it("vänds rätt och underkänner en box som inte går ihop med resultatet", () => {
    const f = nbaFacit("fx2", true, box)!;
    expect(f.score).toEqual({ home: 3, away: 9 });
    expect(f.players[0].side).toBe("away");
    expect(nbaFacit("fx2", false, { ...box, home: 11 })).toBeNull();
    expect(nbaFacit("fx2", false, { ...box, home: 0, away: 0, players: [] })).toBeNull();
  });
});

const line = (playerId: number, teamId: number, kills: number) => ({ playerId, nickname: `spelare${playerId}`, teamId, kills, headshots: playerId === 1 ? 5 : null });
const match = (p: Partial<Cs2Result> = {}): Cs2Result => ({
  id: 5,
  status: "finished",
  startAt: new Date("2026-09-01T12:00:00Z"),
  format: "bo3",
  score1: 2,
  score2: 0,
  team1Id: 100,
  team2Id: 200,
  team1Name: "Norrby Bears",
  team2Name: "Söder Hawks",
  maps: [
    { mapNumber: 2, team1Id: 200, team2Id: 100, team1Rounds: 9, team2Rounds: 13, playerStats: [line(1, 100, 20), line(2, 200, 11)] },
    { mapNumber: 1, team1Id: 100, team2Id: 200, team1Rounds: 13, team2Rounds: 4, playerStats: [line(1, 100, 17), line(2, 200, 8)] },
  ],
  ...p,
});
const NOW = new Date("2026-09-20T00:00:00Z");
const fixture = (home = "Norrby Bears", away = "Söder Hawks"): FixtureRow => ({
  fixtureId: "fx3",
  sport: "cs2",
  competition: "cs2",
  homeId: 1,
  home,
  awayId: 2,
  away,
  start: "2026-09-01T12:00:00Z",
  startSource: "true",
  statusId: 2,
});
const straight = fixture();
const swapped = fixture("Söder Hawks", "Norrby Bears");

describe("cs2Facit", () => {
  it("kartans lag paras på id, inte på plats, och vänds sedan", () => {
    const f = cs2Facit(swapped, match(), NOW);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    expect(f.facit.score).toEqual({ home: 0, away: 2 });
    expect(f.facit.sourceStart).toBe("2026-09-01T12:00:00.000Z");
    expect(f.facit.maps.map((m) => [m.n, m.home, m.away])).toEqual([[1, 4, 13], [2, 9, 13]]);
    expect(f.facit.maps[1].players[0]).toEqual({ name: "spelare1", id: "1", side: "away", started: true, played: true, stats: { kills: 20, headshots: 5 } });
    expect(f.facit.maps[1].players[1].stats).toEqual({ kills: 11 });
  });

  it("riktningen läses ur lagnamnen som de står nu, och andra lag ger inget facit", () => {
    const f = cs2Facit(straight, match(), NOW);
    expect(f.ok && f.facit.score).toEqual({ home: 2, away: 0 });
    const other = cs2Facit(straight, match({ team2Name: "Väster Wolves" }), NOW);
    expect(other).toEqual({ ok: false, reason: "lagnamn eller tid stämmer inte med CS2-databasen" });
  });

  it("utan kartor blir skip, men en färsk match väntar", () => {
    const f = cs2Facit(straight, match({ maps: [], score1: null, score2: null }), NOW);
    expect(f.ok && f.facit.skip).toBe("utan kartor");
    expect(cs2Facit(straight, match({ maps: [] }), new Date("2026-09-02T00:00:00Z")).ok).toBe(false);
  });

  it("ofärdig match, saknad karta, halv karta och okänt lag ger inget facit", () => {
    const reason = (m: Cs2Result) => {
      const f = cs2Facit(straight, m, NOW);
      return f.ok ? null : f.reason;
    };
    expect(reason(match({ status: "live" }))).toBe("inte färdigspelad");
    expect(reason(match({ maps: match().maps.slice(0, 1) }))).toBe("kartorna stämmer inte med matchresultatet");
    expect(reason(match({ score1: null, score2: null, maps: match().maps.slice(0, 1) }))).toBe("kartorna stämmer inte med matchresultatet");
    expect(reason(match({ maps: [{ ...match().maps[0], team1Rounds: 7, team2Rounds: 5 }] }))).toBe("oavslutad karta");
    expect(reason(match({ team1Id: 300 }))).toBe("kartans lag går inte att para");
  });
});

describe("sameName", () => {
  it.each(["O. Norén", "Ola Norén", "Norén Ola", "Norén, Ola", "Norén", "Ola Noren"])("%s är Norén, Ola", (read) => {
    expect(sameName(read, "Norén, Ola")).toBe(true);
  });

  it.each(["Ola Norén OT", "Ola Norén PR", "Ola Norén Blocked", "Ola Norén Fantasy", "Ola Norén, Per Berg", "Ola Per Norén", "Ola", "Oskar Norén"])(
    "%s är inte Norén, Ola",
    (read) => {
      expect(sameName(read, "Norén, Ola")).toBe(false);
    },
  );

  it("en ensam bokstav är initial bara i det lästa namnet", () => {
    expect(sameName("Ola Norén", "O. Norén")).toBe(false);
    expect(sameName("Ola Norén", "Norén, O")).toBe(false);
    expect(sameName("O. Norén", "O. Norén")).toBe(true);
    expect(sameName("O. Norén", "Ola Norén")).toBe(true);
  });

  it("ett CS2-namn måste vara lika", () => {
    expect(sameName("w0la", "w0la")).toBe(true);
    expect(sameName("W0LA", "w0la")).toBe(true);
    expect(sameName("w0l", "w0la")).toBe(false);
    expect(sameName("w", "w0la")).toBe(false);
  });
});
