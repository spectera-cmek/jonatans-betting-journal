// Marginalen bort: uppmätta och uppskattade rättvisa priser, spärren och vad marknaderna kostar.
// Ett pris som inte går att försvara är null.

import { devigPowerN } from "../fairOdds";
import { MARKET_ROWS } from "../marketKey";
import type { MarketCostTable } from "../marketCost";
import { COMPETITIONS } from "./config";
import { allCloses, median, overround, tooWide, type LineRow, type PricedRow } from "./rows";

export interface Point {
  fixtureId: string;
  start: string;
  book: string;
  odds: number;
  win: 0 | 1;
}
export interface Fit {
  a: number;
  b: number;
  n: number;
}
export interface Gate {
  ok: boolean;
  /** Matcherna i provet (nyaste tredjedelen). */
  matches: number;
  hits: number;
  expected: number;
  errPct: number;
  marginPct: number;
}
export interface Calibration {
  v: 1;
  at: string;
  method: "power" | "proportional";
  /** Metodvalet: logloss på 1X2, power minus proportionell, i snitt per match och med standardfel. */
  h2h?: { matches: number; diff: number; se: number };
  /** "<bolag>|<marknad>" eller "*|<marknad>". */
  fits: Record<string, Fit>;
  gates: Record<string, Gate>;
}

/** Högsta odds som uppskattas, och som uppskattningen räknas på. */
// Över 5 blir uppskattningen för generös: 5-8 gav 9-19 % färre vinster än väntat (mätt 2026-12).
const MAX_ESTIMATE_ODDS = 5;
const MIN_FIT_LINES = 1000;
const MAX_GATE_PCT = 10;
// Uppskattningen är för generös vid korta odds: över det här ges inget pris.
const MAX_ESTIMATE_P = 0.8;

/* ------------------------------- marginalen ------------------------------- */

// 2,00 mot 2,00 är en marginal på noll, inte ett fel.
const EVEN = 1 - 1e-9;

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const round = (x: number, decimals: number) => Math.round(x * 10 ** decimals) / 10 ** decimals;

export function priceRow(row: LineRow, c: Calibration | null): PricedRow {
  const priced = (kind: PricedRow["kind"], costPct: number | null, p: (number | null)[]): PricedRow => ({
    ...row,
    kind,
    costPct,
    fair: p.map((q) => (q === null ? null : round(1 / q, 3))),
  });
  const none = () => priced(null, null, row.sides.map(() => null));

  const closes = allCloses(row);
  if (closes) {
    const sum = overround(closes);
    // Under 1 är priserna gamla eller från olika stunder: marginalen går inte att räkna ut.
    if (sum < EVEN || tooWide(closes)) return none();
    const p = c?.method === "proportional" ? closes.map((o) => 1 / o / sum) : devigPowerN(closes);
    return p ? priced("measured", round((1 - 1 / sum) * 100, 2), p) : none();
  }

  const only = estimable(row);
  if (only === null || !c) return none();
  const own = `${row.book}|${row.row}`;
  const key = c.fits[own] ? own : `*|${row.row}`;
  const fit = c.fits[key];
  if (!fit || !c.gates[key]?.ok) return none();
  const p = sigmoid(fit.a + fit.b * logit(1 / only));
  // Ett rättvist odds under stängningen skulle säga att bolaget gav bort pengar.
  return p > MAX_ESTIMATE_P || p > 1 / only + 1e-9 ? none() : priced("estimated", null, [p]);
}

/** Stängningen på en ensidig spelarlinje som får uppskattas, annars null. */
function estimable(row: LineRow): number | null {
  if (row.subject !== "player" || row.sides.length !== 1 || row.sides[0].side !== "over") return null;
  // Bara "minst ett kort" går att rätta, så bara den linjen är prövad.
  if (row.row === "football.cards.player" && row.line !== 0.5) return null;
  const odds = row.sides[0].close;
  return odds !== null && odds > 1 && odds <= MAX_ESTIMATE_ODDS ? odds : null;
}

/** −log av sannolikheten för det som hände i en 1X2, med båda metoderna. */
export function logloss1x2(row: LineRow): { power: number; proportional: number } | null {
  if (row.row !== "football.h2h") return null;
  const closes = allCloses(row);
  const winner = row.results.indexOf("win");
  if (!closes || winner < 0 || overround(closes) < EVEN || tooWide(closes)) return null;
  const power = devigPowerN(closes);
  if (!power) return null;
  return { power: -Math.log(power[winner]), proportional: -Math.log(1 / closes[winner] / overround(closes)) };
}

/* ------------------------------ uppskattningen ---------------------------- */

/** logit(p) = a + b · logit(1/odds), med Newtons metod. */
export function fitLogit(points: { odds: number; win: 0 | 1 }[]): Fit {
  let a = 0;
  let b = 1;
  const x = points.map((r) => logit(1 / r.odds));
  for (let step = 0; step < 40; step++) {
    let g0 = 0;
    let g1 = 0;
    // Den lilla diagonalen håller ekvationen lösbar när alla odds är lika.
    let h0 = 1e-9;
    let h1 = 0;
    let h2 = 1e-9;
    for (let i = 0; i < points.length; i++) {
      const p = sigmoid(a + b * x[i]);
      const w = p * (1 - p);
      const e = points[i].win - p;
      g0 += e;
      g1 += e * x[i];
      h0 += w;
      h1 += w * x[i];
      h2 += w * x[i] * x[i];
    }
    const det = h0 * h2 - h1 * h1;
    if (!(det > 0)) break;
    a += (h2 * g0 - h1 * g1) / det;
    b += (h0 * g1 - h1 * g0) / det;
  }
  return { a, b, n: points.length };
}

// Går inte att räkna: ett tal som alltid fäller, och som överlever JSON.
const UNKNOWN = 999;

/**
 * Räknar på de äldsta två tredjedelarna av matcherna och prövar på resten.
 * Felmarginalen räknar bara provets spridning, inte osäkerheten i anpassningen.
 */
export function runGate(points: Point[]): Gate {
  const starts = new Map(points.map((p) => [p.fixtureId, p.start]));
  const matches = [...starts].sort((x, y) => x[1].localeCompare(y[1]) || x[0].localeCompare(y[0]));
  const old = new Set(matches.slice(0, Math.floor((matches.length * 2) / 3)).map(([id]) => id));
  const train = points.filter((p) => old.has(p.fixtureId));
  const test = points.filter((p) => !old.has(p.fixtureId));
  const n = matches.length - old.size;
  const none: Gate = { ok: false, matches: n, hits: 0, expected: 0, errPct: UNKNOWN, marginPct: UNKNOWN };
  if (!train.length || !test.length) return none;

  const fit = fitLogit(train);
  let hits = 0;
  let expected = 0;
  // Skillnaden mot väntat per match: linjer i samma match hänger ihop.
  const diff = new Map<string, number>();
  for (const p of test) {
    const q = sigmoid(fit.a + fit.b * logit(1 / p.odds));
    hits += p.win;
    expected += q;
    diff.set(p.fixtureId, (diff.get(p.fixtureId) ?? 0) + p.win - q);
  }
  if (!(expected > 0)) return none;
  const mean = (hits - expected) / n;
  const squares = [...diff.values()].reduce((s, d) => s + (d - mean) ** 2, 0);
  const errPct = (Math.abs(hits - expected) / expected) * 100;
  const marginPct = n > 1 ? ((1.96 * Math.sqrt((squares * n) / (n - 1))) / expected) * 100 : UNKNOWN;
  return { ok: errPct <= MAX_GATE_PCT && marginPct <= MAX_GATE_PCT, matches: n, hits, expected, errPct, marginPct };
}

/** Snitt och standardfel för skillnaderna, en per match. */
function paired(diffs: number[]): NonNullable<Calibration["h2h"]> {
  const n = diffs.length;
  const diff = n ? diffs.reduce((s, d) => s + d, 0) / n : 0;
  const se = n > 1 ? Math.sqrt(diffs.reduce((s, d) => s + (d - diff) ** 2, 0) / (n - 1) / n) : 0;
  return { matches: n, diff, se };
}

/** Går en gång genom raderna: bara underlaget sparas. */
export function calibrate(rows: Iterable<LineRow>, at: string): Calibration {
  const points = new Map<string, { row: string; points: Point[] }>();
  // Per match: skillnaden i logloss summerad över bolagen, och antalet bolag.
  const losses = new Map<string, { sum: number; books: number }>();

  for (const r of rows) {
    const loss = logloss1x2(r);
    if (loss) {
      const match = losses.get(r.fixtureId) ?? { sum: 0, books: 0 };
      match.sum += loss.power - loss.proportional;
      match.books++;
      losses.set(r.fixtureId, match);
    }
    // Bara den som startade har ett facit i fotboll.
    const odds = estimable(r);
    const result = r.results[0];
    if (odds === null || (result !== "win" && result !== "loss")) continue;
    const key = `${r.book}|${r.row}`;
    const group = points.get(key) ?? { row: r.row, points: [] };
    group.points.push({ fixtureId: r.fixtureId, start: r.start, book: r.book, odds, win: result === "win" ? 1 : 0 });
    points.set(key, group);
  }

  const usable = [...points].sort(([a], [b]) => a.localeCompare(b));
  const groups = new Map<string, Point[]>(usable.map(([key, g]) => [key, g.points]));
  for (const [, g] of usable) {
    const shared = `*|${g.row}`;
    const all = groups.get(shared) ?? [];
    for (const p of g.points) all.push(p);
    groups.set(shared, all);
  }

  const fits: Record<string, Fit> = {};
  const gates: Record<string, Gate> = {};
  for (const [key, list] of groups) {
    if (list.length < MIN_FIT_LINES) continue;
    fits[key] = fitLogit(list);
    gates[key] = runGate(list);
  }
  const h2h = paired([...losses.values()].map((m) => m.sum / m.books));
  // Power gäller tills proportionell är bättre än bruset: annars byter alla rättvisa priser fram och tillbaka.
  const method = h2h.matches > 1 && h2h.diff > 1e-9 && h2h.diff > 1.96 * h2h.se ? "proportional" : "power";
  return { v: 1, at, method, h2h, fits, gates };
}

/* ------------------------------ kostnadstabellen -------------------------- */

const MIN_MEDIAN_LINES = 30;
const MIN_BLIND_LINES = 300;
const MIN_SIDE_LINES = 1000;
const MAX_BLIND_ODDS = 6;

const TABLE_COMPETITIONS = new Set(COMPETITIONS.filter((c) => !c.ownBetsOnly).map((c) => c.key));
const BY_SIDE = new Set(MARKET_ROWS.filter((m) => m.bySide).map((m) => m.key));
// Fotbollens spelarlinjer mäts alltid lika, annars står 7 % marginal bredvid 45 % förlust för samma spel.
const ALWAYS_BLIND = new Set(MARKET_ROWS.filter((m) => m.sport === "football" && m.key.endsWith(".player")).map((m) => m.key));

/** Vinsten per satsad krona, eller null när linjen inte går att rätta. */
function profit(result: LineRow["results"][number], odds: number): number | null {
  switch (result) {
    case "win":
      return odds - 1;
    case "half_win":
      return (odds - 1) / 2;
    case "push":
      return 0;
    case "half_loss":
      return -0.5;
    case "loss":
      return -1;
    default:
      return null;
  }
}

/** Vinsten på en linje och matchen den hör till. */
interface Outcome {
  match: string;
  profit: number;
}

interface Market {
  costs: number[];
  blind: Outcome[];
  /** Jämnaste tvåsidiga linjen per spelarmatch. */
  even: Map<string, { gap: number; match: string; over: number; under: number }>;
}

type Cost = MarketCostTable["rows"][number]["cost"][string];

/** Förlusten i procent med felmarginalen, ±95 %. Linjer i samma match hänger ihop. */
function loss(outcomes: Outcome[]): Cost {
  const n = outcomes.length;
  const mean = outcomes.reduce((s, o) => s + o.profit, 0) / n;
  const diff = new Map<string, number>();
  for (const o of outcomes) diff.set(o.match, (diff.get(o.match) ?? 0) + o.profit - mean);
  const k = diff.size;
  const squares = [...diff.values()].reduce((s, d) => s + d * d, 0);
  // "|| 0": inte minus noll. En enda match säger ingenting om spridningen.
  const cost = { pct: round(-mean * 100, 1) || 0, n };
  return k > 1 ? { ...cost, moe: round(((1.96 * Math.sqrt((squares * k) / (k - 1))) / n) * 100, 1) } : cost;
}

/** Bolagets kostnad på marknaden: [över eller hela marknaden, under]. Ett bolag har en metod per marknad. */
function marketCost(m: Market, key: string, bySide: boolean): [Cost | null, Cost | null] {
  if (ALWAYS_BLIND.has(key)) return [m.blind.length >= MIN_BLIND_LINES ? loss(m.blind) : null, null];
  if (!bySide) return [m.costs.length >= MIN_MEDIAN_LINES ? { pct: round(median(m.costs), 1), n: m.costs.length } : null, null];
  if (m.even.size < MIN_SIDE_LINES) return [null, null];
  const even = [...m.even.values()];
  return [
    loss(even.map((e) => ({ match: e.match, profit: e.over }))),
    loss(even.map((e) => ({ match: e.match, profit: e.under }))),
  ];
}

export function marketCosts(rows: Iterable<PricedRow>, at: string): MarketCostTable {
  const markets = new Map<string, Map<string, Market>>();

  for (const r of rows) {
    if (!TABLE_COMPETITIONS.has(r.competition) || !r.sides.some((s) => s.close !== null)) continue;
    const closes = allCloses(r);
    if (closes && tooWide(closes)) continue;
    let books = markets.get(r.row);
    if (!books) markets.set(r.row, (books = new Map()));
    let m = books.get(r.book);
    if (!m) books.set(r.book, (m = { costs: [], blind: [], even: new Map() }));

    if (r.kind === "measured" && r.costPct !== null) m.costs.push(r.costPct);

    const over = r.sides.findIndex((s) => s.side === "over" || s.side === "yes");
    const odds = over < 0 ? null : r.sides[over].close;
    if (odds !== null && odds <= MAX_BLIND_ODDS) {
      const won = profit(r.results[over], odds);
      if (won !== null) m.blind.push({ match: r.fixtureId, profit: won });
    }

    if (!BY_SIDE.has(r.row) || !closes) continue;
    const key = `${r.fixtureId}|${r.period}|${r.name}`;
    const under = 1 - over;
    const a = profit(r.results[over], closes[over]);
    const b = profit(r.results[under], closes[under]);
    if (a === null || b === null) continue;
    const gap = Math.abs(1 / closes[over] - 1 / closes[under]);
    const best = m.even.get(key);
    if (!best || gap < best.gap) m.even.set(key, { gap, match: r.fixtureId, over: a, under: b });
  }

  const table: MarketCostTable = { v: 1, at, rows: [] };
  for (const { key, bySide } of MARKET_ROWS) {
    const books = [...(markets.get(key) ?? [])].sort(([a], [b]) => a.localeCompare(b));
    const costs = books.map(([book, m]) => [book, marketCost(m, key, bySide)] as const);
    for (const [i, side] of (bySide ? (["over", "under"] as const) : ([null] as const)).entries()) {
      const cost = Object.fromEntries(costs.flatMap(([book, c]) => (c[i] ? [[book, c[i]!]] : [])));
      if (Object.keys(cost).length) table.rows.push({ key, side, cost });
    }
  }
  return table;
}
