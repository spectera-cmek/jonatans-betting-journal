// Metrics-, list- och ändringsrutten: boost räknas aldrig som CLV, och ett arkivpris följer sin linje.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { BetLike } from "../lib/betting";

const state = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), grouped: [] as unknown[][] }));
vi.mock("@/lib/db", () => ({
  prisma: { bet: { findMany: state.findMany, findFirst: state.findFirst, update: state.update } },
  getSettings: async () => ({
    unitValue: 100,
    currency: "SEK",
    startingBankrollUnits: 100,
    dailyStakeBudgetUnits: null,
    weeklyStakeBudgetUnits: null,
  }),
}));
vi.mock("@/lib/auth", () => ({
  getSessionUser: async () => ({ id: "u1", username: "test" }),
  getSessionUserId: () => "u1",
  apiUnauthorized: () => new Response(null, { status: 401 }),
}));
// Sport- och månadsgrupperna visar ingen CLV i svaret: fånga det de räknar på.
vi.mock("@/lib/betting", async () => {
  const real = await import("../lib/betting");
  return {
    ...real,
    computeMetrics: (bets: BetLike[]) => (state.grouped.push(bets), real.computeMetrics(bets)),
    breakdownBy: (...args: Parameters<typeof real.breakdownBy>) => (state.grouped.push(args[0]), real.breakdownBy(...args)),
  };
});
vi.mock("@/lib/insights", () => import("../lib/insights"));
vi.mock("@/lib/disciplineRules", () => import("../lib/disciplineRules"));
vi.mock("@/lib/dataQuality", () => import("../lib/dataQuality"));
vi.mock("@/lib/tilt", () => import("../lib/tilt"));
vi.mock("@/lib/weekly", () => import("../lib/weekly"));
vi.mock("@/lib/today", () => import("../lib/today"));
vi.mock("@/lib/periods", () => import("../lib/periods"));
vi.mock("@/lib/time", () => import("../lib/time"));
vi.mock("@/lib/types", () => import("../lib/types"));
vi.mock("@/lib/betInput", () => import("../lib/betInput"));
vi.mock("@/lib/settlement", () => ({ settleBet: vi.fn() }));
vi.mock("@/lib/createOnce", () => import("../lib/createOnce"));

const row = (id: string, over: object = {}) => ({
  id,
  event: "A - B",
  selection: "A",
  sport: "Football",
  league: null,
  market: "h2h",
  marketCategory: null,
  marketScope: null,
  eventKind: "match",
  tournamentStage: null,
  bookmaker: null,
  betType: "single",
  odds: 2,
  closingOdds: 1.8,
  closingSource: "fair:coolbet",
  boosted: false,
  stakeUnits: 1,
  outcome: "win",
  profitUnits: 1,
  eventAt: new Date("2026-12-01T18:00:00Z"),
  placedAt: new Date("2026-12-01T10:00:00Z"),
  createdAt: new Date("2026-12-01T10:00:00Z"),
  ...over,
});

beforeEach(() => {
  state.findMany.mockReset();
  state.grouped.length = 0;
});

describe("GET /api/metrics", () => {
  it("boost räknas inte i totalen, per sport eller per månad, och källan följer med", async () => {
    state.findMany.mockImplementation(async (q: { where: { notes?: unknown } }) =>
      q.where.notes ? [] : [row("a"), row("b", { boosted: true, odds: 5 }), row("c", { closingSource: "est:coolbet" })]
    );
    const { GET } = await import("../app/api/metrics/route");
    const body = await (await GET()).json();
    expect(state.findMany.mock.calls[0][0].select).toMatchObject({ closingSource: true });
    expect(body.metrics.clv.measured.n).toBe(1);
    expect(body.metrics.clv.estimated.n).toBe(1);
    expect(body.metrics.clvSampleSize).toBe(1);
    const all = state.grouped.flat() as BetLike[];
    expect(all.length).toBeGreaterThan(0);
    for (const b of all) {
      if (b.odds === 5) expect(b.closingOdds).toBeNull();
      else expect(b.closingSource).toMatch(/^(fair|est):coolbet$/);
    }
  });
});

describe("GET /api/metrics — svensk tid", () => {
  it("en match 00:30 på nyårsnatten hör till det nya året", async () => {
    const night = new Date("2026-12-31T23:30:00Z");
    state.findMany.mockImplementation(async (q: { where: { notes?: unknown } }) =>
      q.where.notes ? [] : [row("a", { eventAt: night }), row("b", { eventAt: new Date("2026-12-31T18:00:00Z") })]
    );
    const { GET } = await import("../app/api/metrics/route");
    const body = await (await GET()).json();
    expect(body.byYear.map((y: { key: string; bets: number }) => [y.key, y.bets])).toEqual([["2026", 1], ["2027", 1]]);
    expect(body.byMonth.map((m: { month: string }) => m.month)).toEqual(["2026-12", "2027-01"]);
  });
});

describe("GET /api/metrics — perioderna", () => {
  it("varje period räknar bara uppmätta och aldrig boost", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const at = { eventAt: yesterday, placedAt: yesterday, createdAt: yesterday };
    state.findMany.mockImplementation(async (q: { where: { notes?: unknown } }) =>
      q.where.notes
        ? []
        : [row("a", at), row("b", { ...at, boosted: true }), row("c", { ...at, closingSource: "est:coolbet" }), row("d", { ...at, closingSource: null })]
    );
    const { GET } = await import("../app/api/metrics/route");
    const body = await (await GET()).json();
    const periods = Object.values(body.periodMetrics) as { clvSampleSize: number; clv: Record<string, { n: number }> }[];
    expect(periods.length).toBeGreaterThan(1);
    for (const p of periods) {
      expect([p.clvSampleSize, p.clv.measured.n, p.clv.estimated.n, p.clv.legacy.n]).toEqual([1, 1, 1, 1]);
    }
  });
});

describe("PATCH /api/bets/:id", () => {
  const patch = async (closingOdds: number) => {
    const saved = { ...row("a", { outcome: "pending", closingOdds: 1.9 }), sportKey: null, homeTeam: null, awayTeam: null, selectionSide: null, line: null, externalRef: null, resultProvider: null, resultEventRef: null, tipster: null, notes: null, legs: null, gradedAt: null };
    state.findFirst.mockResolvedValue(saved);
    state.update.mockReset().mockResolvedValue(saved);
    const { PATCH } = await import("../app/api/bets/[id]/route");
    const res = await PATCH(new Request("http://127.0.0.1/api/bets/a", { method: "PATCH", body: JSON.stringify({ closingOdds }) }), { params: { id: "a" } });
    expect(res.status).toBe(200);
    return state.update.mock.calls[0][0].data;
  };

  it("oförändrat pris behåller källan", async () => {
    expect(await patch(1.9)).not.toHaveProperty("closingSource");
  });

  it("ändrat pris ger manual", async () => {
    expect(await patch(2.1)).toMatchObject({ closingOdds: 2.1, closingSource: "manual" });
  });
});

describe("PATCH /api/bets/:id — ett arkivpris gäller linjen det räknades för", () => {
  const saved = {
    ...row("a", { outcome: "pending", closingOdds: 1.9, closingSource: "fair:coolbet", closingCapturedAt: new Date("2026-12-01T17:58:00Z") }),
    event: "Norrby - Sörvik",
    homeTeam: "Norrby",
    awayTeam: "Sörvik",
    eventAt: new Date("2026-12-01T18:00:30Z"),
    market: "totals",
    marketCategory: "Totalt",
    marketScope: "match",
    selection: "Över 2,5",
    selectionSide: "over",
    line: 2.5,
    legs: JSON.stringify([{ event: "Norrby - Sörvik", selection: "Över 2,5" }]),
    sportKey: null,
    notes: null,
    gradedAt: null,
  };
  const cleared = { closingOdds: null, closingSource: null, closingCapturedAt: null };

  const patch = async (body: object, over: object = {}) => {
    state.findFirst.mockResolvedValue({ ...saved, ...over });
    state.update.mockReset().mockResolvedValue(saved);
    const { PATCH } = await import("../app/api/bets/[id]/route");
    const res = await PATCH(new Request("http://127.0.0.1/api/bets/a", { method: "PATCH", body: JSON.stringify(body) }), { params: { id: "a" } });
    expect(res.status).toBe(200);
    return state.update.mock.calls[0][0].data;
  };
  const keepsPrice = (data: object) => {
    for (const field of ["closingSource", "closingCapturedAt"]) expect(data).not.toHaveProperty(field);
    expect((data as { closingOdds?: number }).closingOdds ?? 1.9).toBe(1.9);
  };

  // Redigeringsrutan skickar bara ändrade fält, som text. Tomt skickas som null.
  it.each([
    ["linjen", { selection: "Över 3,5", line: "3.5" }],
    ["bara linjefältet", { line: "3.5" }],
    ["linjen tömd", { line: null }],
    ["sidan", { selectionSide: "under" }],
    ["speltexten", { selection: "Över 2,5 hörnor" }],
    ["avräkningen", { market: "spreads", selectionSide: "home" }],
    ["marknaden", { marketCategory: "Hörnor" }],
    ["omfattningen", { marketScope: "team" }],
    ["sporten", { sport: "Basketball" }],
    ["matchtexten", { event: "Norrby - Västerhed" }],
    ["hemmalaget", { homeTeam: "Norrby BK" }],
    ["bortalaget", { awayTeam: "Västerhed" }],
    ["dagen", { eventAt: "2026-12-02" }],
    ["tiden", { eventAt: "2026-12-01T18:01:00Z" }],
    ["speltypen", { betType: "accumulator" }],
    ["benen", { legs: [{ event: "Norrby - Sörvik", selection: "Över 3,5" }] }],
  ])("%s ändrad: priset, källan och tiden nollas", async (_name, body) => {
    expect(await patch(body)).toMatchObject(cleared);
    expect(await patch(body, { closingSource: "est:svenskaspel" })).toMatchObject(cleared);
  });

  // Hela formuläret oförändrat, som text: inget av det är en ändring.
  const whole = {
    event: " Norrby - Sörvik ",
    homeTeam: "Norrby",
    awayTeam: "Sörvik",
    eventAt: "2026-12-01T19:00",
    sport: "football",
    market: "totals",
    marketCategory: "totalt",
    marketScope: "Match",
    selection: "Över 2,5",
    selectionSide: "over",
    line: "2,5",
    betType: "single",
    legs: [{ event: "Norrby - Sörvik", selection: "Över 2,5" }],
    closingOdds: "1.9",
    notes: "x",
  };

  it("inget ändrat: priset ligger kvar", async () => {
    keepsPrice(await patch({ notes: "x" }));
    keepsPrice(await patch({ odds: "2.1", bookmaker: "Unibet" }));
    // Utan zon är tiden svensk.
    keepsPrice(await patch(whole));
  });

  it("tom text och null är samma sak", async () => {
    const empty = { homeTeam: null, awayTeam: null, selectionSide: null, line: null, legs: null, marketCategory: null, marketScope: null, market: "other", eventAt: null, sport: null };
    keepsPrice(await patch({ homeTeam: "", awayTeam: "", selectionSide: "", line: "", legs: "", marketCategory: "", marketScope: "", eventAt: "", sport: "" }, empty));
    keepsPrice(await patch({ homeTeam: null, line: null, legs: null, eventAt: null }, { ...empty, homeTeam: "" }));
  });

  it("ligan och sortens spel avgör matchen: ändras de töms priset", async () => {
    expect(await patch({ league: "Damallsvenskan" }, { league: "Allsvenskan" })).toMatchObject(cleared);
    expect(await patch({ eventKind: "outright" }, { eventKind: "match" })).toMatchObject(cleared);
    keepsPrice(await patch({ league: "Allsvenskan", eventKind: "MATCH" }, { league: "Allsvenskan", eventKind: "match" }));
  });

  it("serverns egen flytt till manuell rättning är ingen ändring av linjen", async () => {
    const old = { market: "h2h", selectionSide: null };
    const data = await patch({ market: "h2h", selectionSide: "" }, old);
    expect(data.market).toBe("other");
    keepsPrice(data);
  });

  it("samma tal är ingen ändring för hand: priset nollas ändå", async () => {
    for (const closingOdds of [1.9, "1.9", "1,90"]) expect(await patch({ line: "3.5", closingOdds })).toMatchObject(cleared);
    expect(await patch({ ...whole, line: "3,5" })).toMatchObject(cleared);
  });

  it("ett nytt tal för hand gäller, och ett tömt pris förblir tömt", async () => {
    expect(await patch({ line: "3.5", closingOdds: "2.4" })).toMatchObject({ closingOdds: 2.4, closingSource: "manual" });
    expect(await patch({ line: "3.5", closingOdds: null })).toMatchObject({ closingOdds: null, closingSource: "manual" });
  });

  it("boost hindrar inte att priset nollas, och ett tal som inte tas emot räknas inte", async () => {
    expect(await patch({ line: "3.5", boosted: true })).toMatchObject({ boosted: true, ...cleared });
    expect(await patch({ line: "3.5", closingOdds: "2.4" }, { boosted: true })).toMatchObject(cleared);
  });

  it("andra källor rörs inte", async () => {
    for (const closingSource of ["bethero_fair", "manual", "legacy", "oddsportal", null]) {
      keepsPrice(await patch({ line: "3.5", event: "Norrby - Västerhed" }, { closingSource }));
    }
  });
});

describe("GET /api/bets?fields=list", () => {
  it("skickar källan men inte benen, med en enda fråga", async () => {
    state.findMany.mockResolvedValue(
      ["a", "b"].map((id) => ({ ...row(id), homeTeam: null, awayTeam: null, selectionSide: null, line: null, resultProvider: null, resultEventRef: null }))
    );
    const { GET } = await import("../app/api/bets/route");
    const body = await (await GET(new Request("http://127.0.0.1/api/bets?fields=list"))).json();
    expect(body.map((b: { id: string }) => b.id)).toEqual(["a", "b"]);
    expect(body[0].closingSource).toBe("fair:coolbet");
    expect(body[0]).not.toHaveProperty("legs");
    expect(state.findMany).toHaveBeenCalledTimes(1);
    const { select } = state.findMany.mock.calls[0][0];
    expect(select).toMatchObject({ closingSource: true });
    expect(select).not.toHaveProperty("legs");
  });
});
