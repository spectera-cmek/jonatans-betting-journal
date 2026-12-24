import { describe, expect, it, vi } from "vitest";
import type { FixtureRow, Miss } from "../lib/dataset/archive";
import { BOOK_GROUPS, COMPETITIONS } from "../lib/dataset/config";
import { felText, listWindows, parsePlayers, planFetch, runFetch, toFixtureRow, type FetchJob } from "../lib/dataset/fetch";
import { OddspapiError, type OpFixture, type OpHistoricalOdds } from "../lib/oddspapi";

const NOW = new Date("2026-12-01T12:00:00Z");

const fx = (id: string, start: string, extra: Partial<FixtureRow> = {}): FixtureRow => ({
  fixtureId: id,
  sport: "football",
  competition: "premier-league",
  homeId: 1,
  home: "Norrby Bears",
  awayId: 2,
  away: "Söder Hawks",
  start,
  startSource: "true",
  statusId: 2,
  ...extra,
});

const plan = (p: Partial<Parameters<typeof planFetch>[0]> & { fixtures: FixtureRow[] }) =>
  planFetch({ ownIds: new Set(), cs2Ids: new Set(), has: () => false, hasUnibet: () => false, misses: [], now: NOW, ...p });

describe("planFetch", () => {
  it("egna spel först, sedan nyast", () => {
    const fixtures = [fx("gammal", "2026-03-01T12:00:00Z"), fx("ny", "2026-05-01T12:00:00Z"), fx("egen", "2026-02-01T12:00:00Z")];
    const jobs = plan({ fixtures, ownIds: new Set(["egen"]) });
    expect(jobs.map((j) => `${j.fixture.fixtureId}.${j.group}`)).toEqual(["egen.0", "egen.1", "ny.0", "ny.1", "gammal.0", "gammal.1"]);
    expect(jobs[0]).toMatchObject({ own: true, books: BOOK_GROUPS.football[0] });
    expect(jobs[3]).toMatchObject({ own: false, books: BOOK_GROUPS.football[1] });
  });

  it("hoppar över det som finns", () => {
    const jobs = plan({ fixtures: [fx("a", "2026-03-01T12:00:00Z")], has: (_f, group) => group === 0 });
    expect(jobs.map((j) => j.group)).toEqual([1]);
  });

  it("bara spelade matcher", () => {
    const fixtures = [0, 3, 4].map((statusId) => fx(`s${statusId}`, "2026-03-01T12:00:00Z", { statusId }));
    expect(plan({ fixtures })).toEqual([]);
  });

  it("gammal NBA-match hämtas bara med eget spel och utan Unibet", () => {
    const old = fx("n", "2026-03-01T12:00:00Z", { sport: "nba", competition: "nba" });
    const jobs = (own: boolean, unibet: boolean) =>
      plan({ fixtures: [old], ownIds: new Set(own ? ["n"] : []), hasUnibet: () => unibet }).length;
    expect([jobs(true, false), jobs(true, true), jobs(false, false), jobs(false, true)]).toEqual([2, 0, 0, 0]);
  });

  it("ownBetsOnly och okänd tävling hämtas bara med eget spel", () => {
    const fixtures = [
      fx("alls", "2026-05-01T12:00:00Z", { competition: "allsvenskan" }),
      fx("annan", "2026-05-02T12:00:00Z", { competition: "egen" }),
    ];
    expect(plan({ fixtures })).toEqual([]);
    expect(plan({ fixtures, ownIds: new Set(["alls", "annan"]) })).toHaveLength(4);
  });

  it("CS2 hämtas bara om matchen finns i CS2-databasen", () => {
    const fixtures = [
      fx("c1", "2026-09-01T12:00:00Z", { sport: "cs2", competition: "cs2" }),
      fx("c2", "2026-09-01T12:00:00Z", { sport: "cs2", competition: "cs2" }),
    ];
    const jobs = plan({ fixtures, cs2Ids: new Set(["c2"]), ownIds: new Set(["c1"]) });
    expect(jobs.map((j) => j.fixture.fixtureId)).toEqual(["c2"]);
  });

  it("404 prövas igen efter sju dygn och sedan aldrig", () => {
    const fixtures = [fx("a", "2026-03-01T12:00:00Z")];
    const miss = (days: number, tries: number): Miss[] => [
      { fixtureId: "a", group: 0, at: new Date(NOW.getTime() - days * 86400_000).toISOString(), tries },
    ];
    const has0 = (misses: Miss[]) => plan({ fixtures, misses }).some((j) => j.group === 0);
    expect([has0(miss(6, 1)), has0(miss(8, 1)), has0(miss(30, 2))]).toEqual([false, true, false]);
  });
});

const jobs = (n: number): FetchJob[] =>
  Array.from({ length: n }, (_, i) => ({ fixture: fx(`m${i}`, "2026-03-01T12:00:00Z"), group: 0, books: ["pinnacle"], own: false }));

const empty = (id: string) => ({ fixtureId: id, bookmakers: {} }) as OpHistoricalOdds;

/** "ok", "404", "kvot" eller ett vanligt fel, i tur och ordning. */
const answering = (script: string[]) => {
  let i = 0;
  return vi.fn(async (id: string) => {
    const what = script[i++] ?? "ok";
    if (what === "ok") return empty(id);
    if (what === "404") throw new OddspapiError(404, "FIXTURE_NOT_FOUND", "saknas");
    if (what === "kvot") throw new OddspapiError(429, "REQUEST_LIMIT_EXCEEDED", "slut");
    throw new Error("trasigt");
  });
};

const deps = (get: ReturnType<typeof answering>) => ({ get, save: vi.fn(), miss: vi.fn(), log: vi.fn() });

describe("runFetch", () => {
  it("fem fel i rad stoppar, ett lyckat nollar räkningen", async () => {
    const d = deps(answering(["x", "x", "ok", "x", "x", "x", "x", "x"]));
    const r = await runFetch(jobs(10), d);
    expect(r).toMatchObject({ saved: 1, stopped: expect.stringContaining("fem fel i rad") });
    expect(d.get).toHaveBeenCalledTimes(8);
  });

  it("404 noteras och räknas inte som fel", async () => {
    const d = deps(answering(["x", "x", "x", "x", "404", "ok"]));
    const r = await runFetch(jobs(6), d);
    expect(r).toEqual({ saved: 1, missing: 1, stopped: null });
    expect(d.miss).toHaveBeenCalledWith(expect.objectContaining({ group: 0 }));
  });

  it("slut på kvoten stoppar direkt", async () => {
    const d = deps(answering(["ok", "kvot"]));
    const r = await runFetch(jobs(5), d);
    expect(r).toMatchObject({ saved: 1, stopped: expect.stringContaining("kvoten") });
    expect(d.get).toHaveBeenCalledTimes(2);
  });

  it("sparar bara priser före start, och ett svar utan bolag som tom fil", async () => {
    const book = (createdAt: string) => ({ markets: { "1": { outcomes: { "1": { players: { "0": [{ createdAt, price: 2 }] } } } } } });
    const save = vi.fn();
    const answers: OpHistoricalOdds[] = [
      { fixtureId: "m0", bookmakers: { pinnacle: book("2026-03-01T11:00:00Z"), coolbet: book("2026-03-01T13:00:00Z") } },
      { fixtureId: "m1" } as OpHistoricalOdds,
    ];
    await runFetch(jobs(2), { get: async () => answers.shift()!, save, miss: vi.fn(), log: vi.fn() });
    expect(Object.keys(save.mock.calls[0][1])).toEqual(["pinnacle"]);
    expect(save.mock.calls[1][1]).toEqual({});
  });

  it("ett fel när filen skrivs stoppar körningen", async () => {
    const d = deps(answering([]));
    d.save.mockImplementation(() => {
      throw new Error("disken");
    });
    await expect(runFetch(jobs(3), d)).rejects.toThrow("disken");
    expect(d.get).toHaveBeenCalledTimes(1);
  });

  it("rapporterar var 25:e match med tid kvar", async () => {
    const d = deps(answering([]));
    const two = jobs(30).flatMap((j) => [j, { ...j, group: 1 }]);
    await runFetch(two, d);
    expect(d.log.mock.calls.map((c) => c[0])).toEqual([expect.stringMatching(/^25\/30 matcher, .* kvar/)]);
  });
});

const op = (extra: Partial<OpFixture> = {}): OpFixture => ({
  fixtureId: "id1",
  participant1Id: 1,
  participant2Id: 2,
  participant1Name: "Norrby Bears",
  participant2Name: "Söder Hawks",
  sportId: 10,
  tournamentId: 17,
  statusId: 2,
  startTime: "2026-03-01T15:00:00.000Z",
  ...extra,
});

describe("toFixtureRow", () => {
  it("tar trueStartTime när den finns", () => {
    expect(toFixtureRow(op({ trueStartTime: "2026-03-01T15:04:00.000Z" }), "football", "premier-league")).toEqual(
      fx("id1", "2026-03-01T15:04:00.000Z"),
    );
  });

  it("faller tillbaka på startTime när trueStartTime saknas", () => {
    expect(toFixtureRow(op(), "football", "premier-league")).toMatchObject({ start: "2026-03-01T15:00:00.000Z", startSource: "scheduled" });
  });

  it("utan lagnamn ger null", () => {
    expect(toFixtureRow(op({ participant2Name: undefined }), "football", "premier-league")).toBeNull();
  });

  it("damturnering märker båda lagen, en gång", () => {
    const row = toFixtureRow(op({ tournamentName: "Liga MX, Women", participant2Name: "Söder Hawks (W)" }), "football", "egen");
    expect([row?.home, row?.away]).toEqual(["Norrby Bears (W)", "Söder Hawks (W)"]);
    expect(toFixtureRow(op({ categoryName: "International Women" }), "football", "egen")?.home).toBe("Norrby Bears (W)");
  });

  it("simulerade matcher ger null", () => {
    expect(toFixtureRow(op({ participant1Name: "Norrby Bears SRL" }), "football", "egen")).toBeNull();
    expect(toFixtureRow(op({ categoryName: "Simulated Reality League" }), "football", "egen")).toBeNull();
  });
});

describe("listWindows", () => {
  const comp = (key: string) => COMPETITIONS.find((c) => c.key === key)!;
  const now = new Date("2026-08-25T12:00:00Z");

  it("turnering får ett långt fönster till och med i dag", () => {
    expect(listWindows(comp("premier-league"), "2026-08-20", now)).toEqual([{ from: "2026-01-08", to: "2026-08-26" }]);
  });

  it("CS2 delas i fönster på nio dygn utan glapp", () => {
    expect(listWindows(comp("cs2"), null, now)).toEqual([
      { from: "2026-08-01", to: "2026-08-10" },
      { from: "2026-08-10", to: "2026-08-19" },
      { from: "2026-08-19", to: "2026-08-26" },
    ]);
  });

  it("omkörning av CS2 börjar två dygn före det senast hämtade", () => {
    expect(listWindows(comp("cs2"), "2026-08-19", now)).toEqual([{ from: "2026-08-17", to: "2026-08-26" }]);
  });

  it("NBA har ett anrop per säsongsdel, och en avslutad del hämtas inte om", () => {
    const later = new Date("2026-12-24T12:00:00Z");
    expect(listWindows(comp("nba"), null, later)).toEqual([
      { from: "2026-01-08", to: "2026-07-01" },
      { from: "2026-10-01", to: "2026-12-25" },
    ]);
    expect(listWindows(comp("nba"), "2026-07-01", later)).toEqual([{ from: "2026-10-01", to: "2026-12-25" }]);
  });
});

describe("parsePlayers", () => {
  it("spelarna ligger per lag under participants", () => {
    const response = { participants: { "1": { players: [{ playerId: 7, playerName: "Norén, Ola" }, { playerId: 8 }] }, "2": {} } };
    expect(parsePlayers(response)).toEqual({ "7": { namn: "Norén, Ola", lagId: 1 } });
  });

  it("okänd form ger inga namn", () => {
    expect(parsePlayers([{ playerId: 7 }])).toEqual({});
  });
});

describe("felText", () => {
  it("visar aldrig adresser, nycklar eller databasvärdar", () => {
    expect(felText(new Error("GET https://api.example.test/v4/x?apiKey=hemlig gick fel"))).toBe("GET [adress] gick fel");
    const prisma = Object.assign(new Error("Can't reach database server at `db.example.test:5432`"), { name: "PrismaClientInitializationError" });
    expect(felText(prisma)).toBe("databasfel (PrismaClientInitializationError)");
    expect(felText(new OddspapiError(500, "BOOM", "OddsPapi /x: hemligt svar"))).toBe("500 BOOM");
  });
});
