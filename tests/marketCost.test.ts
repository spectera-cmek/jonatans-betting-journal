// Kostnadstabellen ihop med egna spel, och rutten som lämnar ut den. Allt är påhittat.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { betMarket } from "../lib/betMarket";
import { MARKET_COST_KIND, cheapestBook, costRows, marketLabel, parseCostTable, type MarketCostTable } from "../lib/marketCost";
import { MARKET_ROWS } from "../lib/marketKey";
import type { BetListDTO } from "../lib/types";

const state = vi.hoisted(() => ({ userId: "u1" as string | null, findFirst: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { syncLog: { findFirst: state.findFirst } } }));
vi.mock("@/lib/auth", () => ({
  getSessionUserId: () => state.userId,
  apiUnauthorized: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/marketCost", () => import("../lib/marketCost"));

const bet = (over: Partial<BetListDTO> = {}): BetListDTO => ({
  id: "b",
  placedAt: "2026-12-01T10:00:00.000Z",
  eventAt: "2026-12-01T18:00:00.000Z",
  sport: "Football",
  league: null,
  event: "Norrby Bears - Söder Hawks",
  homeTeam: "Norrby Bears",
  awayTeam: "Söder Hawks",
  market: "h2h",
  marketCategory: "Matchvinnare",
  marketScope: "match",
  eventKind: "match",
  tournamentStage: null,
  selection: "Norrby Bears",
  selectionSide: null,
  line: null,
  betType: "single",
  odds: 2,
  closingOdds: null,
  closingSource: null,
  multiLeg: false,
  boosted: false,
  stakeUnits: 1,
  outcome: "win",
  profitUnits: 1,
  bookmaker: null,
  resultProvider: null,
  resultEventRef: null,
  clvPct: null,
  ...over,
});

const nbaProp = (side: "Över" | "Under", over: Partial<BetListDTO> = {}) =>
  bet({
    sport: "Basketball",
    league: "NBA",
    market: "player_points",
    marketCategory: "Spelarpoäng",
    marketScope: "player",
    selection: `Ola Påhittsson ${side} 20.5 poäng`,
    ...over,
  });

const many = (n: number, over: Partial<BetListDTO> = {}) => Array.from({ length: n }, (_, i) => bet({ id: `b${i}`, ...over }));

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

describe("costRows", () => {
  it("påhittade spel läses till de marknader testerna räknar med", () => {
    expect(betMarket(bet())).toMatchObject({ ok: true, m: { row: "football.h2h" } });
    expect(betMarket(nbaProp("Över"))).toMatchObject({ ok: true, m: { row: "nba.points.player", side: "over" } });
    expect(betMarket(nbaProp("Under"))).toMatchObject({ ok: true, m: { row: "nba.points.player", side: "under" } });
  });

  it("bet builders räknas inte i Du", () => {
    const rows = costRows(table, [bet(), bet({ multiLeg: true }), bet({ betType: "accumulator" })], "football");
    expect(rowOf(rows, "football.h2h")?.own.bets).toBe(1);
  });

  it("ROI visas först från 20 avgjorda spel", () => {
    const pending = bet({ outcome: "pending", profitUnits: null });
    const short = rowOf(costRows(table, [...many(19), pending], "football"), "football.h2h")!.own;
    expect(short).toEqual({ bets: 19, roiPct: null });
    // 19 vinster om +1 och en förlust om −1 med dubbel insats: 18 / 21.
    const enough = [...many(19), bet({ outcome: "loss", stakeUnits: 2, profitUnits: -2, boosted: true })];
    const own = rowOf(costRows(table, enough, "football"), "football.h2h")!.own;
    expect(own.bets).toBe(20);
    expect(own.roiPct).toBeCloseTo((17 / 21) * 100, 6);
  });

  it("NBA-spelare får en rad per sida", () => {
    const rows = costRows(table, [nbaProp("Över"), nbaProp("Under"), nbaProp("Under")], "nba");
    expect(rows.map((r) => [r.label, r.own.bets])).toEqual([
      ["Poäng, under", 2],
      ["Poäng, över", 1],
    ]);
  });

  it("egen marknad utan kostnad får en rad med tomma bolag", () => {
    const btts = bet({ market: "btts", marketCategory: "BTTS", selection: "Båda lagen gör mål: Ja" });
    const row = rowOf(costRows(table, [btts], "football"), "football.btts")!;
    expect(row.own.bets).toBe(1);
    expect(Object.values(row.cost).every((c) => c === null)).toBe(true);
    expect(Object.keys(row.cost)).toEqual(["svenskaspel", "coolbet", "expekt.se", "mrgreen", "nordicbet", "pinnacle"]);
  });

  it("flest egna spel först, annars tabellens ordning, och bara vald sport", () => {
    expect(costRows(table, [], "football").map((r) => r.key)).toEqual(["football.goals", "football.h2h"]);
    expect(costRows(table, [bet()], "football").map((r) => r.key)).toEqual(["football.h2h", "football.goals"]);
    expect(costRows(table, [bet()], "cs2")).toEqual([]);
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
  });

  it("kräver inloggning", async () => {
    state.userId = null;
    expect((await get()).status).toBe(401);
    expect(state.findFirst).not.toHaveBeenCalled();
  });

  it("ger tabellens rad utan cache", async () => {
    state.findFirst.mockResolvedValue({ summary: JSON.stringify(table) });
    const res = await get();
    expect(await res.json()).toEqual(table);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(state.findFirst.mock.calls[0][0].where).toEqual({ kind: MARKET_COST_KIND });
  });

  it("null när raden saknas eller är trasig", async () => {
    for (const row of [null, { summary: "trasig" }]) {
      state.findFirst.mockResolvedValue(row);
      const res = await get();
      expect(res.status).toBe(200);
      expect(await res.json()).toBeNull();
    }
  });
});
