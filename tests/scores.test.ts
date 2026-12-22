import { describe, it, expect, vi, afterEach } from "vitest";
import { espnPath, teamMatches, fetchFinalScore } from "../lib/scores";

describe("espnPath", () => {
  it("maps sport+league", () => {
    expect(espnPath("Basketball", "NBA")).toBe("basketball/nba");
    expect(espnPath("Ice Hockey", "NHL")).toBe("hockey/nhl");
    expect(espnPath("Football", "Premier League")).toBe("soccer/eng.1");
  });
  it("falls back to sport-only for single-league US sports", () => {
    expect(espnPath("Baseball", null)).toBe("baseball/mlb");
    expect(espnPath("American Football", "")).toBe("football/nfl");
  });
  it("returns null for unmappable sports", () => {
    expect(espnPath("Esports", null)).toBeNull();
    for (const [sport, league] of [["Ice Hockey", "SHL"], ["Basketball", "EuroLeague"], ["Basketball", "WNBA"], ["Basketball", "NBA Summer League"], ["Baseball", "KBO"], ["American Football", "NCAAF"]])
      expect(espnPath(sport, league)).toBeNull();
    expect(espnPath("Ice Hockey", "NHL 2026/27")).toBe("hockey/nhl");
    expect(espnPath("Basketball", "NBA Cup")).toBe("basketball/nba");
    expect(espnPath("Baseball", "AL Division Series")).toBe("baseball/mlb");
    expect(espnPath("Football", "Some Obscure League")).toBeNull();
    expect(espnPath(null, null)).toBeNull();
  });
});

describe("teamMatches", () => {
  it("matches abbreviated bet365 names to ESPN full names via nickname", () => {
    expect(teamMatches("SA Spurs", { displayName: "San Antonio Spurs" })).toBe(true);
    expect(teamMatches("NY Knicks", { displayName: "New York Knicks" })).toBe(true);
  });
  it("matches exact and contained names", () => {
    expect(teamMatches("Arsenal", { displayName: "Arsenal" })).toBe(true);
    expect(teamMatches("Arsenal FC", { displayName: "Arsenal", shortDisplayName: "Arsenal" })).toBe(true);
  });
  it("rejects different teams", () => {
    expect(teamMatches("LA Lakers", { displayName: "Boston Celtics" })).toBe(false);
    expect(teamMatches("", { displayName: "Arsenal" })).toBe(false);
    expect(teamMatches("Arsenal", undefined)).toBe(false);
  });
});

describe("fetchFinalScore scoreboard cache", () => {
  const finished = {
    events: [
      {
        id: "401",
        status: { type: { completed: true, name: "STATUS_FINAL", detail: "Final" } },
        competitions: [
          {
            competitors: [
              { homeAway: "home", score: "2", team: { displayName: "Arsenal" } },
              { homeAway: "away", score: "1", team: { displayName: "Chelsea" } },
            ],
          },
        ],
      },
    ],
  };
  const kickoff = new Date("2026-03-14T19:00:00Z");

  function stubFetch(payload: unknown) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => payload } as unknown as Response;
    });
    return calls;
  }

  afterEach(() => vi.unstubAllGlobals());

  it("reads the score off the event day", async () => {
    const calls = stubFetch(finished);
    expect(await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea")).toEqual({
      homeScore: 2,
      awayScore: 1,
      wentToExtraTime: false,
    });
    expect(calls).toHaveLength(3); // alla tre dagar samlas före matchvalet
  });

  it("serves a repeat lookup of the same league-day from the cache", async () => {
    const calls = stubFetch(finished);
    const cache = new Map();
    await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea", null, cache);
    await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea", null, cache);
    expect(calls).toHaveLength(3);
  });

  it("re-fetches when no cache is passed", async () => {
    const calls = stubFetch(finished);
    await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea");
    await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea");
    expect(calls).toHaveLength(6);
  });

  it("caches misses too, so an unmatched bet costs three fetches once", async () => {
    const calls = stubFetch({ events: [] });
    const cache = new Map();
    expect(await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea", null, cache)).toBeNull();
    expect(calls).toHaveLength(3); // event day, day after, day before
    await fetchFinalScore("soccer/eng.1", kickoff, "Arsenal", "Chelsea", null, cache);
    expect(calls).toHaveLength(3);
  });
});

describe("fetchFinalScore matchval", () => {
  const game = (id: string, date: string, home: number, away: number, completed = true, detail = "Final") => ({
    id,
    date,
    status: { type: { completed, name: "STATUS_FINAL", detail } },
    competitions: [
      {
        competitors: [
          { homeAway: "home", score: String(home), team: { displayName: "Los Angeles Angels" } },
          { homeAway: "away", score: String(away), team: { displayName: "Texas Rangers" } },
        ],
      },
    ],
  });

  /** ESPN listar matcher på amerikanskt datum: dagens URL -> sidans innehåll. */
  function stubDays(days: Record<string, unknown[]>, failing: string[] = []) {
    vi.stubGlobal("fetch", async (url: string) => {
      const day = url.split("dates=")[1];
      if (failing.includes(day)) return { ok: false, json: async () => ({}) } as unknown as Response;
      return { ok: true, json: async () => ({ events: days[day] ?? [] }) } as unknown as Response;
    });
  }
  const series = {
    "20260708": [game("a", "2026-07-09T00:05Z", 2, 3)],
    "20260709": [game("b", "2026-07-10T00:05Z", 6, 7)],
  };
  const find = (at: string, ref?: string) =>
    fetchFinalScore("baseball/mlb", new Date(at), "Los Angeles Angels", "Texas Rangers", ref);

  afterEach(() => vi.unstubAllGlobals());

  it("tar matchen närmast eventAt, inte första träffen", async () => {
    stubDays(series);
    expect(await find("2026-07-09T00:05Z")).toMatchObject({ homeScore: 2, awayScore: 3 });
    expect(await find("2026-07-10T00:05Z")).toMatchObject({ homeScore: 6, awayScore: 7 });
  });

  it("låter eventRef vinna", async () => {
    stubDays(series);
    expect(await find("2026-07-09T00:05Z", "b")).toMatchObject({ homeScore: 6, awayScore: 7 });
  });

  it("hoppar aldrig vidare från en ospelad match", async () => {
    stubDays({ ...series, "20260708": [game("a", "2026-07-09T00:05Z", 0, 0, false)] });
    expect(await find("2026-07-09T00:05Z")).toBeNull();
  });

  it("utan klockslag i en serie: aldrig gårdagens match", async () => {
    // Spelet lades 8/7. Matchen kvällen före började 01:05 den 8/7 svensk tid och
    // är ensam på datumet; kvällens match börjar 9/7.
    stubDays({
      "20260707": [game("igår", "2026-07-07T23:05Z", 1, 0)],
      "20260708": [game("ikväll", "2026-07-08T23:05Z", 0, 0, false)],
    });
    expect(await find("2026-07-08T00:00Z")).toBeNull();
    expect(await find("2026-07-07T22:00Z")).toBeNull(); // svensk midnatt
  });

  it("utan klockslag: lagens enda match räcker", async () => {
    stubDays({ "20260708": [game("a", "2026-07-09T00:05Z", 2, 3)] });
    expect(await find("2026-07-08T00:00Z")).toMatchObject({ homeScore: 2 });
  });

  it("utan klockslag och flera passar: null", async () => {
    stubDays({ "20260709": [game("x", "2026-07-09T17:00Z", 1, 0), game("y", "2026-07-09T20:00Z", 0, 1)] });
    expect(await find("2026-07-09T00:00Z")).toBeNull();
    stubDays({ "20260707": [game("x", "2026-07-07T17:00Z", 1, 0)], "20260708": [game("y", "2026-07-08T17:00Z", 0, 1)] });
    expect(await find("2026-07-08T00:00Z")).toBeNull();
    stubDays({ "20260708": [game("x", "2026-07-07T17:00Z", 1, 0)], "20260710": [game("y", "2026-07-10T17:00Z", 0, 1)] });
    expect(await find("2026-07-09T00:00Z")).toBeNull();
  });

  it("gissar inte när en dagssida inte gick att hämta", async () => {
    stubDays(series, ["20260709"]);
    expect(await find("2026-07-09T00:05Z")).toBeNull();
  });

  it("flaggar ishockey som avgjorts efter ordinarie tid", async () => {
    stubDays({ "20260708": [game("a", "2026-07-09T00:05Z", 3, 2, true, "Final/OT")] });
    const hockey = await fetchFinalScore("hockey/nhl", new Date("2026-07-09T00:05Z"), "Los Angeles Angels", "Texas Rangers");
    expect(hockey?.wentToExtraTime).toBe(true);
    const ball = await find("2026-07-09T00:05Z");
    expect(ball?.wentToExtraTime).toBe(false);
  });
});
