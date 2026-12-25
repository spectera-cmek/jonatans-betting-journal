// Metrics- och listrutten: boost räknas aldrig som CLV, och multiLeg kommer ur en egen fråga.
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

describe("GET /api/bets?fields=list", () => {
  it("märker spel med flera ben utan att skicka benen", async () => {
    state.findMany.mockImplementation(async (q: { where: { legs?: unknown } }) =>
      q.where.legs
        ? [{ id: "b" }]
        : ["a", "b"].map((id) => ({ ...row(id), homeTeam: null, awayTeam: null, selectionSide: null, line: null, resultProvider: null, resultEventRef: null }))
    );
    const { GET } = await import("../app/api/bets/route");
    const body = await (await GET(new Request("http://127.0.0.1/api/bets?fields=list"))).json();
    expect(body.map((b: { id: string; multiLeg: boolean }) => [b.id, b.multiLeg])).toEqual([["a", false], ["b", true]]);
    expect(body[0].closingSource).toBe("fair:coolbet");
    expect(body[0]).not.toHaveProperty("legs");
    const [list, multi] = state.findMany.mock.calls.map((c) => c[0]);
    expect(list.select).toMatchObject({ closingSource: true });
    expect(list.select).not.toHaveProperty("legs");
    expect(multi).toEqual({
      where: { userId: "u1", betType: "single", legs: { contains: "},{" } },
      select: { id: true },
    });
  });
});
