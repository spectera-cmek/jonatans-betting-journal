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
