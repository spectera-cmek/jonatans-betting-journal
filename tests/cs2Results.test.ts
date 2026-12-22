import { describe, expect, it } from "vitest";
import { isSyntheticId, syntheticId } from "../lib/cs2/results/ids";

describe("syntetiska id", () => {
  it("lägger bo3.gg-id ovanpå 1 000 000 000", () => {
    expect(syntheticId(194128)).toBe(1_000_194_128);
  });

  it("skiljer HLTV-id från syntetiska", () => {
    expect(isSyntheticId(245394)).toBe(false);
    expect(isSyntheticId(2400757)).toBe(false);
    expect(isSyntheticId(syntheticId(1))).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { Bo3Client, quoteSteamIds, type Bo3Transport } from "../lib/cs2/results/bo3";

const bo3Fixture = (name: string) => readFileSync(`tests/fixtures/cs2/bo3/${name}`, "utf8");
/** Som bo3.gg svarar: steam-id som obeciterade 17-siffriga tal. */
const rawBo3 = (name: string) => bo3Fixture(name).replace(/"steam_id_64": "(\d+)"/g, '"steam_id_64": $1');

describe("bo3.gg-klienten", () => {
  it("behåller 17-siffriga steam-id exakt", () => {
    expect(JSON.parse(quoteSteamIds('{"steam_id_64":76561198160709585}')).steam_id_64).toBe("76561198160709585");
    expect(JSON.parse(quoteSteamIds('{"steam_id_64": 76561198160709585, "x": 1}')).steam_id_64).toBe("76561198160709585");
  });

  it("läser spelarnas scoreboard för en karta", async () => {
    const urls: string[] = [];
    const fake: Bo3Transport = async (url) => {
      urls.push(url);
      return { status: 200, body: rawBo3("players-194128.json") };
    };
    const players = await new Bo3Client(fake, 0).players(194128);
    expect(urls).toEqual(["https://api.bo3.gg/api/v1/games/194128/players_stats"]);
    expect(players).toHaveLength(10);
    const sjuush = players.find((p) => p.steam_profile.nickname === "sjuush")!;
    expect(sjuush).toMatchObject({ kills: 15, death: 16 });
    expect(sjuush.steam_profile.steam_id_64).toBe("76561198160709585");
  });

  it("säger ifrån när bo3.gg inte svarar 200", async () => {
    const fake: Bo3Transport = async () => ({ status: 403, body: "Attention Required" });
    await expect(new Bo3Client(fake, 0).players(1)).rejects.toThrow("bo3.gg 403");
  });

  it("sidar dagslistan och räknar anropen", async () => {
    const day = JSON.parse(bo3Fixture("matches-2026-12-03.json"));
    const fake: Bo3Transport = async (url) => ({ status: 200, body: JSON.stringify(url.includes("offset]=0") ? day : { total: day.total, results: [] }) });
    const client = new Bo3Client(fake, 0);
    const rows = await client.finishedMatches(new Date("2026-12-03T00:00:00Z"), new Date("2026-12-04T00:00:00Z"));
    expect(rows.length).toBe(day.results.length);
    expect(rows.find((r) => r.slug === "aurora-gaming-vs-nip-03-12-2026")).toMatchObject({ team1_score: 1, team2_score: 2, bo_type: 3 });
    expect(client.calls).toBe(1);
  });
});

import { mapRounds, parseWikitextMatches } from "../lib/cs2/results/liquipedia";

describe("Liquipedias matchmallar (wikitext)", () => {
  const stage3 = parseWikitextMatches(readFileSync("tests/fixtures/cs2/lp-stage3.wiki", "utf8"));
  const sa4 = parseWikitextMatches(readFileSync("tests/fixtures/cs2/lp-eslcl-sa4.wiki", "utf8"));

  it("läser HLTV-id, lag, tid och kartor med HLTV:s kart-id", () => {
    const bb = stage3.find((m) => m.hltvId === 2400757)!;
    expect(bb).toMatchObject({ opponent1: "bb team", opponent2: "nemiga", finished: true, walkover: false, bestOf: 3 });
    expect(bb.date).toEqual(new Date("2026-12-02T04:00:00Z"));
    expect(bb.maps.map((m) => m.statsId)).toEqual([245394, 245398, 245403]);
    expect(bb.maps[0]).toEqual({ mapName: "inferno", finished: true, t1FirstSide: "ct", t1t: 7, t1ct: 6, t2t: 6, t2ct: 0, statsId: 245394 });
    expect(bb.maps[2].mapName).toBe("dust2");
  });

  it("utelämnar ospelade kartor", () => {
    const mouz = stage3.find((m) => m.hltvId === 2400759)!;
    expect(mouz.maps.map((m) => m.mapName)).toEqual(["ancient", "mirage"]);
    expect(mouz.bestOf).toBe(3);
  });

  it("räknar in övertidens halvlekar i sidornas rundor", () => {
    const ax = sa4.find((m) => m.hltvId === 2400955)!;
    expect(ax.maps.map((m) => m.statsId)).toEqual([245591, 245602, 245605]);
    expect(ax.maps[0]).toMatchObject({ mapName: "cache", t1t: 5, t1ct: 11, t2t: 6, t2ct: 13 });
    expect(mapRounds(ax.maps[0])).toEqual({ t1: 16, t2: 19 });
    expect(ax.date).toEqual(new Date("2026-12-03T22:00:00Z"));
  });

  it("räknar matchen som spelad när ett lag vunnit majoriteten av kartorna, även utan finished=true", () => {
    expect(sa4.find((m) => m.hltvId === 2400955)!.finished).toBe(true);
  });

  it("ger rundorna per lag för en karta", () => {
    expect(mapRounds(stage3.find((m) => m.hltvId === 2400757)!.maps[0])).toEqual({ t1: 13, t2: 6 });
  });

  it("lämnar kart-id tomt när stats= saknas", () => {
    const [m] = parseWikitextMatches("{{Match\n|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}\n|map1={{Map|map=Nuke|finished=true|t1firstside=t|t1t=7|t1ct=6|t2t=5|t2ct=6}}\n|hltv=123\n}}");
    expect(m.maps[0].statsId).toBeNull();
    expect(m.bestOf).toBe(1);
    expect(m.finished).toBe(true);
  });
});

import { LiquipediaClient } from "../lib/cs2/liquipedia";

describe("Liquipedia-klientens query-anrop", () => {
  it("hittar turneringssidan för ett HLTV-id och hämtar dess wikitext", async () => {
    const calls: Array<{ url: string; ua: string | null }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ua: new Headers(init?.headers).get("User-Agent") });
      const body = url.includes("list=search")
        ? { query: { search: [{ title: "PGL/2026/Singapore/Stage 3" }] } }
        : { query: { pages: { "1": { revisions: [{ slots: { main: { "*": "{{Match|hltv=1}}" } } }] } } } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const lp = new LiquipediaClient(fake, 0);
    expect(await lp.findHltvMatch(2400757)).toBe("PGL/2026/Singapore/Stage 3");
    expect(await lp.wikitext("PGL/2026/Singapore/Stage 3")).toBe("{{Match|hltv=1}}");
    expect(calls[0].url).toContain("action=query");
    expect(decodeURIComponent(calls[0].url)).toContain('insource:"hltv=2400757"');
    expect(calls[1].url).toContain("prop=revisions");
    expect(calls.every((c) => c.ua === "BettingTracker/1.0 (personal non-commercial model)")).toBe(true);
  });

  it("ger null när sökningen inte hittar matchen", async () => {
    const fake = (async () => new Response(JSON.stringify({ query: { search: [] } }), { status: 200 })) as typeof fetch;
    expect(await new LiquipediaClient(fake, 0).findHltvMatch(1)).toBeNull();
  });
});

import { BO3_RATING_FIT, checkMap, pairByMaps, ratingToHltv, roundsFromBo3 } from "../lib/cs2/results/check";
import type { Bo3GameDetail, Bo3MatchDetail, Bo3PlayerStat } from "../lib/cs2/results/bo3";
import type { LpWikiMatch } from "../lib/cs2/results/liquipedia";

const bo3Json = <T,>(name: string): T => JSON.parse(bo3Fixture(name)) as T;
const stage3Wiki = () => parseWikitextMatches(readFileSync("tests/fixtures/cs2/lp-stage3.wiki", "utf8"));

describe("finished=1 räknas som spelad karta", () => {
  it("tar med Aurora–NiP:s Dust II", () => {
    expect(stage3Wiki().find((m) => m.hltvId === 2400771)!.maps.map((m) => m.mapName)).toEqual(["mirage", "dust2", "nuke"]);
  });
});

/** checkMap-indata för en bo3.gg-karta, orienterad så att `team1Clan` är lag 1. */
function mapInput(game: Bo3GameDetail, players: Bo3PlayerStat[], team1Clan: string, lp: { t1t: number; t1ct: number; t2t: number; t2ct: number } | null, known: (p: Bo3PlayerStat) => boolean | null = () => null) {
  const t1 = game.winner_clan_name === team1Clan ? game.winner_clan_score! : game.loser_clan_score!;
  const t2 = game.winner_clan_name === team1Clan ? game.loser_clan_score! : game.winner_clan_score!;
  return {
    team1Rounds: lp ? lp.t1t + lp.t1ct : t1,
    team2Rounds: lp ? lp.t2t + lp.t2ct : t2,
    lpSides: lp,
    rounds: roundsFromBo3(game.game_rounds, team1Clan),
    players: players.map((p) => ({ teamSide: (p.clan_name === team1Clan ? 1 : 2) as 1 | 2, kills: p.kills, deaths: p.death, known: known(p) })),
  };
}

describe("kontroll av en bo3.gg-karta", () => {
  it("godkänner Aurora–NiP Mirage", () => {
    const lp = stage3Wiki().find((m) => m.hltvId === 2400771)!.maps[0];
    const input = mapInput(bo3Json("game-aurora-nip-mirage.json"), bo3Json("players-194128.json"), "Aurora Gaming", lp as never);
    expect(checkMap(input)).toBeNull();
  });

  it("stoppar kartan där bo3.gg dubblat alla siffror (245551)", () => {
    const lp = stage3Wiki().find((m) => m.hltvId === 2400771)!.maps[2];
    expect(checkMap(mapInput(bo3Json("game-aurora-nip-nuke.json"), bo3Json("players-194126.json"), "Aurora Gaming", lp as never))).toBe("kills");
  });

  it("stoppar kartan där bo3.gg har en annan matchs spelare (245486)", () => {
    const input = { ...mapInput(bo3Json("game-betboom-legacy-ancient.json"), bo3Json("players-194129.json"), "BB TEAM", null), team1Rounds: 10, team2Rounds: 13 };
    expect(["rundor", "spelare", "fel lag"]).toContain(checkMap(input));
  });

  it("stoppar en karta där för få spelare känns igen", () => {
    const lp = stage3Wiki().find((m) => m.hltvId === 2400771)!.maps[0];
    const input = mapInput(bo3Json("game-aurora-nip-mirage.json"), bo3Json("players-194128.json"), "Aurora Gaming", lp as never, (p) => (p.clan_name === "Aurora Gaming" ? p.steam_profile.nickname === "woxic" : true));
    expect(checkMap(input)).toBe("fel lag");
  });
});

describe("rundhistorik ur bo3.gg", () => {
  it("vänder vinnaren till kartans lag och översätter slutorsaken", () => {
    const rounds = roundsFromBo3(
      [
        { round_number: 2, winner_clan_name: "B", winner_clan_side: "T", end_reason: "TargetBombed" },
        { round_number: 1, winner_clan_name: "A", winner_clan_side: "CT", end_reason: "TargetSaved" },
        { round_number: 3, winner_clan_name: "A", winner_clan_side: "CT", end_reason: "Weird" },
      ],
      "A"
    );
    expect(rounds).toEqual([
      { n: 1, winner: "team1", side: "ct", reason: "time" },
      { n: 2, winner: "team2", side: "t", reason: "bomb_exploded" },
      { n: 3, winner: "team1", side: "ct", reason: "unknown" },
    ]);
  });
});

describe("parning på kartföljd och resultat", () => {
  const lpGlSaw: LpWikiMatch = {
    hltvId: 1, opponent1: "gamerlegion", opponent2: "saw", date: null, finished: true, walkover: false, bestOf: 3,
    maps: [
      { mapName: "nuke", finished: true, t1FirstSide: "t", t1t: 5, t1ct: 6, t2t: 7, t2ct: 6, statsId: null },
      { mapName: "dust2", finished: true, t1FirstSide: "ct", t1t: 2, t1ct: 3, t2t: 6, t2ct: 7, statsId: null },
    ],
  };
  const a = bo3Json<Bo3MatchDetail>("match-gamerlegion-saw.json");
  const b = bo3Json<Bo3MatchDetail>("match-gamerlegion-saw-1.json");

  it("väljer rätt match av två med samma lag samma dag", () => {
    expect(pairByMaps(lpGlSaw, [a, b])).toMatchObject({ detail: { slug: b.slug }, opp1Bo3Clan: "GamerLegion" });
  });

  it("parar inte när två kandidater är lika", () => {
    expect(pairByMaps(lpGlSaw, [b, { ...b, id: b.id + 1, slug: `${b.slug}-x` }])).toBeNull();
  });

  it("parar BetBoom–Legacy fast bo3.gg:s tredje karta är en annan match", () => {
    const lp = stage3Wiki().find((m) => m.hltvId === 2400767)!;
    const p = pairByMaps(lp, [bo3Json<Bo3MatchDetail>("match-betboom-legacy.json")]);
    expect(p?.detail.slug).toBe("betboom-team-vs-legacy-br-03-12-2026");
  });

  it("parar Aurora–NiP med Aurora som opponent1", () => {
    const lp = stage3Wiki().find((m) => m.hltvId === 2400771)!;
    expect(pairByMaps(lp, [bo3Json<Bo3MatchDetail>("match-aurora-nip.json")])).toMatchObject({ opp1Bo3Clan: "Aurora Gaming" });
  });
});

describe("rating till HLTV-skala", () => {
  it("räknar om med konstanterna från 2026-12-06", () => {
    expect(BO3_RATING_FIT).toEqual({ a: -0.745, b: 0.303, measured: "2026-12-06" });
    expect(ratingToHltv(6.04)).toBeCloseTo(1.085, 2);
  });
});

import { planMatch, type PlanInput } from "../lib/cs2/results/plan";

describe("plan för en spelad match", () => {
  const lp = () => stage3Wiki().find((m) => m.hltvId === 2400771)!;
  const games = () => [
    { game: bo3Json<Bo3GameDetail>("game-aurora-nip-mirage.json"), players: bo3Json<Bo3PlayerStat[]>("players-194128.json") },
    { game: bo3Json<Bo3GameDetail>("game-aurora-nip-dust2.json"), players: bo3Json<Bo3PlayerStat[]>("players-194127.json") },
    { game: bo3Json<Bo3GameDetail>("game-aurora-nip-nuke.json"), players: bo3Json<Bo3PlayerStat[]>("players-194126.json") },
  ];
  /** Alla spelare får ett påhittat id; laget (1 = Aurora) ur klannamnet. */
  const ids = () => {
    const m = new Map<string, number>();
    let next = 100;
    for (const g of games()) for (const p of g.players) {
      const key = `${p.clan_name === "Aurora Gaming" ? 1 : 2}:${p.steam_profile.steam_id_64}`;
      if (!m.has(key)) m.set(key, next++);
    }
    return m;
  };
  const input = (o: Partial<PlanInput> = {}): PlanInput => ({
    matchId: 2400771, team1Id: 9565, team2Id: 4411, team1Name: "Aurora", team2Name: "Ninjas in Pyjamas", startAt: new Date("2026-12-03T13:35:00Z"),
    lp: lp(), lpSwap: false,
    bo3: { detail: bo3Json<Bo3MatchDetail>("match-aurora-nip.json"), team1Clan: "Aurora Gaming", team2Clan: "Ninjas in Pyjamas", games: games() },
    playerIds: ids(), known: new Map(), lpFallback: false, created: { teams: [], players: [] },
    ...o,
  });

  it("skriver kartorna med HLTV:s kart-id och hoppar över den dubblade", () => {
    const plan = planMatch(input());
    expect(plan.maps.map((m) => m.id)).toEqual([245508, 245536]);
    expect(plan.maps.every((m) => m.statsSource === "bo3" && m.players.length === 10)).toBe(true);
    expect(plan.skipped).toEqual([{ mapNumber: 3, reason: "kills" }]);
    expect(plan.match).toMatchObject({ score1: 1, score2: 2, winnerId: 4411, status: null, format: "bo3", eventName: "PGL Major Singapore 2026" });
  });

  it("ger kartans lag, rundor, sidor och spelarrader", () => {
    const mirage = planMatch(input()).maps[0];
    expect(mirage).toMatchObject({ mapNumber: 1, mapName: "mirage", team1Rounds: 9, team2Rounds: 13, team1StartSide: "ct", winnerId: 4411 });
    expect(mirage.sides).toEqual({ team1Ct: 6, team1T: 3, team2Ct: 7, team2T: 6, otRounds: 0 });
    expect(mirage.roundHistory).toHaveLength(22);
    const sjuush = mirage.players.find((p) => p.nickname === "sjuush")!;
    expect(sjuush).toMatchObject({ teamId: 4411, kills: 15, deaths: 16, assists: 7, headshots: 9, openingDiff: 2 });
    expect(sjuush.rating).toBeCloseTo(-0.745 + 0.303 * 6.488581319961885, 6);
    expect(sjuush.kast).toBeCloseTo(86.4, 1);
  });

  it("fyller den överhoppade kartan ur Liquipedia när reserven gäller, och matchen blir avslutad", () => {
    const plan = planMatch(input({ lpFallback: true }));
    expect(plan.maps.map((m) => [m.id, m.statsSource])).toEqual([[245508, "bo3"], [245536, "bo3"], [245551, "liquipedia"]]);
    const nuke = plan.maps[2];
    expect(nuke).toMatchObject({ team1Rounds: 6, team2Rounds: 13, roundHistory: null, players: [] });
    expect(nuke.sides).toEqual({ team1Ct: 6, team1T: 0, team2Ct: 7, team2T: 6, otRounds: 0 });
    expect(plan.skipped).toEqual([]);
    expect(plan.match.status).toBe("finished");
  });

  it("vänder Liquipedias lag när opponent1 är databasens team2", () => {
    const plan = planMatch(input({ team1Id: 4411, team2Id: 9565, team1Name: "Ninjas in Pyjamas", team2Name: "Aurora", lpSwap: true, bo3: { ...input().bo3!, team1Clan: "Ninjas in Pyjamas", team2Clan: "Aurora Gaming" }, playerIds: new Map([...ids()].map(([k, v]) => [`${k[0] === "1" ? 2 : 1}${k.slice(1)}`, v])) }));
    expect(plan.maps[0]).toMatchObject({ team1Rounds: 13, team2Rounds: 9, team1StartSide: "t" });
    expect(plan.match).toMatchObject({ score1: 2, score2: 1, winnerId: 4411 });
  });

  it("ger syntetiskt kart-id när Liquipedia saknar stats=", () => {
    const noIds = { ...lp(), maps: lp().maps.map((m) => ({ ...m, statsId: null })) };
    expect(planMatch(input({ lp: noIds })).maps[0].id).toBe(syntheticId(194128));
  });

  it("skriver en bo1 med rundorna som resultat", () => {
    const one = { ...lp(), bestOf: 1, maps: [lp().maps[0]] };
    const plan = planMatch(input({ lp: one, bo3: null, lpFallback: true }));
    expect(plan.match).toMatchObject({ format: "bo1", score1: 9, score2: 13, status: "finished" });
  });

  it("stänger en walkover utan kartor", () => {
    const plan = planMatch(input({ lp: { ...lp(), walkover: true, maps: [] }, bo3: null }));
    expect(plan.match.status).toBe("cancelled");
    expect(plan.maps).toEqual([]);
  });
});

import { writePlan } from "../lib/cs2/results/write";
import type { PrismaClient } from ".prisma/cs2-client";

describe("skrivning av en plan", () => {
  function fakeDb(existing: Array<{ id: number; statsFetchedAt: Date | null }>) {
    const log: string[] = [];
    const rec = (name: string) => async (a: unknown) => {
      log.push(`${name} ${JSON.stringify(a).slice(0, 120)}`);
      return {};
    };
    const db = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
      cs2Team: { upsert: rec("team.upsert") },
      cs2Player: { upsert: rec("player.upsert") },
      cs2SteamLink: { upsert: rec("steam.upsert") },
      cs2ExternalId: { upsert: rec("link.upsert") },
      cs2Match: { upsert: rec("match.upsert") },
      cs2Map: { findMany: async () => existing, upsert: rec("map.upsert") },
      cs2PlayerMap: { deleteMany: rec("pm.deleteMany"), createMany: rec("pm.createMany") },
    };
    return { db: db as unknown as PrismaClient, log };
  }
  const plan = () =>
    planMatch({
      matchId: 2400771, team1Id: 9565, team2Id: 4411, team1Name: "Aurora", team2Name: "Ninjas in Pyjamas", startAt: new Date("2026-12-03T13:35:00Z"),
      lp: stage3Wiki().find((m) => m.hltvId === 2400771)!, lpSwap: false,
      bo3: {
        detail: bo3Json<Bo3MatchDetail>("match-aurora-nip.json"), team1Clan: "Aurora Gaming", team2Clan: "Ninjas in Pyjamas",
        games: [{ game: bo3Json<Bo3GameDetail>("game-aurora-nip-mirage.json"), players: bo3Json<Bo3PlayerStat[]>("players-194128.json") }],
      },
      playerIds: new Map(bo3Json<Bo3PlayerStat[]>("players-194128.json").map((p, i) => [`${p.clan_name === "Aurora Gaming" ? 1 : 2}:${p.steam_profile.steam_id_64}`, 100 + i])),
      known: new Map(), lpFallback: false, created: { teams: [], players: [{ id: syntheticId(7), nickname: "ny", teamId: 9565, steamId: "765", bo3PlayerId: 7 }] },
    });

  it("rör inte en karta som HLTV redan skrivit", async () => {
    const { db, log } = fakeDb([{ id: 245508, statsFetchedAt: new Date() }]);
    expect(await writePlan(db, plan(), { force: false })).toEqual({ maps: 0, skippedExisting: 1 });
    expect(log.some((l) => l.startsWith("map.upsert") || l.startsWith("pm."))).toBe(false);
  });

  it("skriver kartan, spelarraderna och kopplingarna annars", async () => {
    const { db, log } = fakeDb([]);
    expect(await writePlan(db, plan(), { force: false })).toEqual({ maps: 1, skippedExisting: 0 });
    expect(log.filter((l) => l.startsWith("map.upsert"))).toHaveLength(1);
    expect(log.some((l) => l.startsWith("pm.createMany") && l.includes('"side":"all"'))).toBe(true);
    expect(log.filter((l) => l.startsWith("link.upsert")).map((l) => l.match(/"kind":"(\w+)"/)?.[1]).sort()).toEqual(["game", "match", "player"]);
    expect(log.some((l) => l.startsWith("steam.upsert"))).toBe(true);
  });
});

import { parseVrs } from "../lib/cs2/results/vrs";
import { assignPlayers, summaryLine, type ResultsSummary } from "../lib/cs2/results/run";

describe("Valves ranking (VRS) från GitHub", () => {
  it("läser placering, poäng, lag och trupp", () => {
    const rows = parseVrs(readFileSync("tests/fixtures/cs2/vrs-2026-11-02.md", "utf8"));
    expect(rows[0]).toEqual({ rank: 1, points: 1960, name: "MOUZ", roster: ["PR", "Spinx", "torzsi", "xelex", "xertioN"] });
    expect(rows.length).toBeGreaterThanOrEqual(50);
    expect(rows.find((r) => r.rank === 50)?.name).toBe("Betclic");
  });
});

describe("spelare från bo3.gg till CS2-id", () => {
  const ref = (side: 1 | 2, steamId: string, nickname: string, bo3PlayerId: number | null = null, steamProfileId = 1, bo3TeamId: number | null = side === 1 ? 501 : 502) => ({ side, steamId, nickname, steamNickname: nickname, bo3PlayerId, steamProfileId, bo3TeamId });
  const bo3Teams = { 1: 501, 2: 502 } as Record<1 | 2, number | null>;
  const src = () => ({
    links: new Map([["900", 7001]]),
    steam: new Map([["s-niko", 3741]]),
    known: { 1: [{ id: 3741, nickname: "NiKo" }, { id: 20, nickname: "m0NESY" }, { id: 21, nickname: "snowiee" }], 2: [{ id: 30, nickname: "ZywOo" }] } as Record<1 | 2, Array<{ id: number; nickname: string }>>,
    lastFive: { 1: [3741, 20, 21], 2: [30] } as Record<1 | 2, number[]>,
  });

  it("tar kopplingstabellen, sedan steam-id, sedan nick", () => {
    const { ids, create } = assignPlayers([ref(1, "s-x", "anything", 900), ref(1, "s-niko", "Nikola"), ref(1, "s-m", "m0NESY"), ref(2, "s-z", "ZywOo")], src(), { 1: 10, 2: 11 }, bo3Teams);
    expect(ids.get("1:s-x")).toBe(7001);
    expect(ids.get("1:s-niko")).toBe(3741);
    expect(ids.get("1:s-m")).toBe(20);
    expect(ids.get("2:s-z")).toBe(30);
    expect(create).toEqual([]);
  });

  it("en syntetisk spelare viker för HLTV:s riktiga med samma namn i laget (Spirit Academy Green)", () => {
    const s = src();
    s.links.set("76013", syntheticId(76013));
    s.steam.set("s-maun", syntheticId(76013));
    const run = () => assignPlayers([ref(1, "s-maun", "maun", 76013)], s, { 1: 10, 2: 11 }, bo3Teams).ids.get("1:s-maun");
    expect(run()).toBe(syntheticId(76013)); // ingen riktig finns
    s.known[2].push({ id: 26696, nickname: "maun" });
    expect(run()).toBe(syntheticId(76013)); // fel lag
    s.known[1].push({ id: 26696, nickname: "Maun" });
    expect(run()).toBe(26696);
  });

  it("utesluter: en okänd bo3-spelare i samma lag och en oanvänd i senaste femman blir samma", () => {
    const { ids } = assignPlayers([ref(1, "s-niko", "NiKo"), ref(1, "s-m", "m0NESY"), ref(1, "s-q", "zzq")], src(), { 1: 10, 2: 11 }, bo3Teams);
    expect(ids.get("1:s-q")).toBe(21);
  });

  it("utesluter inte en inlånad spelare från ett annat lag", () => {
    const { ids, create } = assignPlayers([ref(1, "s-niko", "NiKo"), ref(1, "s-m", "m0NESY"), ref(1, "s-q", "zzq", 77, 1, 999)], src(), { 1: 10, 2: 11 }, bo3Teams);
    expect(ids.get("1:s-q")).toBe(syntheticId(77));
    expect(create).toHaveLength(1);
  });

  it("skapar en ny spelare med syntetiskt id när inget passar", () => {
    const { ids, create } = assignPlayers([ref(2, "s-new", "rookie", 555), ref(2, "s-new2", "rookie2", null, 42)], src(), { 1: 10, 2: 11 }, bo3Teams);
    expect(ids.get("2:s-new")).toBe(syntheticId(555));
    expect(ids.get("2:s-new2")).toBe(syntheticId(500_000_042));
    expect(create).toEqual([
      { id: syntheticId(555), nickname: "rookie", teamId: 11, steamId: "s-new", bo3PlayerId: 555 },
      { id: syntheticId(500_000_042), nickname: "rookie2", teamId: 11, steamId: "s-new2", bo3PlayerId: null },
    ]);
  });
});

describe("sammanfattningsraden", () => {
  const base: ResultsSummary = { matches: 5, maps: 12, liquipediaOnly: 1, skipped: [], newTeams: 0, newPlayers: 0, settled: 0, backfilled: 0, rankingApplied: null, bo3Calls: 0, lpCalls: 0, fatal: null, attemptedMaps: 14 };
  it("räknar matcher, kartor och hoppade", () => {
    expect(summaryLine({ ...base, skipped: [{ matchId: 1, mapNumber: 3, reason: "kills" }, { matchId: 2, mapNumber: 1, reason: "rundor" }] })).toBe("5 matcher, 12 kartor (1 utan spelare), 2 hoppade över: kills");
    expect(summaryLine(base)).toBe("5 matcher, 12 kartor (1 utan spelare)");
  });
  it("säger FEL när en källa inte svarade", () => {
    expect(summaryLine({ ...base, fatal: "bo3.gg 403" })).toBe("FEL: bo3.gg 403");
  });
  it("säger hur många matcher som väntar när Liquipedia strypte", () => {
    expect(summaryLine({ ...base, rateLimited: { message: "Liquipedia svarade 429 (3 försök)", waiting: 3 } })).toBe(
      "5 matcher, 12 kartor (1 utan spelare) · Liquipedia svarade 429 (3 försök), 3 matcher väntar till nästa körning"
    );
  });
});

describe("kills mot motståndarnas dödsfall", () => {
  const rounds = (t1: number, t2: number) => [...Array(t1 + t2)].map((_, i) => ({ n: i + 1, winner: (i < t1 ? "team1" : "team2") as "team1" | "team2", side: (i % 2 ? "t" : "ct") as "ct" | "t", reason: "elimination" as const }));
  const five = (side: 1 | 2, kills: number, deaths: number) => [...Array(5)].map((_, i) => ({ teamSide: side, kills: Math.floor(kills / 5) + (i < kills % 5 ? 1 : 0), deaths: Math.floor(deaths / 5) + (i < deaths % 5 ? 1 : 0), known: null }));

  it("godtar fler dödsfall än kills (bomben, självmord) — BESTIA–Axorfy Inferno", () => {
    expect(checkMap({ team1Rounds: 16, team2Rounds: 12, lpSides: null, rounds: rounds(16, 12), players: [...five(1, 83, 85), ...five(2, 84, 87)] })).toBeNull();
  });

  it("stoppar fler kills än motståndarnas dödsfall", () => {
    expect(checkMap({ team1Rounds: 16, team2Rounds: 12, lpSides: null, rounds: rounds(16, 12), players: [...five(1, 95, 85), ...five(2, 84, 87)] })).toBe("kills");
  });
});

import { fallbackSwap } from "../lib/cs2/results/run";

describe("lagordning när bo3.gg inte avgör", () => {
  it("litar på Liquipedias ordning för matcher som cs2:fixtures skapat", () => {
    expect(fallbackSwap({ pageFetchedAt: null, team1Name: "x", team2Name: "y" }, ["bb team", "legacy"])).toBe(false);
  });
  it("vänder när namnen säger att HLTV hade lagen åt andra hållet", () => {
    expect(fallbackSwap({ pageFetchedAt: new Date(), team1Name: "Legacy", team2Name: "Vitality" }, ["Vitality", "Legacy"])).toBe(true);
    expect(fallbackSwap({ pageFetchedAt: new Date(), team1Name: "Vitality", team2Name: "Legacy" }, ["Vitality", "Legacy"])).toBe(false);
  });
  it("ger null när en HLTV-skapad match inte går att orientera", () => {
    expect(fallbackSwap({ pageFetchedAt: new Date(), team1Name: "BetBoom", team2Name: "Legacy" }, ["bb team", "xyz"])).toBeNull();
  });
});

import { findExisting } from "../lib/cs2/results/run";

describe("finns matchen redan?", () => {
  const at = new Date("2026-12-05T10:00:00Z");
  const c = (id: number, team1Id: number | null, team2Id: number | null, team1Name: string, team2Name: string, h = 0) => ({ id, startAt: new Date(at.getTime() + h * 3600e3), team1Id, team2Id, team1Name, team2Name, status: "scheduled" });
  it("hittar samma två lag i någon ordning", () => {
    expect(findExisting([c(1, 20, 10, "B", "A")], 10, 20, ["A", "B"], at)?.id).toBe(1);
  });
  it("hittar matchen när bara det kända laget har id men motståndarens namn liknar", () => {
    expect(findExisting([c(2, 10, null, "Aurora", "BetBoom Team")], 10, 1_000_000_123, ["Aurora", "BetBoom"], at)?.id).toBe(2);
  });
  it("tar inte en annan match för samma lag", () => {
    expect(findExisting([c(3, 10, 30, "Aurora", "Falcons")], 10, 1_000_000_123, ["Aurora", "BetBoom"], at)).toBeNull();
  });
  it("tar inte en match mer än 12 h bort", () => {
    expect(findExisting([c(4, 10, 20, "A", "B", 13)], 10, 20, ["A", "B"], at)).toBeNull();
  });
});

import { hltvActive, pickSuperseded } from "../lib/cs2/results/run";

describe("samexistens med HLTV under provperioden", () => {
  const now = new Date("2026-12-07T10:00:00Z");
  it("räknar HLTV som aktivt när en matchsida hämtats senaste 36 h", () => {
    expect(hltvActive(new Date("2026-12-06T09:00:00Z"), now)).toBe(true);
    expect(hltvActive(new Date("2026-12-05T09:00:00Z"), now)).toBe(false);
    expect(hltvActive(null, now)).toBe(false);
  });

  const m = (id: number, team1Id: number | null, team2Id: number | null, team1Name: string, team2Name: string, at = "2026-12-06T12:00:00Z") => ({ id, startAt: new Date(at), team1Id, team2Id, team1Name, team2Name, status: "finished" });
  it("parar en syntetisk match med HLTV:s match för samma lag", () => {
    const synth = [m(1_000_132_996, 10, 1_000_000_555, "Prestige", "BOJONG")];
    const real = [m(2401100, 10, 77, "Prestige", "BOJONG Esports"), m(2401101, 10, 88, "Prestige", "Other", "2026-12-06T20:00:00Z")];
    expect(pickSuperseded(synth, real)).toEqual([{ syntheticId: 1_000_132_996, realId: 2401100 }]);
  });
  it("låter en syntetisk match vara när HLTV inte har den", () => {
    expect(pickSuperseded([m(1_000_000_001, 10, 20, "A", "B")], [m(2401102, 10, 30, "A", "C")])).toEqual([]);
  });
});

import { matchTeamId, resultsExitCode, trustedTeamId } from "../lib/cs2/results/run";

describe("fel lag-id i databasen", () => {
  const teams = [{ id: 4608, name: "Natus Vincere" }, { id: 7020, name: "Spirit" }];
  it("litar inte på A-lagets id för en juniormatch", () => {
    expect(trustedTeamId(4608, "Natus Vincere Junior", teams)).toBeNull();
    expect(trustedTeamId(4608, "Natus Vincere", teams)).toBe(4608);
    expect(trustedTeamId(7020, "Team Spirit", teams)).toBe(7020);
    expect(trustedTeamId(99, "Okänt lag Academy", teams)).toBe(99);
    expect(trustedTeamId(null, "Spirit", teams)).toBeNull();
  });
  it("Spirit har flera akademilag: matchens eget namn avgör (2401085)", () => {
    const all = [...teams, { id: 7900, name: "Spirit Academy" }, { id: 14001, name: "Spirit Academy Green" }];
    expect(matchTeamId(7020, "Team Spirit Academy Green", all)).toBe(14001);
    expect(matchTeamId(null, "Team Spirit Academy Green", all)).toBe(14001);
    expect(matchTeamId(7020, "Team Spirit Academy Green", teams)).toBeNull();
    expect(matchTeamId(7900, "Spirit Academy", all)).toBe(7900);
  });
});

describe("när körningen blir röd", () => {
  const skip = (matchId: number, stale: boolean) => ({ matchId, mapNumber: 1, reason: "rundor", stale });
  const s = (o: object) => ({ fatal: null, skipped: [], attemptedMaps: 0, rateLimited: null, ...o });
  it("en enda match som väntar är inte ett fel (86 röda körningar 15–22/12)", () => {
    expect(resultsExitCode(s({ skipped: [skip(2401110, true), skip(2401110, true), skip(2401110, true)], attemptedMaps: 3 }))).toBe(0);
  });
  it("färska kartor som väntar är inte ett fel", () => {
    expect(resultsExitCode(s({ skipped: [skip(1, false), skip(2, false), skip(3, false), skip(4, false)], attemptedMaps: 4 }))).toBe(0);
  });
  it("tre matcher över ett dygn och mer än hälften av kartorna är ett fel", () => {
    const skipped = [skip(1, true), skip(2, true), skip(3, true)];
    expect(resultsExitCode(s({ skipped, attemptedMaps: 4 }))).toBe(1);
    expect(resultsExitCode(s({ skipped, attemptedMaps: 40 }))).toBe(0);
  });
  it("en källa som inte svarar är alltid ett fel, strypning är hoppad", () => {
    expect(resultsExitCode(s({ fatal: "bo3.gg svarar inte" }))).toBe(1);
    expect(resultsExitCode(s({ rateLimited: { message: "429", waiting: 2 } }))).toBe(75);
  });
});

describe("fel lag på alla kartor", () => {
  const wiki = () => stage3Wiki().find((m) => m.hltvId === 2400771)!;
  const games = () => [
    { game: bo3Json<Bo3GameDetail>("game-aurora-nip-mirage.json"), players: bo3Json<Bo3PlayerStat[]>("players-194128.json") },
    { game: bo3Json<Bo3GameDetail>("game-aurora-nip-dust2.json"), players: bo3Json<Bo3PlayerStat[]>("players-194127.json") },
  ];
  const run = (known: Map<number, Set<number>>) => {
    const playerIds = new Map<string, number>();
    let next = 100;
    for (const g of games()) for (const p of g.players) {
      const key = `${p.clan_name === "Aurora Gaming" ? 1 : 2}:${p.steam_profile.steam_id_64}`;
      if (!playerIds.has(key)) playerIds.set(key, next++);
    }
    return planMatch({
      matchId: 2400771, team1Id: 9565, team2Id: 4411, team1Name: "Aurora", team2Name: "Ninjas in Pyjamas", startAt: new Date("2026-12-03T13:35:00Z"),
      lp: { ...wiki(), maps: wiki().maps.slice(0, 2) }, lpSwap: false,
      bo3: { detail: bo3Json<Bo3MatchDetail>("match-aurora-nip.json"), team1Clan: "Aurora Gaming", team2Clan: "Ninjas in Pyjamas", games: games() },
      playerIds, known, lpFallback: true, created: { teams: [], players: [] },
    });
  };
  it("fylls inte ut ur Liquipedia — resultatet skulle hamna på fel lag", () => {
    const plan = run(new Map([[9565, new Set([1, 2, 3, 4, 5])]]));
    expect(plan.maps).toEqual([]);
    expect(plan.skipped.map((k) => k.reason)).toEqual(["fel lag", "fel lag"]);
  });
  it("skrivs som vanligt när spelarna känns igen", () => {
    expect(run(new Map()).maps).toHaveLength(2);
  });
});
