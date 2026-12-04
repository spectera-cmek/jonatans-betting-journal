import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ESPN_LEAGUES, parseSoccerScoreboard, parseSoccerStats, type EspnFixture } from "../lib/shots/espn";
import { buildAliases, findExisting, mayCreate, nameSimilarity, type AliasRow } from "../lib/shots/espnTeams";

const scoreboard = JSON.parse(readFileSync("tests/fixtures/espn/soccer-scoreboard-eng1.json", "utf8"));
const summary = JSON.parse(readFileSync("tests/fixtures/espn/soccer-summary-eng1.json", "utf8"));

describe("ESPN fotboll", () => {
  it("ligorna motsvarar skottmodellens", () => {
    expect(ESPN_LEAGUES).toEqual({ "premier-league": "eng.1", laliga: "esp.1", allsvenskan: "swe.1", "europa-league": "uefa.europa" });
  });

  it("scoreboard → matcher med lag, tid och status", () => {
    const f = parseSoccerScoreboard(scoreboard);
    expect(f[0]).toEqual({
      eventId: "401879229",
      kickoffAt: new Date("2026-11-29T12:00:00Z"),
      status: "finished",
      home: { id: "368", name: "Everton" },
      away: { id: "364", name: "Liverpool" },
    });
    expect(f.find((x) => x.eventId === "401879213")?.status).toBe("scheduled");
  });

  it("summary → skott, skott på mål, hörnor och bollinnehav, ingen xG", () => {
    expect(parseSoccerStats(summary)).toEqual({
      homeShots: 14,
      awayShots: 21,
      homeSot: 4,
      awaySot: 3,
      homeCorners: 5,
      awayCorners: 9,
      homeXg: null,
      awayXg: null,
      homePossession: 36.1,
      awayPossession: 63.9,
    });
  });

  it("summary utan statistik ger null", () => {
    expect(parseSoccerStats({ boxscore: { teams: [] } })).toBeNull();
    expect(parseSoccerStats({})).toBeNull();
  });
});

describe("lagkoppling ESPN → skott-DB", () => {
  const fx = (id: string, at: string, h: [string, string], a: [string, string]): EspnFixture => ({
    eventId: id,
    kickoffAt: new Date(at),
    status: "finished",
    home: { id: h[0], name: h[1] },
    away: { id: a[0], name: a[1] },
  });
  const row = (id: string, at: string, h: [string, string], a: [string, string]): AliasRow => ({
    id,
    kickoffAt: new Date(at),
    homeTeamId: h[0],
    homeTeamName: h[1],
    awayTeamId: a[0],
    awayTeamName: a[1],
  });
  const EVE: [string, string] = ["ss_t_48", "Everton"];
  const LIV: [string, string] = ["ss_t_44", "Liverpool FC"];
  const ARS: [string, string] = ["ss_t_42", "Arsenal"];
  const BHA: [string, string] = ["ss_t_30", "Brighton & Hove Albion"];
  const NEW: [string, string] = ["ss_t_39", "Newcastle United"];
  const RAC: [string, string] = ["ss_t_2840", "Real Racing Club"];
  const rows = [
    row("ss_1", "2026-11-29T12:00:00Z", EVE, LIV),
    row("ss_2", "2026-11-22T15:00:00Z", LIV, ARS),
    row("ss_3", "2026-11-29T14:05:00Z", BHA, NEW),
    row("ss_4", "2026-11-29T14:05:00Z", RAC, ARS),
  ];
  const espn = [
    fx("1", "2026-11-29T12:00Z", ["368", "Everton"], ["364", "Liverpool"]),
    fx("2", "2026-11-22T15:00Z", ["364", "Liverpool"], ["359", "Arsenal"]),
    fx("3", "2026-11-29T14:05Z", ["331", "Brighton & Hove Albion"], ["361", "Newcastle United"]),
    fx("4", "2026-11-29T14:05Z", ["9001", "Racing Santander"], ["359", "Arsenal"]),
  ];

  it("kopplar ett lag efter två samstämmiga matcher", () => {
    const a = buildAliases(espn, rows);
    expect(a.get("364")).toEqual({ teamId: "ss_t_44", name: "Liverpool" });
    expect(a.get("359")).toEqual({ teamId: "ss_t_42", name: "Arsenal" });
  });

  it("lämnar ett lag med en enda match okopplat", () => {
    const a = buildAliases(espn, rows);
    expect(a.has("368")).toBe(false);
    expect(a.has("9001")).toBe(false);
  });

  it("hittar en befintlig rad flyttad 30 h men inte 40 h", () => {
    const f = fx("9", "2026-11-29T12:00Z", ["368", "Everton"], ["364", "Liverpool"]);
    const moved = (h: number) => [{ ...rows[0], kickoffAt: new Date(Date.parse("2026-11-29T12:00:00Z") + h * 3600e3) }];
    expect(findExisting(f, "ss_t_48", "ss_t_44", moved(30))).toBe("ss_1");
    expect(findExisting(f, "ss_t_48", "ss_t_44", moved(40))).toBeNull();
  });

  it("skapar ingen ny rad när ett okopplat lag möts av en befintlig rad vid samma avspark", () => {
    const f = fx("10", "2026-11-29T14:05Z", ["9001", "Racing Santander"], ["359", "Arsenal"]);
    expect(mayCreate(f, false, true, rows)).toBe(false);
    expect(mayCreate(f, true, true, rows)).toBe(true);
    expect(mayCreate({ ...f, kickoffAt: new Date("2026-12-20T20:00:00Z") }, false, false, rows)).toBe(true);
  });

  it("känner igen nordiska bokstäver och förkortade namn", () => {
    expect(nameSimilarity("Lillestrom", "Lillestrøm SK")).toBeGreaterThan(0);
    expect(nameSimilarity("Lyon", "Olympique Lyonnais")).toBeGreaterThan(0);
    expect(nameSimilarity("Malmo FF", "Malmö FF")).toBeGreaterThan(0);
    expect(nameSimilarity("Arsenal", "Chelsea")).toBe(0);
  });
});
