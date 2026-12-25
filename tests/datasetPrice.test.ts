import { describe, expect, it } from "vitest";
import type { LineRow, PricedRow, SidePrice } from "../lib/dataset/rows";
import type { Result } from "../lib/dataset/facit";
import type { Side } from "../lib/marketKey";
import { calibrate, fitLogit, marketCosts, priceRow, runGate, type Calibration, type Point } from "../lib/dataset/price";
import { dropOutliers } from "../lib/dataset/rows";
import { MARKET_COST_KIND, publishCosts, type CostWriter } from "../lib/marketCost";

const START = Date.parse("2026-09-01T12:00:00Z");
const at = (day: number) => new Date(START + day * 86_400_000).toISOString();

// Fast frö (mulberry32), så att testerna ger samma tal varje gång.
function random(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function side(s: Side, close: number | null): SidePrice {
  return { side: s, open: close, h24: close, h6: close, h2: close, close, closeAt: close === null ? null : at(0) };
}

function row(
  sides: [Side, number | null, (Result | null)?][],
  over: Partial<LineRow> = {},
): LineRow {
  return {
    fixtureId: "m1",
    sport: "football",
    competition: "premier-league",
    start: at(0),
    home: "Påhitt FC",
    away: "Låtsas BK",
    book: "svenskaspel",
    row: "football.sot.player",
    period: "full",
    subject: "player",
    name: "Testsson, Test",
    line: 0.5,
    sides: sides.map(([s, close]) => side(s, close)),
    results: sides.map(([, , r]) => r ?? null),
    ...over,
  };
}

const h2h = (odds: [number, number, number], winner: 0 | 1 | 2, over: Partial<LineRow> = {}) =>
  row(
    (["home", "draw", "away"] as const).map((s, i) => [s, odds[i], i === winner ? "win" : "loss"]),
    { row: "football.h2h", subject: null, name: null, line: null, ...over },
  );

/** Ensidiga spelarlinjer: `perMatch` per match, utfall dragna ur logit(p) = a + b·logit(1/odds). */
function oneSided(n: number, opts: { book?: string; perMatch?: number; seed?: number; a?: number; b?: number; prefix?: string } = {}): LineRow[] {
  const { book = "svenskaspel", perMatch = 20, seed = 1, a = -0.2, b = 1.1, prefix = "m" } = opts;
  const next = random(seed);
  return Array.from({ length: n }, (_, i) => {
    const match = Math.floor(i / perMatch);
    // Korta odds: många går in, så att spärrens felmarginal blir liten nog.
    const odds = 1.2 + next() * 1.5;
    const win = next() < sigmoid(a + b * logit(1 / odds));
    return row([["over", odds, win ? "win" : "loss"]], { book, fixtureId: `${prefix}${match}`, start: at(match) });
  });
}

/** Jämna points: varje match har `per` linjer till odds 2, varav `wins(match)` går in. */
function points(matches: number, per: number, wins: (match: number) => number): Point[] {
  return Array.from({ length: matches }, (_, m) =>
    Array.from({ length: per }, (_, i): Point => ({ fixtureId: `m${m}`, start: at(m), book: "x", odds: 2, win: i < wins(m) ? 1 : 0 })),
  ).flat();
}

describe("fitLogit och spärren", () => {
  it("fitLogit hittar tillbaka till a och b", () => {
    const next = random(7);
    const drawn = Array.from({ length: 20_000 }, () => {
      const odds = 1.3 + next() * 6;
      return { odds, win: (next() < sigmoid(-0.2 + 1.1 * logit(1 / odds)) ? 1 : 0) as 0 | 1 };
    });
    const fit = fitLogit(drawn);
    expect(fit.n).toBe(20_000);
    expect(Math.abs(fit.a + 0.2)).toBeLessThan(0.05);
    expect(Math.abs(fit.b - 1.1)).toBeLessThan(0.05);
  });

  it("jämna matcher går igenom", () => {
    const gate = runGate(points(90, 20, () => 10));
    expect(gate).toMatchObject({ ok: true, matches: 30, hits: 300 });
    expect(gate.expected).toBeCloseTo(300, 6);
  });

  it("spärren faller när de nya matcherna skiljer 15 %", () => {
    const gate = runGate(points(90, 20, (m) => (m < 60 ? 10 : 11.5 + (m % 2 ? 0.5 : -0.5))));
    expect(gate.errPct).toBeCloseTo(15, 0);
    expect(gate.marginPct).toBeLessThan(10);
    expect(gate.ok).toBe(false);
  });

  it("spärren faller när felmarginalen är över 10 %", () => {
    // Provets tre matcher går 2 respektive 18 av 20: snittet stämmer men spridningen är för stor.
    const gate = runGate(points(12, 20, (m) => (m < 8 ? 10 : m % 2 ? 18 : 2)));
    expect(gate.errPct).toBeLessThanOrEqual(10);
    expect(gate.marginPct).toBeGreaterThan(10);
    expect(gate.ok).toBe(false);
  });
});

const usable: Calibration = {
  v: 1,
  at: at(0),
  method: "power",
  fits: { "*|football.sot.player": { a: -0.2, b: 1.1, n: 5000 } },
  gates: { "*|football.sot.player": { ok: true, matches: 60, hits: 100, expected: 100, errPct: 0, marginPct: 5 } },
};

describe("priceRow", () => {
  it("tvåsidig linje blir uppmätt och rättvisa oddsen högre än stängningen", () => {
    const priced = priceRow(row([["over", 1.9], ["under", 1.9]]), null);
    expect(priced).toMatchObject({ kind: "measured", costPct: 5, fair: [2, 2] });
  });

  it("proportionell metod delar marginalen efter 1/odds", () => {
    const priced = priceRow(h2h([1.5, 4, 6], 0), { ...usable, method: "proportional" });
    const sum = 1 / 1.5 + 1 / 4 + 1 / 6;
    expect(priced.fair).toEqual([1.5, 4, 6].map((o) => Math.round(o * sum * 1000) / 1000));
  });

  it("ensidig linje utan godkänd spärr får inget pris", () => {
    const line = row([["over", 2.5]]);
    const failed = { ...usable, gates: { "*|football.sot.player": { ...usable.gates["*|football.sot.player"], ok: false } } };
    for (const c of [null, failed, { ...usable, gates: {} }]) {
      expect(priceRow(line, c)).toMatchObject({ kind: null, costPct: null, fair: [null] });
    }
  });

  it("ensidig linje med godkänd spärr blir uppskattad", () => {
    const priced = priceRow(row([["over", 2.5]]), usable);
    expect(priced.kind).toBe("estimated");
    expect(priced.costPct).toBeNull();
    expect(priced.fair[0]).toBeCloseTo(1 / sigmoid(-0.2 + 1.1 * logit(1 / 2.5)), 3);
  });

  it("uppskattar inte över odds 15, under-sidan eller en marknad utan spelare", () => {
    expect(priceRow(row([["over", 16]]), usable).kind).toBeNull();
    expect(priceRow(row([["under", 2]]), usable).kind).toBeNull();
    expect(priceRow(row([["over", 2]], { subject: null, name: null }), usable).kind).toBeNull();
  });

  it("tvåsidig marknad med en sida borta blir inte uppmätt", () => {
    const gone = priceRow(row([["over", 1.9], ["under", null]]), usable);
    expect(gone).toMatchObject({ kind: null, fair: [null, null] });
    const noDraw = row([["home", 2], ["away", 3]], { row: "football.h2h", subject: null, name: null, line: null });
    expect(priceRow(noDraw, usable).kind).toBeNull();
  });

  it("uppskattat pris blir null när rättvis sannolikhet är över 0,80", () => {
    // 1/1,10 = 0,91 och uppskattningen ger 0,86: under stängningens sannolikhet men över 0,80.
    const sure = { ...usable, fits: { "*|football.sot.player": { a: -0.5, b: 1, n: 5000 } } };
    expect(priceRow(row([["over", 1.1]]), sure)).toMatchObject({ kind: null, fair: [null] });
    expect(priceRow(row([["over", 1.5]]), sure).kind).toBe("estimated");
  });

  it("uppskattat pris blir null när rättvist odds ligger under stängningen", () => {
    // a > 0 och b = 1: sannolikheten blir högre än 1/odds, alltså rättvist odds under 3,00.
    const generous = { ...usable, fits: { "*|football.sot.player": { a: 0.2, b: 1, n: 5000 } } };
    expect(priceRow(row([["over", 3]]), generous)).toMatchObject({ kind: null, fair: [null] });
  });

  it("summa under 1 ger inget pris", () => {
    expect(priceRow(row([["over", 2.2], ["under", 2.2]]), null)).toMatchObject({ kind: null, costPct: null, fair: [null, null] });
  });
});

describe("calibrate", () => {
  it("proportionell metod väljs bara om den ger lägre logloss på 1X2", () => {
    const odds: [number, number, number] = [1.3, 5, 9];
    // Favoriten vinner alltid: power ger den högst sannolikhet. Skrällen alltid: proportionell.
    const favourites = Array.from({ length: 20 }, (_, i) => h2h(odds, 0, { fixtureId: `m${i}` }));
    const longshots = Array.from({ length: 20 }, (_, i) => h2h(odds, 2, { fixtureId: `m${i}` }));
    expect(calibrate(favourites, at(0)).method).toBe("power");
    expect(calibrate(longshots, at(0)).method).toBe("proportional");
  });

  it("bara 999 linjer hos ett bolag ger den gemensamma uppskattningen", () => {
    const rows = [...oneSided(999), ...oneSided(1200, { book: "coolbet", seed: 11 })];
    const c = calibrate(rows, at(0));
    expect(c.fits["svenskaspel|football.sot.player"]).toBeUndefined();
    expect(c.fits["coolbet|football.sot.player"].n).toBe(1200);
    expect(c.fits["*|football.sot.player"].n).toBe(2199);
    expect(c.gates["*|football.sot.player"].ok).toBe(true);
    const priced = priceRow(rows[0], c);
    expect(priced.kind).toBe("estimated");
    const shared = c.fits["*|football.sot.player"];
    expect(priced.fair[0]).toBeCloseTo(1 / sigmoid(shared.a + shared.b * logit(1 / rows[0].sides[0].close!)), 3);
  });

  it("under 1 000 linjer totalt ger ingen uppskattning", () => {
    expect(calibrate(oneSided(999), at(0)).fits).toEqual({});
  });

  it("varje ensidig linje är underlag, även hos ett bolag som annars har båda sidor", () => {
    const two = Array.from({ length: 30 }, (_, i) => row([["over", 1.9, "win"], ["under", 1.9, "loss"]], { book: "coolbet", fixtureId: `m${i}` }));
    const stray = oneSided(10, { book: "coolbet" });
    const c = calibrate([...two, ...stray, ...oneSided(1000)], at(0));
    expect(c.fits["*|football.sot.player"].n).toBe(1010);
    expect(c).not.toHaveProperty("twoSided");
  });
});

const priced = (r: LineRow): PricedRow => priceRow(r, null);

describe("marketCosts", () => {
  const two = (n: number, over: Partial<LineRow> = {}) =>
    Array.from({ length: n }, (_, i) =>
      priced(row([["over", 1.9], ["under", 1.9]], { row: "football.goals", subject: null, name: null, line: 2.5, fixtureId: `m${i}`, ...over })),
    );

  it("kostnad 1 − 1/S", () => {
    expect(marketCosts(two(30), at(0)).rows).toEqual([{ key: "football.goals", side: null, cost: { svenskaspel: { pct: 5, n: 30 } } }]);
  });

  it("29 linjer är för få", () => {
    expect(marketCosts(two(29), at(0)).rows).toEqual([]);
  });

  it("matcher som bara hämtats för egna spel räknas inte, unibet.se räknas", () => {
    expect(marketCosts(two(30, { competition: "allsvenskan" }), at(0)).rows).toEqual([]);
    expect(Object.keys(marketCosts(two(30, { book: "unibet.se" }), at(0)).rows[0].cost)).toEqual(["unibet.se"]);
  });

  it("ensidig marknad: förlusten vid blint spel på odds upp till 6, minst 300 linjer", () => {
    // Var tredje går in till odds 2: −1/3. Odds 8 räknas inte.
    const lines = Array.from({ length: 300 }, (_, i) => priced(row([["over", 2, i % 3 ? "loss" : "win"]], { fixtureId: `m${i}` })));
    const long = priced(row([["over", 8, "win"]], { fixtureId: "lång" }));
    expect(marketCosts([...lines, long], at(0)).rows).toEqual([
      { key: "football.sot.player", side: null, cost: { svenskaspel: { pct: 33.3, n: 300 } } },
    ]);
    expect(marketCosts(lines.slice(1), at(0)).rows).toEqual([]);
  });

  it("fotbollens spelarmarknader räknas blint även när bolaget har båda sidor", () => {
    const lines = Array.from({ length: 300 }, (_, i) =>
      priced(row([["over", 2, i % 3 ? "loss" : "win"], ["under", 1.9, i % 3 ? "win" : "loss"]], { fixtureId: `m${i}` })),
    );
    expect(marketCosts(lines, at(0)).rows).toEqual([
      { key: "football.sot.player", side: null, cost: { svenskaspel: { pct: 33.3, n: 300 } } },
    ]);
  });

  const nba = (i: number, line: number, odds: [number, number], overWins: boolean) =>
    priced(
      row([["over", odds[0], overWins ? "win" : "loss"], ["under", odds[1], overWins ? "loss" : "win"]], {
        sport: "nba",
        competition: "nba",
        row: "nba.points.player",
        fixtureId: `m${i}`,
        line,
      }),
    );

  it("spelarlinjer med två sidor: förlusten per sida på den jämnaste linjen", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [
      nba(i, 20.5, [1.9, 1.9], i % 5 < 2),
      // Ojämn linje för samma spelare: räknas inte.
      nba(i, 25.5, [4, 1.2], true),
    ]).flat();
    expect(marketCosts(rows, at(0)).rows).toEqual([
      { key: "nba.points.player", side: "over", cost: { svenskaspel: { pct: 24, n: 1000 } } },
      { key: "nba.points.player", side: "under", cost: { svenskaspel: { pct: -14, n: 1000 } } },
    ]);
  });

  const ladder = (i: number, line: number, odds: number) =>
    priced(row([["over", odds, "loss"]], { sport: "nba", competition: "nba", row: "nba.points.player", fixtureId: `m${i}`, line }));

  it("stegar räknas inte när hälften av spelarmatcherna har en linje med båda sidor", () => {
    // Tre stegar per spelare, alltså långt under hälften av linjerna men alla spelarmatcher.
    const rows = Array.from({ length: 1000 }, (_, i) => [
      nba(i, 20.5, [1.9, 1.9], i % 5 < 2),
      ladder(i, 24.5, 3),
      ladder(i, 29.5, 6),
      ladder(i, 34.5, 5),
    ]).flat();
    expect(marketCosts(rows, at(0)).rows).toEqual([
      { key: "nba.points.player", side: "over", cost: { svenskaspel: { pct: 24, n: 1000 } } },
      { key: "nba.points.player", side: "under", cost: { svenskaspel: { pct: -14, n: 1000 } } },
    ]);
  });

  it("färre än 30 tvåsidiga linjer ger blint spel på över, från 30 räknas de tvåsidiga", () => {
    const ladders = Array.from({ length: 300 }, (_, i) => ladder(i, 24.5, 3));
    const two = (n: number) => Array.from({ length: n }, (_, i) => nba(1000 + i, 20.5, [1.9, 1.9], true));
    const costs = (n: number) => marketCosts([...ladders, ...two(n)], at(0)).rows.map((r) => [r.side, r.cost.svenskaspel.n]);
    expect(costs(29)).toEqual([["over", 329]]);
    expect(costs(30)).toEqual([["over", 30], ["under", 30]]);
  });

  it("under 1 000 linjer ger medianen på båda raderna", () => {
    const rows = Array.from({ length: 999 }, (_, i) => nba(i, 20.5, [1.9, 1.9], true));
    expect(marketCosts(rows, at(0)).rows.map((r) => [r.side, r.cost.svenskaspel])).toEqual([
      ["over", { pct: 5, n: 999 }],
      ["under", { pct: 5, n: 999 }],
    ]);
  });
});

describe("publishCosts", () => {
  it("ersätter raden i en transaktion", async () => {
    const calls: unknown[] = [];
    const db: CostWriter = {
      syncLog: {
        deleteMany: (a) => (calls.push(["deleteMany", a]), "d"),
        create: (a) => (calls.push(["create", a]), "c"),
      },
      $transaction: async (ops) => calls.push(["transaction", ops]),
    };
    const table = { v: 1 as const, at: at(0), rows: [] };
    await publishCosts(db, table);
    expect(calls).toEqual([
      ["deleteMany", { where: { kind: MARKET_COST_KIND } }],
      ["create", { data: { kind: MARKET_COST_KIND, summary: JSON.stringify(table) } }],
      ["transaction", ["d", "c"]],
    ]);
  });
});

describe("dropOutliers", () => {
  const BOOKS = ["a", "b", "c"];
  const team = (book: string, line: number, over: number, under: number, over_: Partial<LineRow> = {}) =>
    row([["over", over], ["under", under]], { book, row: "football.corners.team", subject: "home", name: null, line, ...over_ });
  const agreed = (line: number) => BOOKS.map((book) => team(book, line, 1.9, 1.9));
  const books = (rows: LineRow[]) => [...new Set(rows.map((r) => r.book))].sort();

  it("bolaget kastas för marknaden och laget när minst hälften av linjerna avviker", () => {
    const rows = [
      ...agreed(2.5),
      ...agreed(4.5),
      team("x", 2.5, 4, 1.22),
      team("x", 4.5, 1.9, 1.9),
      // Andra laget och andra marknaden rörs inte.
      team("x", 2.5, 1.9, 1.9, { subject: "away" }),
      team("x", 2.5, 1.9, 1.9, { row: "football.goals.team" }),
    ];
    const out = dropOutliers(rows);
    expect(out.dropped).toEqual(["m1 x football.corners.team full home"]);
    expect(out.rows).toHaveLength(rows.length - 2);
  });

  it("en ensam avvikare bland tre jämförbara linjer kastar bara den linjen", () => {
    const rows = [...agreed(2.5), ...agreed(3.5), ...agreed(4.5), team("x", 2.5, 1.22, 4), team("x", 3.5, 1.9, 1.9), team("x", 4.5, 1.9, 1.9)];
    const out = dropOutliers(rows);
    expect(out.dropped).toEqual([]);
    expect(out.droppedLines).toEqual(["m1 x football.corners.team full home"]);
    expect(out.rows).toHaveLength(rows.length - 1);
    expect(out.rows.filter((r) => r.book === "x").map((r) => r.line)).toEqual([3.5, 4.5]);
  });

  it("med tre bolag kastas den avvikande, inte de två som är överens", () => {
    // Medianen av två är deras snitt, så ett grovt fel drar även de andra över tröskeln.
    const rows = [team("a", 2.5, 1.9, 1.9), team("b", 2.5, 1.9, 1.9), team("x", 2.5, 8, 1.05)];
    expect(books(dropOutliers(rows).rows)).toEqual(["a", "b"]);
  });

  it("tvåsidiga linjer tål 0,7 logit och ensidiga 1,0", () => {
    const only = (book: string, odds: number) => row([["over", odds]], { book });
    // 3,50 mot 2,00 är 0,92 logit, 4,00 mot 2,00 är 1,10.
    expect(dropOutliers([...BOOKS.map((book) => only(book, 2)), only("x", 3.5)]).droppedLines).toEqual([]);
    expect(books(dropOutliers([...BOOKS.map((book) => only(book, 2)), only("x", 4)]).rows)).toEqual(BOOKS);
    // Tvåsidigt 2,87/1,40 mot 1,90/1,90 är 0,72 logit.
    expect(books(dropOutliers([...agreed(2.5), team("x", 2.5, 2.87, 1.4)]).rows)).toEqual(BOOKS);
  });

  it("en linje med bara ett annat bolag går inte att jämföra", () => {
    expect(dropOutliers([team("a", 2.5, 1.9, 1.9), team("x", 2.5, 4, 1.22)]).dropped).toEqual([]);
  });

  it("ensidiga linjer jämförs bara med ensidiga", () => {
    const only = (book: string, odds: number) => row([["over", odds]], { book });
    const two = BOOKS.map((book) => row([["over", 1.9], ["under", 1.9]], { book }));
    expect(dropOutliers([...two, only("x", 6)]).dropped).toEqual([]);
    const ladder = [...BOOKS.map((book) => only(book, 2)), only("x", 6)];
    expect(books(dropOutliers(ladder).rows)).toEqual(BOOKS);
  });

  const prop = (name: string, line: number, over: number, under?: number) =>
    row(under ? [["over", over], ["under", under]] : [["over", over]], { book: "x", row: "nba.threes.player", name, line });

  it("bolagets egna linjer får inte säga emot varandra, även utan andra bolag", () => {
    // Över 0,5 kan inte vara mindre troligt än över 1,5: linjen är fel märkt.
    const rows = [prop("A", 0.5, 1.95, 1.75), prop("A", 1.5, 1.2), prop("B", 0.5, 2, 1.7), prop("B", 1.5, 1.3)];
    expect(dropOutliers(rows)).toMatchObject({ rows: [], dropped: ["m1 x nba.threes.player full"] });
  });

  it("en ensam motsägelse bland tre spelare kastar inget, och vanliga stegar går igenom", () => {
    const ladder = (name: string) => [prop(name, 1.5, 1.3), prop(name, 2.5, 1.9, 1.9), prop(name, 3.5, 3.4)];
    const rows = [prop("A", 0.5, 1.95, 1.75), prop("A", 1.5, 1.2), ...ladder("B"), ...ladder("C")];
    expect(dropOutliers(rows).dropped).toEqual([]);
  });

  const threes = (book: string, line: number, over: number, under: number, name = "A") =>
    row([["over", over], ["under", under]], { book, row: "nba.threes.player", name, line });

  it("jämnt pris på halva linjen mot de andras är fel märkt, även utan samma linje hos någon", () => {
    const others = BOOKS.map((book) => threes(book, 1.5, 1.9, 1.9));
    const out = dropOutliers([...others, threes("x", 0.5, 1.95, 1.75)]);
    expect(out.dropped).toEqual(["m1 x nba.threes.player full"]);
    expect(books(out.rows)).toEqual(BOOKS);
  });

  it("en lägre linje till klart kortare odds går igenom, liksom en punkt isär", () => {
    const others = BOOKS.map((book) => threes(book, 1.5, 1.9, 1.9));
    expect(dropOutliers([...others, threes("x", 0.5, 1.2, 4.2)]).dropped).toEqual([]);
    const points = [...BOOKS.map((book) => threes(book, 20.5, 1.9, 1.9)), threes("x", 19.5, 1.9, 1.9)];
    expect(dropOutliers(points).dropped).toEqual([]);
  });

  it("vanlig oenighet om priset kastar inget", () => {
    expect(dropOutliers([...agreed(2.5), team("x", 2.5, 2.3, 1.6)]).dropped).toEqual([]);
  });
});
