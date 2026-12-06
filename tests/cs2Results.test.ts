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
