// Kostnadstabellen ihop med egna spel, och rutten som lämnar ut den. Allt är påhittat.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { betMarket } from "../lib/betMarket";
import {
  MARKET_COST_KIND,
  cheapestBook,
  costRows,
  marketLabel,
  ownRows,
  parseCostTable,
  type MarketCostTable,
  type OwnCostBet,
} from "../lib/marketCost";
import { signedPct } from "../lib/format";
import { MARKET_ROWS } from "../lib/marketKey";

const state = vi.hoisted(() => ({ userId: "u1" as string | null, findFirst: vi.fn(), findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { syncLog: { findFirst: state.findFirst }, bet: { findMany: state.findMany } } }));
vi.mock("@/lib/auth", () => ({
  getSessionUserId: async () => state.userId,
  apiUnauthorized: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/marketCost", () => import("../lib/marketCost"));
vi.mock("@/lib/ownPrice", () => import("../lib/ownPrice"));
vi.mock("@/lib/types", () => import("../lib/types"));
vi.mock("@/lib/betScope", () => import("../lib/betScope"));

const NOW = Date.parse("2026-12-20T12:00:00Z");

const bet = (over: Partial<OwnCostBet> = {}): OwnCostBet => ({
  placedAt: new Date("2026-12-01T10:00:00.000Z"),
  eventAt: new Date("2026-12-01T18:00:00.000Z"),
  sport: "Football",
  league: null,
  event: "Norrby Bears - Söder Hawks",
  homeTeam: "Norrby Bears",
  awayTeam: "Söder Hawks",
  market: "h2h",
  marketCategory: "Matchvinnare",
  marketScope: "match",
  eventKind: "match",
  selection: "Norrby Bears",
  selectionSide: null,
  line: null,
  betType: "single",
  odds: 2,
  stakeUnits: 1,
  outcome: "win",
  profitUnits: 1,
  legs: null,
  ...over,
});

const coupon = (...markets: string[]) => JSON.stringify(markets.map((market) => ({ market })));

const nbaProp = (side: "Över" | "Under", over: Partial<OwnCostBet> = {}) =>
  bet({
    sport: "Basketball",
    league: "NBA",
    market: "player_points",
    marketCategory: "Spelarpoäng",
    marketScope: "player",
    selection: `Ola Påhittsson ${side} 20.5 poäng`,
    ...over,
  });

const many = (n: number, over: Partial<OwnCostBet> = {}) => Array.from({ length: n }, () => bet(over));

const table: MarketCostTable = {
  v: 1,
  at: "2026-12-20T07:00:00.000Z",
  rows: [
    {
      key: "football.goals",
      side: null,
      cost: { svenskaspel: { pct: 6, n: 100 }, coolbet: { pct: 4, n: 100 }, pinnacle: { pct: 2, n: 100 }, "unibet.se": { pct: 1, n: 100 } },
    },
    {
      key: "football.h2h",
      side: null,
      cost: { svenskaspel: { pct: 3, n: 100 }, coolbet: { pct: 1, n: 100, moe: 2 }, mrgreen: { pct: 5, n: 100, moe: 2 } },
    },
    { key: "nba.points.player", side: "over", cost: { coolbet: { pct: 9, n: 300, moe: 3 } } },
    { key: "nba.points.player", side: "under", cost: { coolbet: { pct: 5, n: 300, moe: 3 } } },
  ],
};

const rowOf = (rows: ReturnType<typeof costRows>, key: string, side: "over" | "under" | null = null) =>
  rows.find((r) => r.key === key && r.side === side);

const du = (bets: OwnCostBet[], period = "all") => ownRows(bets, NOW)[period];

describe("ownRows", () => {
  it("påhittade spel läses till de marknader testerna räknar med", () => {
    expect(betMarket(bet())).toMatchObject({ ok: true, m: { row: "football.h2h" } });
    expect(betMarket(nbaProp("Över"))).toMatchObject({ ok: true, m: { row: "nba.points.player", side: "over" } });
    expect(betMarket(nbaProp("Under"))).toMatchObject({ ok: true, m: { row: "nba.points.player", side: "under" } });
  });

  it("bet builders och öppna spel räknas inte", () => {
    const builder = bet({ legs: coupon("Fulltidsresultat", "Antal mål") });
    const open = bet({ outcome: "pending", profitUnits: null });
    expect(du([bet(), builder, open, bet({ betType: "accumulator" })])).toEqual([{ key: "football.h2h", side: null, bets: 1, roiPct: null }]);
  });

  it("statistiken kan stå bara i kupongrubriken", () => {
    const prop = nbaProp("Över", { marketCategory: null, selection: "Ola Påhittsson Över 30.5" });
    expect(du([prop])).toEqual([]);
    expect(du([{ ...prop, legs: coupon("Poäng och returer") }])).toEqual([{ key: "nba.pr.player", side: "over", bets: 1, roiPct: null }]);
  });

  it("ett spel vars rubrik säger emot raden räknas inte", () => {
    expect(du([nbaProp("Över", { legs: coupon("1:a halvlek - poäng") })])).toEqual([]);
  });

  it("boostade spel räknas med", () => {
    expect(du([nbaProp("Över", { legs: coupon("Förstärkta odds") })])).toMatchObject([{ key: "nba.points.player", bets: 1 }]);
  });

  it("perioderna räknas var för sig", () => {
    const old = bet({ eventAt: new Date("2026-06-01T18:00:00.000Z") });
    const own = ownRows([bet(), old], NOW);
    expect(Object.keys(own)).toEqual(["all", "12m", "6m", "3m"]);
    expect(Object.values(own).map((rows) => rows[0].bets)).toEqual([2, 2, 1, 1]);
  });

  it("ROI visas först från 20 avgjorda spel", () => {
    expect(du(many(19))[0]).toMatchObject({ bets: 19, roiPct: null });
    // 19 vinster om +1 och en förlust om −2 på dubbel insats: 17 / 21.
    const own = du([...many(19), bet({ outcome: "loss", stakeUnits: 2, profitUnits: -2 })])[0];
    expect(own.bets).toBe(20);
    expect(own.roiPct).toBeCloseTo((17 / 21) * 100, 6);
  });
});

describe("costRows", () => {
  it("NBA-spelare får en rad per sida", () => {
    const rows = costRows(table, du([nbaProp("Över"), nbaProp("Under"), nbaProp("Under")]), "nba");
    expect(rows.map((r) => [r.label, r.own.bets])).toEqual([
      ["Poäng, under", 2],
      ["Poäng, över", 1],
    ]);
  });

  it("egen marknad utan kostnad får en rad med tomma bolag", () => {
    const btts = bet({ market: "btts", marketCategory: "BTTS", selection: "Båda lagen gör mål: Ja" });
    const row = rowOf(costRows(table, du([btts]), "football"), "football.btts")!;
    expect(row.own.bets).toBe(1);
    expect(Object.values(row.cost).every((c) => c === null)).toBe(true);
    expect(Object.keys(row.cost)).toEqual(["svenskaspel", "coolbet", "expekt.se", "mrgreen", "nordicbet", "pinnacle"]);
  });

  it("flest egna spel först, annars tabellens ordning, och bara vald sport", () => {
    expect(costRows(table, [], "football").map((r) => r.key)).toEqual(["football.goals", "football.h2h"]);
    expect(costRows(table, du([bet()]), "football").map((r) => r.key)).toEqual(["football.h2h", "football.goals"]);
    expect(costRows(table, du([bet()]), "cs2")).toEqual([]);
  });

  it("Unibet visas aldrig", () => {
    expect(rowOf(costRows(table, [], "football"), "football.goals")!.cost).not.toHaveProperty(["unibet.se"]);
  });

  it("billigaste bolag hoppar över Pinnacle och osäkra celler", () => {
    const rows = costRows(table, [], "football");
    expect(cheapestBook(rowOf(rows, "football.goals")!)).toBe("coolbet");
    const h2h = rowOf(rows, "football.h2h")!;
    expect(h2h.uncertain).toEqual(["coolbet"]);
    expect(cheapestBook(h2h)).toBe("svenskaspel");
    expect(cheapestBook({ ...h2h, cost: {} })).toBeNull();
  });
});

describe("signedPct", () => {
  it("det som visas som noll får inget tecken", () => {
    expect([signedPct(-0.04), signedPct(0.04), signedPct(-0.06), signedPct(2)]).toEqual(["0,0%", "0,0%", "−0,1%", "+2,0%"]);
  });
});

describe("marketLabel", () => {
  it("svenska namn, med sidan för spelarlinjer", () => {
    expect(marketLabel("football.h2h", null)).toBe("Matchvinnare");
    expect(marketLabel("football.sot.player", null)).toBe("Skott på mål, spelare");
    expect(marketLabel("nba.points.player", "over")).toBe("Poäng, över");
    expect(marketLabel("nba.points.player", "under")).toBe("Poäng, under");
  });

  it("varje nyckel som tabellen eller betMarket kan ge har ett namn", () => {
    const keys = [
      ..."h2h dnb ah goals goals.team btts corners corners.team cards cards.team".split(" ").map((k) => `football.${k}`),
      ..."sot shots fouls cards goals assists".split(" ").map((k) => `football.${k}.player`),
      ..."h2h handicap total".split(" ").map((k) => `nba.${k}`),
      ..."points rebounds assists threes pra pr pa ra".split(" ").map((k) => `nba.${k}.player`),
      ..."h2h maphandicap maps mapwinner rounds roundhandicap kills.player headshots.player".split(" ").map((k) => `cs2.${k}`),
    ];
    expect([...keys].sort()).toEqual(MARKET_ROWS.map((r) => r.key).sort());
    for (const key of keys) expect(marketLabel(key, null)).toMatch(/^[A-ZÅÄÖ]/);
  });

  it("okänd nyckel visas som nyckeln", () => {
    expect(marketLabel("football.okand", null)).toBe("football.okand");
  });
});

describe("parseCostTable", () => {
  it("läser tabellen, och ger null för det som inte går att tolka", () => {
    expect(parseCostTable(JSON.stringify(table))).toEqual(table);
    for (const bad of [null, "", "{", "null", "[]", '{"v":2,"at":"x","rows":[]}', '{"v":1,"at":"x","rows":[{"key":1}]}', '{"v":1,"at":"x","rows":[null]}']) {
      expect(parseCostTable(bad)).toBeNull();
    }
  });
});

describe("GET /api/market-cost", () => {
  const get = async () => (await import("../app/api/market-cost/route")).GET();

  beforeEach(() => {
    state.userId = "u1";
    state.findFirst.mockReset();
    state.findMany.mockReset().mockResolvedValue([]);
  });

  it("kräver inloggning", async () => {
    state.userId = null;
    expect((await get()).status).toBe(401);
    expect(state.findFirst).not.toHaveBeenCalled();
    expect(state.findMany).not.toHaveBeenCalled();
  });

  it("ger tabellen och egna spel per period, utan cache och utan spelens text", async () => {
    state.findFirst.mockResolvedValue({ summary: JSON.stringify(table) });
    state.findMany.mockResolvedValue([{ ...nbaProp("Över", { legs: coupon("Poäng"), closingOdds: 1.9, closingSource: "fair:coolbet" }), bookmaker: "Coolbet" }]);
    const res = await get();
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.table).toEqual(table);
    expect(body.own.all).toEqual([{ key: "nba.points.player", side: "over", bets: 1, roiPct: null }]);
    expect(body.price.all.type).toMatchObject([{ kind: "measured", bets: 1 }]);
    expect(text).not.toMatch(/legs|Påhittsson/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(state.findFirst.mock.calls[0][0].where).toEqual({ kind: MARKET_COST_KIND });
    const query = state.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ userId: "u1", betType: "single", sport: { in: expect.arrayContaining(["Football", "Basketball", "Esports"]) } });
    expect(query.select).toMatchObject({ legs: true, closingOdds: true, closingSource: true, boosted: true, bookmaker: true });
  });

  it("null utan fråga om spelen när raden saknas eller är trasig", async () => {
    for (const row of [null, { summary: "trasig" }]) {
      state.findFirst.mockResolvedValue(row);
      const res = await get();
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    }
    expect(state.findMany).not.toHaveBeenCalled();
  });
});
