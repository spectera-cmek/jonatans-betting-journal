// Marginalen bort: uppmätta och uppskattade rättvisa priser, spärren och vad marknaderna kostar.
// Ett pris som inte går att försvara är null.

import { devigPowerN } from "../fairOdds";
import { MARKET_ROWS, type Side } from "../marketKey";
import type { MarketCostTable } from "../marketCost";
import { COMPETITIONS } from "./config";
import type { LineRow, PricedRow } from "./rows";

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
  /** "<bolag>|<marknad>" eller "*|<marknad>". */
  fits: Record<string, Fit>;
  gates: Record<string, Gate>;
  /** Spelarmarknader där bolaget har båda sidor: där uppskattas aldrig en linje med en sida borta. */
  twoSided?: string[];
}

/** Högsta odds som uppskattas, och som uppskattningen räknas på. */
const MAX_ESTIMATE_ODDS = 15;
const MIN_FIT_LINES = 1000;
const MAX_GATE_PCT = 10;

/* ------------------------------- marginalen ------------------------------- */

const SIDE_SETS: Side[][] = [["over", "under"], ["home", "away"], ["yes", "no"]];

/** Stängningarna i radens ordning, om bolaget har alla utfall vid start. */
export function allCloses(row: LineRow): number[] | null {
  const have = new Set(row.sides.map((s) => s.side));
  const need: Side[] | undefined =
    row.row === "football.h2h" ? ["home", "draw", "away"] : SIDE_SETS.find((set) => set.some((s) => have.has(s)));
  if (!need || row.sides.length !== need.length || !need.every((s) => have.has(s))) return null;
  const closes = row.sides.map((s) => s.close);
  return closes.every((c): c is number => c !== null) ? closes : null;
}

const overround = (odds: number[]) => odds.reduce((s, o) => s + 1 / o, 0);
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
    if (sum < EVEN) return none();
    const p = c?.method === "proportional" ? closes.map((o) => 1 / o / sum) : devigPowerN(closes);
    return p ? priced("measured", round((1 - 1 / sum) * 100, 2), p) : none();
  }

  const only = estimable(row);
  if (only === null || !c || c.twoSided?.includes(`${row.book}|${row.row}`)) return none();
  const own = `${row.book}|${row.row}`;
  const key = c.fits[own] ? own : `*|${row.row}`;
  const fit = c.fits[key];
  if (!fit || !c.gates[key]?.ok) return none();
  return priced("estimated", null, [sigmoid(fit.a + fit.b * logit(1 / only))]);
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
  if (!closes || winner < 0 || overround(closes) < EVEN) return null;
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

/** Räknar på de äldsta två tredjedelarna av matcherna och prövar på resten. */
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

/** Går en gång genom raderna: bara underlaget sparas. */
export function calibrate(rows: Iterable<LineRow>, at: string): Calibration {
  const sides = new Map<string, { lines: number; all: number }>();
  const points = new Map<string, { row: string; points: Point[] }>();
  let power = 0;
  let proportional = 0;

  for (const r of rows) {
    const loss = logloss1x2(r);
    if (loss) {
      power += loss.power;
      proportional += loss.proportional;
    }
    if (r.subject !== "player" || !r.sides.some((s) => s.close !== null)) continue;
    const key = `${r.book}|${r.row}`;
    const count = sides.get(key) ?? { lines: 0, all: 0 };
    count.lines++;
    if (allCloses(r)) count.all++;
    sides.set(key, count);

    // Bara den som startade har ett facit i fotboll.
    const odds = estimable(r);
    const result = r.results[0];
    if (odds === null || (result !== "win" && result !== "loss")) continue;
    const group = points.get(key) ?? { row: r.row, points: [] };
    group.points.push({ fixtureId: r.fixtureId, start: r.start, book: r.book, odds, win: result === "win" ? 1 : 0 });
    points.set(key, group);
  }

  const twoSided = [...sides].filter(([, c]) => c.all * 2 >= c.lines).map(([key]) => key).sort();
  const usable = [...points].filter(([key]) => !twoSided.includes(key)).sort(([a], [b]) => a.localeCompare(b));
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
  return { v: 1, at, method: proportional < power - 1e-9 ? "proportional" : "power", fits, gates, twoSided };
}

/* ------------------------------ kostnadstabellen -------------------------- */

const MIN_MEDIAN_LINES = 30;
const MIN_BLIND_LINES = 300;
const MIN_SIDE_LINES = 1000;
const MAX_BLIND_ODDS = 6;

const TABLE_COMPETITIONS = new Set(COMPETITIONS.filter((c) => !c.ownBetsOnly).map((c) => c.key));
const BY_SIDE = new Set(MARKET_ROWS.filter((m) => m.bySide).map((m) => m.key));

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

interface Market {
  lines: number;
  all: number;
  costs: number[];
  blind: { sum: number; n: number };
  /** Jämnaste linjen per match och spelare. */
  even: Map<string, { gap: number; over: number; under: number }>;
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

type Cost = { pct: number; n: number };
// Blint: förlusten är minus vinsten.
const loss = (sum: number, n: number): Cost => ({ pct: round((-sum / n) * 100, 1), n });

/** Bolagets kostnad på marknaden: [över eller hela marknaden, under]. */
function marketCost(m: Market, bySide: boolean): [Cost | null, Cost | null] {
  // Ett bolag har en metod per marknad, så att kolumnen aldrig blandar dem.
  if (m.all * 2 < m.lines) return [m.blind.n >= MIN_BLIND_LINES ? loss(m.blind.sum, m.blind.n) : null, null];
  if (bySide && m.even.size >= MIN_SIDE_LINES) {
    const even = [...m.even.values()];
    return [loss(even.reduce((s, e) => s + e.over, 0), even.length), loss(even.reduce((s, e) => s + e.under, 0), even.length)];
  }
  const cost = m.costs.length >= MIN_MEDIAN_LINES ? { pct: round(median(m.costs), 1), n: m.costs.length } : null;
  return [cost, bySide ? cost : null];
}

export function marketCosts(rows: Iterable<PricedRow>, at: string): MarketCostTable {
  const markets = new Map<string, Map<string, Market>>();

  for (const r of rows) {
    if (!TABLE_COMPETITIONS.has(r.competition) || !r.sides.some((s) => s.close !== null)) continue;
    let books = markets.get(r.row);
    if (!books) markets.set(r.row, (books = new Map()));
    let m = books.get(r.book);
    if (!m) books.set(r.book, (m = { lines: 0, all: 0, costs: [], blind: { sum: 0, n: 0 }, even: new Map() }));

    m.lines++;
    const closes = allCloses(r);
    if (closes) m.all++;
    if (r.kind === "measured" && r.costPct !== null) m.costs.push(r.costPct);

    const over = r.sides.findIndex((s) => s.side === "over" || s.side === "yes");
    const odds = over < 0 ? null : r.sides[over].close;
    if (odds !== null && odds <= MAX_BLIND_ODDS) {
      const won = profit(r.results[over], odds);
      if (won !== null) {
        m.blind.sum += won;
        m.blind.n++;
      }
    }

    if (!BY_SIDE.has(r.row) || !closes) continue;
    const under = 1 - over;
    const a = profit(r.results[over], closes[over]);
    const b = profit(r.results[under], closes[under]);
    if (a === null || b === null) continue;
    const gap = Math.abs(1 / closes[over] - 1 / closes[under]);
    const key = `${r.fixtureId}|${r.period}|${r.name}`;
    const best = m.even.get(key);
    if (!best || gap < best.gap) m.even.set(key, { gap, over: a, under: b });
  }

  const table: MarketCostTable = { v: 1, at, rows: [] };
  for (const { key, bySide } of MARKET_ROWS) {
    const books = [...(markets.get(key) ?? [])].sort(([a], [b]) => a.localeCompare(b));
    const costs = books.map(([book, m]) => [book, marketCost(m, bySide)] as const);
    for (const [i, side] of (bySide ? (["over", "under"] as const) : ([null] as const)).entries()) {
      const cost = Object.fromEntries(costs.flatMap(([book, c]) => (c[i] ? [[book, c[i]!]] : [])));
      if (Object.keys(cost).length) table.rows.push({ key, side, cost });
    }
  }
  return table;
}
