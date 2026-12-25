// Prisserier och facit → en rad per linje och bolag, och raderna som CSV.

import type { OpMarket } from "../oddspapi";
import { catalogLine, type CatalogLine, type Period, type Side } from "../marketKey";
import type { FixtureRow, RawBooks, RawMatch, Tick } from "./archive";
import type { DsSport } from "./config";
import { findByName, overUnderResult, type Facit, type PlayerFacit, type Result } from "./facit";

export interface SidePrice {
  side: Side;
  open: number | null;
  h24: number | null;
  h6: number | null;
  h2: number | null;
  close: number | null;
  closeAt: string | null;
}

export interface LineRow {
  fixtureId: string;
  sport: DsSport;
  competition: string;
  /** Den tid priserna räknas mot, se effectiveStart. */
  start: string;
  home: string;
  away: string;
  book: string;
  row: string;
  period: Period;
  subject: string | null;
  name: string | null;
  line: number | null;
  /** Bara de sidor bolaget satte pris på. */
  sides: SidePrice[];
  /** Samma ordning som sides. */
  results: (Result | null)[];
}

/** Fylls i av priceRow. */
export interface PricedRow extends LineRow {
  kind: "measured" | "estimated" | null;
  costPct: number | null;
  fair: (number | null)[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// En linje som dragits in får vara stängning om den drogs så här nära start.
const PULLED_MS = 10 * MINUTE;
// Så mycket senare än källan får arkivets start vara i fotboll och NBA.
const LATE_MS = 30 * MINUTE;

/* --------------------------------- tider ---------------------------------- */

/**
 * Starten priserna räknas mot. OddsPapis tid är ibland för sen i CS2, och då
 * skulle livepriser räknas som stängning: där gäller den tidigaste.
 */
export function effectiveStart(fixture: FixtureRow, facit: Facit | null, cs2StartAt: string | null): number {
  const listed = Date.parse(fixture.start);
  const source = Date.parse((fixture.sport === "cs2" ? (facit?.sourceStart ?? cs2StartAt) : facit?.sourceStart) ?? "");
  if (!Number.isFinite(source)) return listed;
  if (fixture.sport === "cs2") return Math.min(listed, source);
  return listed - source > LATE_MS ? source : listed;
}

// Ett uttag kan stå med priset 0 eller 1: det är inget pris.
const live = (price: number, active: number | boolean) => Boolean(active) && price > 1;

/** Priset som låg ute vid tidpunkten. null om linjen inte fanns eller var indragen. */
function priceAt(ticks: Tick[], ms: number): number | null {
  let price: number | null = null;
  for (const [at, value, active] of ticks) {
    if (at > ms) break;
    price = live(value, active) ? value : null;
  }
  return price;
}

/** Sista priset före start, om linjen låg ute då eller drogs in tidigast 10 minuter före. */
export function closing(ticks: Tick[], startMs: number): { price: number; at: number } | null {
  let last: { price: number; at: number } | null = null;
  let pulled: number | null = null;
  for (const [at, price, active] of ticks) {
    if (at >= startMs) break;
    if (live(price, active)) {
      last = { price, at };
      pulled = null;
    } else pulled ??= at;
  }
  return pulled !== null && startMs - pulled > PULLED_MS ? null : last;
}

/** null när bolaget aldrig hade sidan ute före start. */
function sidePrice(side: Side, ticks: Tick[], startMs: number): SidePrice | null {
  const before = ticks.filter(([at]) => at < startMs);
  const first = before.find(([, price, active]) => live(price, active));
  if (!first) return null;
  const close = closing(before, startMs);
  return {
    side,
    open: first[1],
    h24: priceAt(before, startMs - 24 * HOUR),
    h6: priceAt(before, startMs - 6 * HOUR),
    h2: priceAt(before, startMs - 2 * HOUR),
    close: close?.price ?? null,
    closeAt: close ? new Date(close.at).toISOString() : null,
  };
}

/* ------------------------------ sammanslagning ---------------------------- */

/** Matchens filer som en. Finns ett bolag både i den inlästa (-1) och en hämtad grupp gäller den hämtade. */
export function mergeRaw(raws: RawMatch[]): RawMatch {
  if (!raws.length) throw new Error("ingen råfil att slå ihop");
  if (raws.some((r) => r.fixture.fixtureId !== raws[0].fixture.fixtureId)) throw new Error("råfilerna hör till olika matcher");
  // Senast hämtad sist, så att dess matchrad och priser gäller.
  const sorted = [...raws].sort((a, b) => Number(a.group >= 0) - Number(b.group >= 0) || a.fetchedAt.localeCompare(b.fetchedAt));
  const books: RawBooks = {};
  const fetched = new Set(sorted.filter((r) => r.group >= 0).flatMap((r) => Object.keys(r.books)));
  for (const raw of sorted) {
    for (const [book, markets] of Object.entries(raw.books)) {
      // Grupperna 0 och 1 kompletterar varandra.
      if (raw.group >= 0 || !fetched.has(book)) books[book] = { ...books[book], ...markets };
    }
  }
  return { ...sorted[sorted.length - 1], books };
}

/* --------------------------------- rader ---------------------------------- */

const ORDER: Side[] = ["over", "under", "home", "draw", "away", "yes", "no"];

interface Candidate {
  book: string;
  line: CatalogLine;
  playerId: string;
  sides: Map<Side, SidePrice>;
}

const closed = (c: Candidate) => [...c.sides.values()].filter((s) => s.close !== null).length;

// playertotals före anytimegoalscorer före players. Vid lika: den med flest priser.
const better = (a: Candidate, b: Candidate) =>
  a.line.priority - b.line.priority || closed(a) - closed(b) || a.sides.size - b.sides.size;

export function buildRows(
  raw: RawMatch,
  catalog: Map<number, OpMarket>,
  names: Map<string, string>,
  facit: Facit | null,
  cs2StartAt: string | null,
): LineRow[] {
  const { fixture } = raw;
  const startMs = effectiveStart(fixture, facit, cs2StartAt);
  const best = new Map<string, Candidate>();

  for (const [book, markets] of Object.entries(raw.books)) {
    for (const [marketId, outcomes] of Object.entries(markets)) {
      const market = catalog.get(Number(marketId));
      if (!market) continue;
      // En linje ur en marknad, så att två marknaders marginaler aldrig blandas.
      const lines = new Map<string, Candidate>();
      for (const [outcomeId, players] of Object.entries(outcomes)) {
        const outcome = market.outcomes.find((o) => String(o.outcomeId) === outcomeId);
        const line = outcome && catalogLine(market, outcome.outcomeName);
        if (!line) continue;
        for (const [id, ticks] of Object.entries(players)) {
          const price = sidePrice(line.side, ticks, startMs);
          if (!price) continue;
          const playerId = line.subject === "player" ? id : "";
          const key = [book, line.row, line.period, line.subject, playerId, line.line].join("|");
          const candidate = lines.get(key) ?? { book, line, playerId, sides: new Map() };
          candidate.sides.set(line.side, price);
          lines.set(key, candidate);
        }
      }
      for (const [key, candidate] of lines) {
        const old = best.get(key);
        if (!old || better(candidate, old) > 0) best.set(key, candidate);
      }
    }
  }

  const built = [...best.values()].flatMap((c) => {
    const player = c.line.subject === "player";
    const name = player ? (names.get(c.playerId) ?? null) : null;
    // Utan namn går linjen varken att rätta eller para med ett spel.
    if (player && !name) return [];
    const list = player ? playerList(facit, c.line.period) : [];
    const found = name ? findByName(name, list) : null;
    return [{ c, name, found, facitPlayer: found === null ? null : list[found] }];
  });

  // Två id hos ett bolag som pekar på samma spelare: då är minst ett av dem fel.
  const claim = (x: (typeof built)[number]) => [x.c.book, x.c.line.row, x.c.line.period, x.c.line.line, x.found].join("|");
  const claims = new Map<string, number>();
  for (const x of built) if (x.found !== null) claims.set(claim(x), (claims.get(claim(x)) ?? 0) + 1);

  return dropSameName(built)
    .map((x): LineRow => {
      const { line, book } = x.c;
      const sides = [...x.c.sides.values()].sort((a, b) => ORDER.indexOf(a.side) - ORDER.indexOf(b.side));
      const facitPlayer = x.found !== null && claims.get(claim(x))! > 1 ? null : x.facitPlayer;
      return {
        fixtureId: fixture.fixtureId,
        sport: fixture.sport,
        competition: fixture.competition,
        start: new Date(startMs).toISOString(),
        home: fixture.home,
        away: fixture.away,
        book,
        row: line.row,
        period: line.period,
        subject: line.subject,
        name: x.name,
        line: line.line,
        sides,
        results: sides.map((s) => result(line, s.side, facit, facitPlayer)),
      };
    })
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)) || (a.line ?? 0) - (b.line ?? 0));
}

const sortKey = (r: LineRow) => [r.book, r.row, r.period, r.subject ?? "", r.name ?? ""].join("|");

/** Samma namn två gånger på samma linje och sida: ett senare steg skulle välja pris på måfå. */
function dropSameName<T extends { c: Candidate; name: string | null }>(items: T[]): T[] {
  const key = (x: T, side: Side) => {
    const words = x.name!.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(" ");
    return [x.c.book, x.c.line.row, x.c.line.period, x.c.line.line, words, side].join("|");
  };
  const count = new Map<string, number>();
  for (const x of items) {
    if (!x.name) continue;
    for (const side of x.c.sides.keys()) count.set(key(x, side), (count.get(key(x, side)) ?? 0) + 1);
  }
  return items.filter((x) => !x.name || [...x.c.sides.keys()].every((side) => count.get(key(x, side)) === 1));
}

/* --------------------------------- facit ---------------------------------- */

const mapOf = (facit: Facit | null, period: Period) => facit?.maps.find((m) => `map${m.n}` === period) ?? null;

function playerList(facit: Facit | null, period: Period): PlayerFacit[] {
  return (period === "full" ? facit?.players : mapOf(facit, period)?.players) ?? [];
}

const PLAYER_STATS: Record<string, string[]> = {
  "football.sot.player": ["shotsOnTarget"],
  "football.shots.player": ["shots"],
  "football.fouls.player": ["fouls"],
  "football.cards.player": ["yellow", "red"],
  "football.goals.player": ["goals"],
  "football.assists.player": ["assists"],
  "nba.points.player": ["pts"],
  "nba.rebounds.player": ["reb"],
  "nba.assists.player": ["ast"],
  "nba.threes.player": ["threes"],
  "nba.pra.player": ["pts", "reb", "ast"],
  "nba.pr.player": ["pts", "reb"],
  "nba.pa.player": ["pts", "ast"],
  "nba.ra.player": ["reb", "ast"],
  "cs2.kills.player": ["kills"],
  "cs2.headshots.player": ["headshots"],
};

function playerValue(line: CatalogLine, p: PlayerFacit | null): number | null {
  // Bolagen häver spel på fotbollsspelare som inte startar.
  if (!p || !p.played || (line.row.startsWith("football.") && !p.started)) return null;
  const keys = PLAYER_STATS[line.row];
  if (!keys || !keys.every((k) => k in p.stats)) return null;
  const value = keys.reduce((n, k) => n + p.stats[k], 0);
  // Andra gula och rött räknas olika hos bolagen: bara "minst ett kort" går att avgöra.
  if (line.row === "football.cards.player") return line.line === 0.5 ? Math.min(value, 1) : null;
  return value;
}

/** Värdet en över/under-linje avgörs mot, eller null. */
function total(line: CatalogLine, facit: Facit, player: PlayerFacit | null): number | null {
  if (line.subject === "player") return playerValue(line, player);
  const of = (pair: { home: number; away: number } | null | undefined) => {
    if (!pair) return null;
    return line.subject === "home" || line.subject === "away" ? pair[line.subject] : pair.home + pair.away;
  };
  switch (line.row) {
    case "football.goals":
    case "football.goals.team":
    case "nba.total":
    case "cs2.maps":
      return of(facit.score);
    case "football.corners":
    case "football.corners.team":
      return of(facit.team.corners);
    case "cs2.rounds":
      return of(mapOf(facit, line.period));
    default:
      // Kort i match och lag: bolagen räknar rött kort olika.
      return null;
  }
}

const HANDICAPS = new Set(["football.ah", "nba.handicap", "cs2.maphandicap", "cs2.roundhandicap"]);

const won = (yes: boolean): Result => (yes ? "win" : "loss");

function result(line: CatalogLine, side: Side, facit: Facit | null, player: PlayerFacit | null): Result | null {
  if (!facit) return null;
  if (side === "over" || side === "under") {
    const value = total(line, facit, player);
    return value === null || line.line === null ? null : overUnderResult(value, line.line)[side];
  }
  const score = line.period === "full" ? facit.score : mapOf(facit, line.period);
  if (!score) return null;
  if (side === "yes" || side === "no") return won((score.home > 0 && score.away > 0) === (side === "yes"));
  const diff = score.home - score.away;
  if (HANDICAPS.has(line.row)) {
    // Hemmalaget med handikappet h vinner när målskillnaden är över −h.
    const both = overUnderResult(diff, 0 - (line.line ?? 0));
    return side === "home" ? both.over : both.under;
  }
  if (side === "draw") return won(diff === 0);
  // Utan kryss att spela på går insatsen tillbaka vid lika.
  if (diff === 0 && line.row !== "football.h2h") return "push";
  return won(side === "home" ? diff > 0 : diff < 0);
}

/* ------------------------------ trasiga priser ---------------------------- */

const SAME_SHARE = 0.7;
const lineKey = (r: LineRow) => `${r.fixtureId} ${r.book} ${r.row} ${r.period} ${r.line}`;
const SAME_MIN_PLAYERS = 3;
// Ett gemensamt pris härifrån och uppåt är bolagets tak, inte ett fel i hela utbudet.
const CAP_PRICE = 8;

// Handikappmarknad → vinnarmarknaden den måste stämma med, och minsta linje som går att pröva.
// Rundor -1,5 är nästan samma sak som att vinna kartan, så marginalen kan vända på dem.
const WINNER_OF: Record<string, { row: string; minLine: number }> = {
  "cs2.maphandicap": { row: "cs2.h2h", minLine: 0 },
  "cs2.roundhandicap": { row: "cs2.mapwinner", minLine: 2.5 },
};

/**
 * OddsPapi har i en del CS2-matcher handikappet med omvänt tecken. Att vinna med
 * -1,5 kan inte vara troligare än att vinna, och +1,5 inte mindre troligt.
 */
function reversedHandicaps(rows: LineRow[]): Set<string> {
  const winners = new Map<string, number[]>();
  const key = (...parts: string[]) => parts.join(" ");
  for (const r of rows) {
    if (!Object.values(WINNER_OF).some((w) => w.row === r.row)) continue;
    for (const s of r.sides) {
      if (s.close === null) continue;
      for (const book of [r.book, "*"]) {
        const k = key(r.fixtureId, book, r.row, r.period, s.side);
        winners.set(k, [...(winners.get(k) ?? []), s.close]);
      }
    }
  }
  const bad = new Set<string>();
  for (const r of rows) {
    const winner = WINNER_OF[r.row];
    if (!winner || r.line === null || Math.abs(r.line) < winner.minLine) continue;
    for (const s of r.sides) {
      const line = s.side === "home" ? r.line : -r.line;
      const prices =
        winners.get(key(r.fixtureId, r.book, winner.row, r.period, s.side)) ??
        winners.get(key(r.fixtureId, "*", winner.row, r.period, s.side));
      if (s.close === null || !prices) continue;
      const win = [...prices].sort((a, b) => a - b)[Math.floor(prices.length / 2)];
      if (line < 0 ? s.close <= win : s.close >= win) bad.add(key(r.fixtureId, r.book, r.row, r.period));
    }
  }
  return bad;
}

/**
 * Kastar priser som inte kan stämma: samma pris på nästan alla spelare på en linje
 * (under 8 bolagets alla spelarlinjer i matchen, annars bara den linjen) och handikapp
 * med omvänt tecken.
 */
export function dropBroken(rows: LineRow[]): { rows: LineRow[]; dropped: string[] } {
  const prices = new Map<string, { match: string; line: string; values: number[] }>();
  for (const r of rows) {
    if (r.subject !== "player") continue;
    for (const s of r.sides) {
      if (s.close === null) continue;
      const key = [r.fixtureId, r.book, r.row, r.period, r.line, s.side].join("|");
      const group = prices.get(key) ?? { match: `${r.fixtureId} ${r.book}`, line: lineKey(r), values: [] };
      group.values.push(s.close);
      prices.set(key, group);
    }
  }
  const broken = new Set<string>();
  const capped = new Set<string>();
  for (const { match, line, values } of prices.values()) {
    if (values.length < SAME_MIN_PLAYERS) continue;
    const counts = new Map<number, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    const [price, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (count / values.length < SAME_SHARE) continue;
    if (price < CAP_PRICE) broken.add(match);
    else capped.add(line);
  }
  const reversed = reversedHandicaps(rows);
  return {
    rows: rows.filter(
      (r) =>
        !(r.subject === "player" && (broken.has(`${r.fixtureId} ${r.book}`) || capped.has(lineKey(r)))) &&
        !reversed.has(`${r.fixtureId} ${r.book} ${r.row} ${r.period}`),
    ),
    // En linje i en match som ändå kastas behöver inte nämnas.
    dropped: [...broken, ...[...capped].filter((c) => !broken.has(c.split(" ").slice(0, 2).join(" "))), ...reversed].sort(),
  };
}

/* -------------------------------- avvikare -------------------------------- */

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

export const overround = (odds: number[]) => odds.reduce((s, o) => s + 1 / o, 0);

// Så här långt i logit från de andra bolagen slutar vanlig oenighet (se rapporten för uppgift 6).
// Ensidiga priser har marginalen kvar, och skillnader i den ser ut som avvikelser.
const OUTLIER_LOGIT = 0.7;
const ONE_SIDED_LOGIT = 1.0;
const MIN_OTHERS = 2;

/** Logit för över- eller hemmasidans sannolikhet, delad med S när båda sidor finns. */
function sideLogit(r: LineRow): number | null {
  let p: number;
  if (r.sides.length === 1) {
    const close = r.sides[0].close;
    if (close === null) return null;
    p = 1 / close;
  } else {
    const closes = allCloses(r);
    if (!closes) return null;
    p = 1 / closes[0] / overround(closes);
  }
  p = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(p / (1 - p));
}

const marketOf = (r: LineRow) => `${r.fixtureId} ${r.book} ${r.row} ${r.period}${r.subject && r.subject !== "player" ? ` ${r.subject}` : ""}`;

interface Price {
  row: LineRow;
  value: number;
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2;
};

/** Avståndet till medianen av de andra bolagen, eller null om de är färre än två. */
function fromOthers(mine: Price, prices: Price[]): number | null {
  const others = prices.filter((p) => p.row.book !== mine.row.book).map((p) => p.value);
  return others.length < MIN_OTHERS ? null : Math.abs(mine.value - median(others));
}

/** Samma linje hos olika bolag. Ensidiga jämförs bara med ensidiga. */
function sameLines(rows: LineRow[]): Price[][] {
  const lines = new Map<string, Price[]>();
  for (const r of rows) {
    const value = sideLogit(r);
    if (value === null) continue;
    const line = [r.fixtureId, r.row, r.period, r.subject, r.name, r.line, r.sides.length === 1 ? r.sides[0].side : "båda"].join("|");
    lines.set(line, [...(lines.get(line) ?? []), { row: r, value }]);
  }
  return [...lines.values()];
}

const limitOf = (r: LineRow) => (r.sides.length === 1 ? ONE_SIDED_LOGIT : OUTLIER_LOGIT);

/**
 * Hur långt varje bolags pris ligger från de andras på samma linje, minus vad
 * linjen tål: över noll är en avvikelse. Per bolag och marknad. Linjerna i
 * `stray` räknas inte bland de andra, så att ett bolags fel inte fäller resten.
 */
export function lineDeviations(rows: LineRow[], stray: Set<LineRow> = new Set()): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const prices of sameLines(rows)) {
    const sound = prices.filter((p) => !stray.has(p.row));
    for (const mine of prices) {
      const distance = fromOthers(mine, sound);
      if (distance === null) continue;
      const key = marketOf(mine.row);
      out.set(key, [...(out.get(key) ?? []), distance - limitOf(mine.row)]);
    }
  }
  return out;
}

/**
 * Linjer som ensamma avviker. Den värsta tas först och resten prövas om, så att
 * ett grovt fel bland tre bolag inte drar med sig de två som är överens.
 */
function strayLines(rows: LineRow[]): Set<LineRow> {
  const stray = new Set<LineRow>();
  for (let prices of sameLines(rows)) {
    for (;;) {
      let worst: { price: Price; excess: number } | null = null;
      for (const price of prices) {
        const distance = fromOthers(price, prices);
        const excess = distance === null ? 0 : distance - limitOf(price.row);
        if (excess > (worst?.excess ?? 0)) worst = { price, excess };
      }
      if (!worst) break;
      const { row } = worst.price;
      stray.add(row);
      prices = prices.filter((p) => p.row !== row);
    }
  }
  return stray;
}

/**
 * Bolagets egna över-linjer per bolag och marknad: för varje spelare eller lag
 * med minst två linjer, hur mycket troligare en högre linje är än en lägre.
 * Över 0,5 kan aldrig vara mindre troligt än över 1,5.
 */
export function ladderContradictions(rows: LineRow[]): Map<string, number[]> {
  const ladders = new Map<string, { key: string; lines: [line: number, value: number][] }>();
  for (const r of rows) {
    const value = r.sides[0]?.side === "over" && r.line !== null ? sideLogit(r) : null;
    if (value === null) continue;
    const id = `${marketOf(r)}|${r.name}`;
    const ladder = ladders.get(id) ?? { key: marketOf(r), lines: [] };
    ladder.lines.push([r.line!, value]);
    ladders.set(id, ladder);
  }
  const out = new Map<string, number[]>();
  for (const { key, lines } of ladders.values()) {
    if (lines.length < 2) continue;
    let lowest = Infinity;
    let worst = 0;
    for (const [, value] of lines.sort((a, b) => a[0] - b[0])) {
      worst = Math.max(worst, value - lowest);
      lowest = Math.min(lowest, value);
    }
    out.set(key, [...(out.get(key) ?? []), worst]);
  }
  return out;
}

/**
 * Tvåsidiga spelarlinjer mot andra bolags linjer som kräver minst dubbelt så
 * många (över 0,5 mot över 1,5): hur mycket troligare deras högre linje är än
 * bolagets lägre. Fångar fel märkta linjer som inget annat bolag har.
 */
export function shiftedLines(rows: LineRow[]): Map<string, number[]> {
  const players = new Map<string, { key: string; book: string; needs: number; value: number }[]>();
  for (const r of rows) {
    const value = r.subject === "player" && r.sides.length === 2 && r.line !== null ? sideLogit(r) : null;
    if (value === null) continue;
    const id = [r.fixtureId, r.row, r.period, r.name].join("|");
    players.set(id, [...(players.get(id) ?? []), { key: marketOf(r), book: r.book, needs: Math.floor(r.line!) + 1, value }]);
  }
  const out = new Map<string, number[]>();
  for (const lines of players.values()) {
    for (const mine of lines) {
      const higher = lines.filter((l) => l.book !== mine.book && l.needs >= 2 * mine.needs);
      if (new Set(higher.map((l) => l.book)).size < MIN_OTHERS) continue;
      const values = higher.map((l) => l.value).sort((a, b) => a - b);
      out.set(mine.key, [...(out.get(mine.key) ?? []), values[values.length >> 1] - mine.value]);
    }
  }
  return out;
}

/**
 * Källfel: fel linje eller ombytta lag. Tre prov, vart och ett för sig: andra
 * bolags pris på samma linje, bolagets egna stegar och andras högre linjer.
 * Faller minst hälften av de jämförbara i ett prov kastas bolagets hela marknad
 * (för lagmarknader laget) i matchen. En linje som ensam avviker från andra
 * bolags kastas alltid. Tar raderna för en match, efter dropBroken.
 */
export function dropOutliers(rows: LineRow[]): { rows: LineRow[]; dropped: string[]; droppedLines: string[] } {
  const failing = (checked: Map<string, number[]>, limit: number) =>
    [...checked].filter(([, list]) => {
      const off = list.filter((d) => d > limit).length;
      return off > 0 && off * 2 >= list.length;
    });
  const stray = strayLines(rows);
  const bad = new Set(
    [
      ...failing(lineDeviations(rows, stray), 0),
      ...failing(ladderContradictions(rows), OUTLIER_LOGIT),
      // Den lägre linjen ska vara klart troligare, inte bara lika trolig.
      ...failing(shiftedLines(rows), -OUTLIER_LOGIT),
    ].map(([key]) => key),
  );
  return {
    rows: rows.filter((r) => !bad.has(marketOf(r)) && !stray.has(r)),
    dropped: [...bad].sort(),
    // Linjer i en marknad som ändå kastas behöver inte nämnas.
    droppedLines: [...stray].map(marketOf).filter((key) => !bad.has(key)).sort(),
  };
}

/* ---------------------------------- CSV ----------------------------------- */

const MAX_SIDES = 3;
const BASE = ["fixtureId", "sport", "competition", "start", "home", "away", "book", "row", "period", "subject", "name", "line", "kind", "costPct"] as const;
const PER_SIDE = ["side", "open", "h24", "h6", "h2", "close", "closeAt", "fair", "result"] as const;
const HEADER = [...BASE, ...Array.from({ length: MAX_SIDES }, (_, i) => PER_SIDE.map((c) => `${c}${i + 1}`)).flat()];
const BOM = "\uFEFF";

// Excel räknar text som börjar så här som en formel.
const FORMULA = /^'*[=+\-@]/;

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value).replace(".", ",");
  if (FORMULA.test(value)) value = `'${value}`;
  return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Semikolon, decimalkomma och BOM, så att Excel öppnar filen rätt. */
export function toCsv(rows: PricedRow[]): string {
  const lines = rows.map((r) => {
    const sides = Array.from({ length: MAX_SIDES }, (_, i) => {
      const s = r.sides[i];
      return s ? [s.side, s.open, s.h24, s.h6, s.h2, s.close, s.closeAt, r.fair[i], r.results[i]] : PER_SIDE.map(() => null);
    }).flat();
    return [...BASE.map((c) => r[c]), ...sides].map(cell).join(";");
  });
  return BOM + [HEADER.join(";"), ...lines].join("\r\n") + "\r\n";
}

function parse(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let value = "";
  let quoted = false;
  const source = text.startsWith(BOM) ? text.slice(1) : text;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (source[i + 1] === '"') value += source[i++];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ";") {
      record.push(value);
      value = "";
    } else if (c === "\n") {
      record.push(value);
      records.push(record);
      record = [];
      value = "";
    } else if (c !== "\r") value += c;
  }
  if (value || record.length) records.push([...record, value]);
  return records;
}

export function fromCsv(text: string): PricedRow[] {
  const [header, ...records] = parse(text);
  if (!header) return [];
  const at = new Map(header.map((name, i) => [name, i]));
  return records.map((record) => {
    const raw = (name: string) => record[at.get(name) ?? -1] || null;
    // Apostrofen som toCsv satte framför formeltecken. Tal har ingen.
    const get = (name: string) => raw(name)?.replace(/^'(?='*[=+\-@])/, "") ?? null;
    const number = (name: string) => {
      const v = raw(name);
      return v === null ? null : Number(v.replace(",", "."));
    };
    const own = Array.from({ length: MAX_SIDES }, (_, i) => i + 1).filter((i) => get(`side${i}`) !== null);
    return {
      fixtureId: get("fixtureId")!,
      sport: get("sport") as DsSport,
      competition: get("competition")!,
      start: get("start")!,
      home: get("home")!,
      away: get("away")!,
      book: get("book")!,
      row: get("row")!,
      period: get("period") as Period,
      subject: get("subject"),
      name: get("name"),
      line: number("line"),
      kind: get("kind") as PricedRow["kind"],
      costPct: number("costPct"),
      sides: own.map((i) => ({
        side: get(`side${i}`) as Side,
        open: number(`open${i}`),
        h24: number(`h24${i}`),
        h6: number(`h6${i}`),
        h2: number(`h2${i}`),
        close: number(`close${i}`),
        closeAt: get(`closeAt${i}`),
      })),
      fair: own.map((i) => number(`fair${i}`)),
      results: own.map((i) => get(`result${i}`) as Result | null),
    };
  });
}
