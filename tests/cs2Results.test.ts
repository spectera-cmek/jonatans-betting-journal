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
