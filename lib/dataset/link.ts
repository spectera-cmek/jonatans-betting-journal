// Vilken match, linje och pris i arkivet ett eget spel hör till. Fel pris på ett
// riktigt spel syns inte, så tveksamma fall får ett skäl i stället för en gissning.

import { BOOSTED_BET, headerProblem } from "../betHeader";
import { betMarket, type BetMarket } from "../betMarket";
import { BET_SPORTS, outOfScope } from "../betScope";
import { betTeams, MIN_MATCH_MARGIN, MIN_TEAM_SIMILARITY, teamSimilarity } from "../teamMatch";
import type { FixtureRow, Tick } from "./archive";
import { FAIR_ORDER, type DsSport } from "./config";
import { findByName, nameKey, sameName } from "./facit";
import { priceRow } from "./price";
import { live, priceAt, type LineRow, type PricedRow, type SidePrice } from "./rows";

export interface OwnBet {
  id: string;
  sport: string | null;
  league: string | null;
  event: string;
  homeTeam: string | null;
  awayTeam: string | null;
  eventAt: Date | null;
  placedAt: Date;
  market: string;
  marketCategory: string | null;
  marketScope: string | null;
  selection: string;
  selectionSide: string | null;
  line: number | null;
  betType: string;
  eventKind: string;
  odds: number;
  closingOdds: number | null;
  closingSource?: string | null;
  boosted: boolean;
  legs: string | null;
  bookmaker: string | null;
}

export function legCount(legs: string | null): number {
  try {
    const parsed: unknown = JSON.parse(legs ?? "null");
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function isTrueSingle(b: Pick<OwnBet, "betType" | "legs">): boolean {
  return b.betType === "single" && legCount(b.legs) <= 1;
}

export type Linked = { ok: true; fixture: FixtureRow; swapped: boolean } | { ok: false; reason: string };

// Inställd och borttagen.
const DEAD_STATUS = new Set([3, 4]);

const HOUR = 3600_000;
const MAX_DRIFT_MS = 36 * HOUR;
const LIVE_MS = 4 * HOUR;
const AHEAD_MS = 7 * 24 * HOUR;

const no = (reason: string): Linked => ({ ok: false, reason });
const NOT_FOUND = "matchen finns inte i arkivet";
const SEVERAL_MEETINGS = "lagen möts flera gånger";

// Ord som betyder ett annat lag i samma klubb. Värdet är markören de räknas som.
const MARKERS = new Map([
  ["women", "women"],
  ["dam", "women"],
  ["damer", "women"],
  ["female", "women"],
  ["fe", "women"],
  ["ladies", "women"],
  ["academy", "academy"],
  ["nxt", "nxt"],
  ["junior", "junior"],
  ["youngsters", "youngsters"],
  ["youth", "youth"],
  ["reserves", "reserves"],
]);
// Räknas bara sist i namnet.
const LAST_WORD_MARKERS = new Map([
  ["ii", "ii"],
  ["b", "b"],
  ["w", "women"],
]);

// Ord i en ligas namn som betyder damer. Hela ord, så att "Liga FUTVE" inte blir "Liga F".
const WOMEN_LEAGUE =
  /\((w|d)\)|damall|kvinde|(?<![a-z0-9])(women|womens|vrouwen|dam|damer|damettan|ladies|frauen|femenina|femenino|femenil|feminino|feminin|feminine|feminines|femminile|liga[ -]f|wsl|nwsl|wnba)(?![a-z0-9])/;

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const isWomenLeague = (league: string) => WOMEN_LEAGUE.test(fold(league));

interface Side {
  name: string;
  markers: string;
}

/** Delar namnet i lag och markörer. teamSimilarity ska bara se laget: "Dam" och "Women" är samma sak. */
function side(raw: string, sport: DsSport, womenLeague = false): Side {
  // Bet365 skriver "LA Lakers", arkivet "Los Angeles Lakers" men "LA Clippers": förkortningen bort på båda.
  const name = sport === "nba" ? raw.replace(/^[A-Z]{2,3}\s+(?=\S)/, "") : raw;
  const words = fold(name)
    .replace(/\((w|d|f|wom)\)/g, " women ")
    .replace(/\bu[- ]?(\d\d)\b/g, "u$1")
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

  const markers = new Set<string>();
  const kept: string[] = [];
  let last = true;
  for (let i = words.length - 1; i >= 0; i--) {
    const word = words[i];
    const marker = /^u\d\d$/.test(word) ? word : (MARKERS.get(word) ?? (last ? LAST_WORD_MARKERS.get(word) : undefined));
    if (marker) markers.add(marker);
    else {
      kept.unshift(word);
      last = false;
    }
  }
  if (womenLeague) markers.add("women");
  return { name: kept.join(" ") || name, markers: [...markers].sort().join(" ") };
}

/** Medel av lagens likhet, eller null om något av dem inte är samma lag. */
function pairScore(home: Side, away: Side, fixtureHome: Side, fixtureAway: Side): number | null {
  if (home.markers !== fixtureHome.markers || away.markers !== fixtureAway.markers) return null;
  const h = teamSimilarity(home.name, fixtureHome.name);
  const a = teamSimilarity(away.name, fixtureAway.name);
  return h >= MIN_TEAM_SIMILARITY && a >= MIN_TEAM_SIMILARITY ? (h + a) / 2 : null;
}

/**
 * Träffarna för det lagpar som passar klart bäst, i ursprunglig ordning.
 * Tom lista = ingen träff, null = flera lagpar passar nästan lika bra.
 */
function bestPairing<T extends { home: Side; away: Side; pair: string }>(
  home: Side,
  away: Side,
  options: T[],
): (T & { swapped: boolean })[] | null {
  const hits = options.flatMap((o) => {
    const straight = pairScore(home, away, o.home, o.away);
    const reversed = pairScore(away, home, o.home, o.away);
    // Lika räknas som rak: ordningen i spelen går inte att lita på.
    const swapped = reversed !== null && (straight === null || reversed > straight);
    const score = swapped ? reversed : straight;
    return score === null ? [] : [{ ...o, swapped, score }];
  });
  if (!hits.length) return [];
  // Kortnamn kan träffa flera lagpar. Bara ett klart bäst lagpar får gå vidare.
  const best = hits.reduce((a, b) => (b.score > a.score ? b : a));
  if (hits.some((c) => c.pair !== best.pair && best.score - c.score < MIN_MATCH_MARGIN)) return null;
  return hits.filter((c) => c.pair === best.pair);
}

export function linkFixture(bet: OwnBet, fixtures: FixtureRow[]): Linked {
  const outside = outOfScope(bet);
  if (outside) return no(outside);
  const sport = BET_SPORTS[bet.sport ?? ""];
  if (!sport) return no("sporten finns inte i arkivet");
  const teams = betTeams(bet);
  if (!teams) return no("lagen går inte att läsa");
  const women = isWomenLeague(bet.league ?? "");
  const home = side(teams.home, sport, women);
  const away = side(teams.away, sport, women);

  // Tiden avgör före namnen: ett liknande lagpar en annan månad får inte stoppa en säker träff.
  const placed = bet.placedAt.getTime();
  const eventAt = bet.eventAt?.getTime();
  const matchTime = eventAt !== undefined && eventAt !== placed ? eventAt : null;
  const inWindow = (start: number) =>
    matchTime !== null
      ? Math.abs(start - matchTime) <= MAX_DRIFT_MS
      : start >= placed - LIVE_MS && start <= placed + AHEAD_MS;

  const options = [];
  for (const fixture of fixtures) {
    if (fixture.sport !== sport || DEAD_STATUS.has(fixture.statusId)) continue;
    const start = Date.parse(fixture.start);
    if (!Number.isFinite(start) || !inWindow(start)) continue;
    const pair = [fixture.homeId, fixture.awayId].sort((a, b) => a - b).join("-");
    options.push({ fixture, start, pair, home: side(fixture.home, sport), away: side(fixture.away, sport) });
  }
  const meetings = bestPairing(home, away, options);
  if (!meetings) return no("flera möjliga matcher");
  if (!meetings.length) return no(NOT_FOUND);

  let hit: (typeof meetings)[number];
  if (matchTime !== null) {
    const distance = (c: { start: number }) => Math.abs(c.start - matchTime);
    const near = meetings.sort((a, b) => distance(a) - distance(b));
    if (near.length > 1 && distance(near[0]) === distance(near[1])) return no(SEVERAL_MEETINGS);
    hit = near[0];
  } else {
    // Utan matchtid kan spelet vara lagt under en pågående match, inte inför nästa möte.
    if (meetings.some((c) => c.start <= placed)) return no("kan vara lagt live");
    if (meetings.length > 1) return no(SEVERAL_MEETINGS);
    hit = meetings[0];
  }

  if (placed > hit.start) return no("lagt efter start");
  return { ok: true, fixture: hit.fixture, swapped: hit.swapped };
}

/** Samma match i en annan källa (CS2-databasen, ESPN). null hellre än en gissning. */
export function pairEvent(
  f: FixtureRow,
  events: { id: string; start: string; home: string; away: string }[],
  maxHours: number,
): { id: string; swapped: boolean } | null {
  const start = Date.parse(f.start);
  const home = side(f.home, f.sport);
  const away = side(f.away, f.sport);

  const options = [];
  for (const event of events) {
    const distance = Math.abs(Date.parse(event.start) - start);
    if (!(distance <= maxHours * HOUR)) continue;
    const eventHome = side(event.home, f.sport);
    const eventAway = side(event.away, f.sport);
    const pair = [eventHome, eventAway].map((t) => `${t.name}|${t.markers}`).sort().join("/");
    options.push({ id: event.id, distance, pair, home: eventHome, away: eventAway });
  }
  const meetings = bestPairing(home, away, options)?.sort((a, b) => a.distance - b.distance);
  if (!meetings?.length) return null;
  if (meetings.length > 1 && meetings[0].distance === meetings[1].distance) return null;
  return { id: meetings[0].id, swapped: meetings[0].swapped };
}

/* ----------------------------------- pris --------------------------------- */

export interface BetPrice {
  closingOdds: number;
  closingCapturedAt: string;
  closingSource: string;
  /** Bolagets stängning med marginalen kvar. */
  raw: number;
  book: string;
}

/** Linjen som priset togs från, i arkivets hemma och borta. */
export interface Hit {
  fixtureId: string;
  row: string;
  period: BetMarket["period"];
  side: BetMarket["side"];
  subject: BetMarket["subject"];
  line: number | null;
  /** Spelarens namn hos bolaget. */
  name: string | null;
}

/** best: bästa priset hos något bolag när spelet lades. */
export type Priced =
  | { ok: true; price: BetPrice; hit: Hit; best?: number }
  | { ok: false; reason: string; check?: boolean; hit?: Hit; raw?: number; book?: string; best?: number };

/** Det priset räknas ur för en match: alla bolags linjer och alla spelare i facit. */
export interface MatchData {
  rows: PricedRow[];
  /** Linjer som kastats som trasiga. De ger inget pris, men spelets pris kan ha legat där. */
  broken?: LineRow[];
  players: { id: string; name: string }[];
}

// Så långt får spelets odds ligga från bolagets stängning innan något är fel.
const MAX_ODDS_FACTOR = 1.7;
// Ett uppmätt pris utanför det här är inte att lita på: marginalen dras fel för långskott.
const MIN_FAIR_P = 0.1;
const MAX_FAIR_P = 0.9;
const PLACEHOLDER_ODDS = 1.01;
// Appens egna Unibet-linjer räknas som Unibet.
const BOOK_ALIAS: Record<string, string> = { unibet: "unibet.se" };
const HANDICAP_ROWS = new Set(["football.ah", "nba.handicap", "cs2.maphandicap", "cs2.roundhandicap"]);

const OTHER_SIDE = { home: "away", away: "home" } as const;
const mirrored = <T extends string | null>(value: T, swapped: boolean): T =>
  swapped && (value === "home" || value === "away") ? (OTHER_SIDE[value as "home" | "away"] as T) : value;

function refused(b: OwnBet): string | null {
  if (!isTrueSingle(b)) return "inte en singel";
  if (b.boosted) return BOOSTED_BET;
  if (b.closingOdds !== null) return "har redan stängningsodds";
  if (b.closingSource === "manual") return "priset är borttaget för hand";
  if (b.eventKind !== "match") return "långtidsspel";
  if (b.odds === PLACEHOLDER_ODDS) return "oddset är en platshållare (1,01)";
  return null;
}

/**
 * Raderna för den spelare namnet i spelet pekar på. Träffarna räknas över alla i
 * matchen, inte bara dem med odds på linjen: annars väljs fel bror.
 */
function playerRows<T extends LineRow>(read: string, rows: T[], data: MatchData): T[] | string {
  if (!data.players.length) return "spelarlistan saknas för matchen";
  const squad = [...new Map(data.players.map((p) => [p.id, p])).values()];
  // Samma person heter olika i facit och hos bolagen: oddsnamnet översätts till facits id.
  const identity = (name: string) => {
    const i = findByName(name, squad);
    return i === null ? nameKey(name) : `id:${squad[i].id}`;
  };
  const hits = new Set(squad.filter((p) => sameName(read, p.name)).map((p) => `id:${p.id}`));
  for (const r of data.rows) if (r.name && sameName(read, r.name)) hits.add(identity(r.name));
  if (!hits.size) return "spelaren hittas inte i matchen";
  if (hits.size > 1) return "flera spelare passar namnet";
  const [hit] = hits;
  const own = rows.filter((r) => r.name && sameName(read, r.name) && identity(r.name) === hit);
  return own.length ? own : "spelaren har inga odds på marknaden";
}

/** Raderna på spelets linje i arkivets lagordning, eller skälet till att de saknas. */
function lineRows<T extends LineRow>(all: T[], m: BetMarket, data: MatchData): T[] | string {
  let rows = all.filter((r) => r.row === m.row && r.period === m.period && r.subject === m.subject);
  if (!rows.length) return "marknaden saknas hos bolagen";
  if (m.subject === "player") {
    const own = playerRows(m.name!, rows, data);
    if (typeof own === "string") return own;
    rows = own;
  }
  rows = rows.filter((r) => (m.line === null ? r.line === null : r.line !== null && Math.abs(r.line - m.line) < 1e-9));
  if (!rows.length) return "linjen saknas hos bolagen";
  return rows.some((r) => r.sides.some((s) => s.side === m.side)) ? rows : "sidan saknas hos bolagen";
}

/** Uppmätt före uppskattat, sedan FAIR_ORDER. */
function rank(r: PricedRow): number {
  const book = FAIR_ORDER.indexOf(BOOK_ALIAS[r.book] ?? r.book);
  return (r.kind === "measured" ? 0 : FAIR_ORDER.length) + book;
}

/**
 * En hel linje i fotboll kan vara trevägs ("Över 10" = minst 11) eller asiatisk
 * (10 ger insatsen tillbaka). Utan ordet asiatisk går de inte att skilja åt.
 */
const WHOLE_LINE_ROWS = /^football\.(ah|goals|corners|cards)(\.team)?$/;
const asiatic = (b: OwnBet) => /asian|asiatisk/i.test(`${b.selection} ${b.legs ?? ""}`);

/*
 * Kvitton förväxlar skott och skott på mål utan att texten säger det. Passar oddset
 * den andra marknadens öppning eller stängning klart bättre lämnas spelet till handkontroll.
 */
const SHOT_TWIN: Record<string, string> = { "football.shots.player": "football.sot.player", "football.sot.player": "football.shots.player" };
const TWIN_MIN_GAP = Math.log(1.3);

function fitsTwin(odds: number, own: SidePrice, twins: SidePrice[]): boolean {
  const gap = (p: SidePrice) => Math.min(...[p.open, p.close].flatMap((o) => (o === null ? [] : [Math.abs(Math.log(odds / o))])));
  const mine = gap(own);
  return mine > TWIN_MIN_GAP && twins.some((t) => gap(t) < mine);
}

// Så långt över det bästa priset kan inget bolag ha legat: då är det en boost eller en annan marknad.
const MAX_OVER_BEST = 1.1;
// Börsens priser är riktiga fast de ligger över bolagens.
const EXCHANGES = /smarkets/i;
const THROWN = "bolagets linjer är kastade";

/** Högsta aktiva priset när spelet lades, i bolagens alla marknader med linjen, annars det högsta från öppning till start. */
function bestAtPlacing(rows: LineRow[], side: BetMarket["side"], placed: number): number | undefined {
  const series = rows.flatMap((r) => [...r.sides, ...(r.parallel ?? [])].flatMap((s) => (s.side === side && s.ticks ? [s.ticks] : [])));
  const then = series.flatMap((ticks) => priceAt(ticks, placed) ?? []);
  const all = then.length ? then : series.flatMap((ticks) => ticks.flatMap(([, price, active]) => (live(price, active) ? price : [])));
  return all.length ? Math.max(...all) : undefined;
}

/*
 * En hel asiatisk linje loggas ofta som grannlinjen. Oddset måste passa den bättre än
 * linjerna 0,25 och 0,5 bort, mätt hos bolag som hade linjen när spelet lades.
 */
function wholeLineProblem(odds: number, placed: number, own: { book: string; price: SidePrice }[], near: { book: string; price: SidePrice }[]): string | null {
  const gap = (p: number) => Math.abs(Math.log(odds / p));
  const quoted = own.flatMap((x) => {
    const price = priceAt(x.price.ticks ?? [], placed);
    return price === null ? [] : [{ book: x.book, gap: gap(price) }];
  });
  if (!quoted.length) return "hela linjen går inte att kontrollera";
  const books = new Set(quoted.map((x) => x.book));
  const best = Math.min(...quoted.map((x) => x.gap));
  const closer = near.some((x) => {
    const price = books.has(x.book) ? priceAt(x.price.ticks ?? [], placed) : null;
    return price !== null && gap(price) <= best;
  });
  return closer ? "oddset passar en annan linje bättre" : null;
}

export function priceBet(bet: OwnBet, fixtures: FixtureRow[], matchOf: (fixtureId: string) => MatchData | string): Priced {
  const none = (reason: string): Priced => ({ ok: false, reason });
  const early = refused(bet);
  if (early) return none(early);
  const read = betMarket(bet);
  if (!read.ok) return none(read.reason);
  const header = headerProblem(bet.legs, read.m.row, read.m.period);
  if (header) return none(header);
  if (WHOLE_LINE_ROWS.test(read.m.row) && Number.isInteger(read.m.line) && !asiatic(bet)) return none("heltalslinje, kan vara trevägs");
  const link = linkFixture(bet, fixtures);
  if (!link.ok) return none(link.reason);
  const data = matchOf(link.fixture.fixtureId);
  if (typeof data === "string") return none(data);
  if (!data.rows.length) return none("inga priser i matchen");
  // Radernas start kan ligga före arkivets: ett spel däremellan är lagt live.
  if (bet.placedAt.getTime() > Date.parse(data.rows[0].start)) return none("lagt efter start");

  // Spelet räknar lagen i sin ordning, arkivet i sin. Handikappet är hemmalagets.
  const m = read.m;
  const side = mirrored(m.side, link.swapped);
  const subject = mirrored(m.subject, link.swapped);
  const line = link.swapped && m.line !== null && HANDICAP_ROWS.has(m.row) ? 0 - m.line : m.line;

  const wanted: BetMarket = { ...m, side, subject, line };
  const rows = lineRows(data.rows, wanted, data);
  const thrown = typeof lineRows(data.broken ?? [], wanted, data) !== "string";
  if (typeof rows === "string") return none(thrown ? THROWN : rows);
  const sides = rows.flatMap((r) => {
    const i = r.sides.findIndex((s) => s.side === side);
    return i < 0 ? [] : [{ r, price: r.sides[i] as SidePrice, fair: r.fair[i] }];
  });
  const closed = sides.filter((s) => s.price.close !== null && s.price.closeAt !== null);
  if (!closed.length) return none("ingen stängning på linjen");
  const fair = closed.filter((s) => s.r.kind !== null && s.fair !== null && FAIR_ORDER.includes(BOOK_ALIAS[s.r.book] ?? s.r.book));
  if (!fair.length) return none("priset går inte att räkna rättvist");
  // Tvåsidiga linjer: uppmätta, och CS2-linjerna som räknas lika men märks uppskattade.
  const usable = fair.filter((s) => s.r.sides.length < 2 || (1 / s.fair! >= MIN_FAIR_P && 1 / s.fair! <= MAX_FAIR_P));
  if (!usable.length) return none("sannolikheten ligger utanför 10–90 %");

  const best = usable.reduce((a, b) => (rank(b.r) < rank(a.r) ? b : a));
  const hit: Hit = { fixtureId: link.fixture.fixtureId, row: m.row, period: m.period, side, subject, line, name: best.r.name };
  const raw = best.price.close!;
  const placed = bet.placedAt.getTime();
  const top = bestAtPlacing(rows, side, placed);
  const check = (reason: string): Priced => ({ ok: false, reason, check: true, hit, raw, book: best.r.book, best: top });
  if (bet.odds / raw > MAX_ODDS_FACTOR || raw / bet.odds > MAX_ODDS_FACTOR) return check("oddset skiljer över 1,7 gånger från bolagets");
  const twin = SHOT_TWIN[m.row];
  if (twin) {
    const twins = data.rows
      .filter((r) => r.row === twin && r.period === m.period && r.name && sameName(m.name!, r.name) && r.line !== null && Math.abs(r.line - line!) < 1e-9)
      .flatMap((r) => r.sides.filter((x) => x.side === side));
    if (fitsTwin(bet.odds, best.price, twins)) return check("oddset passar den andra skottmarknaden bättre");
  }
  if (WHOLE_LINE_ROWS.test(m.row) && line !== null && Number.isInteger(line)) {
    const near = data.rows
      .filter((r) => r.row === m.row && r.period === m.period && r.subject === subject && r.line !== null && [0.25, 0.5].includes(Math.abs(r.line - line)))
      .flatMap((r) => r.sides.filter((x) => x.side === side).map((price) => ({ book: r.book, price })));
    const problem = wholeLineProblem(bet.odds, placed, sides.map((s) => ({ book: s.r.book, price: s.price })), near);
    if (problem) return check(problem);
  }
  if (top !== undefined && !EXCHANGES.test(bet.bookmaker ?? "") && bet.odds > top * MAX_OVER_BEST) {
    // Låg linjen ute hos ett bolag vars linjer kastats är dess pris okänt, inte lägre.
    return check(thrown ? THROWN : "oddset är högre än alla bolags pris");
  }
  const prefix = best.r.kind === "measured" ? "fair" : "est";
  return {
    ok: true,
    hit,
    best: top,
    price: { closingOdds: best.fair!, closingCapturedAt: best.price.closeAt!, closingSource: `${prefix}:${best.r.book}`, raw, book: best.r.book },
  };
}

/* -------------------------------- CS2-kills ------------------------------- */

export interface Cs2LineInput {
  matchId: number;
  market: "kills" | "headshots";
  scope: "map1" | "map2" | "map3";
  player: string;
  line: number;
  overOdds: number;
  underOdds: number;
  createdAt: Date;
}

// Sista priset ligger i median runt 5 h före start, så regeln om stängning går inte att använda.
const KILLS_MAX_AGE_MS = 12 * HOUR;

// Raderna ur en hämtning får tider med några millisekunders mellanrum. Mellan två hämtningar går minst en halvtimme.
const SAME_SAVE_MS = 5 * 60_000;

/**
 * En spelares stege efter sista hämtningen, och när den gjordes. Bara ändrade odds sparas,
 * så en linje som inte sparas om gäller ännu. En linje som inte fanns förut betyder att
 * stegen flyttats: då gäller bara det som sparades då.
 */
function lastLadder(saved: Cs2LineInput[]): { at: Date; lines: Cs2LineInput[] } {
  const saves: Cs2LineInput[][] = [];
  for (const l of [...saved].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const save = saves[saves.length - 1];
    if (save && l.createdAt.getTime() - save[0].createdAt.getTime() <= SAME_SAVE_MS) save.push(l);
    else saves.push([l]);
  }
  let ladder = new Map<number, Cs2LineInput>();
  for (const save of saves) {
    if (save.some((l) => !ladder.has(l.line))) ladder = new Map();
    for (const l of save) ladder.set(l.line, l);
  }
  const last = saves[saves.length - 1];
  return { at: last[last.length - 1].createdAt, lines: [...ladder.values()] };
}

/**
 * Appens egna Unibet-linjer för matchen som ett bolag. f.start ska vara den tid
 * priserna räknas mot, lines bara matchens. Priset gällde efter att spelet lades,
 * och märks uppskattat eftersom det inte är en stängning.
 */
export function cs2KillRows(f: FixtureRow, lines: Cs2LineInput[], placedAt: Date): PricedRow[] {
  const start = Date.parse(f.start);
  const before = lines.filter((l) => l.createdAt.getTime() < start);
  const player = (l: Cs2LineInput) => [l.market, l.scope, l.player].join("|");
  const saved = new Map<string, Cs2LineInput[]>();
  for (const l of before) saved.set(player(l), [...(saved.get(player(l)) ?? []), l]);
  const history = (l: Cs2LineInput, odds: (x: Cs2LineInput) => number): Tick[] =>
    before
      .filter((x) => player(x) === player(l) && x.line === l.line)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((x) => [x.createdAt.getTime(), odds(x), 1]);
  return [...saved.values()]
    .map(lastLadder)
    .filter((ladder) => ladder.at > placedAt && start - ladder.at.getTime() <= KILLS_MAX_AGE_MS)
    .flatMap((ladder) => ladder.lines.map((l) => ({ l, at: ladder.at.toISOString() })))
    .filter(({ l }) => l.overOdds > 1 && l.underOdds > 1)
    .map(({ l, at }) => {
      const side = (s: "over" | "under", close: number): SidePrice => {
        const ticks = history(l, (x) => (s === "over" ? x.overOdds : x.underOdds));
        return { side: s, open: null, h24: null, h6: null, h2: null, close, closeAt: at, ticks };
      };
      const priced = priceRow(
        {
          fixtureId: f.fixtureId,
          sport: f.sport,
          competition: f.competition,
          start: new Date(start).toISOString(),
          home: f.home,
          away: f.away,
          book: "unibet",
          row: `cs2.${l.market}.player`,
          period: l.scope,
          subject: "player",
          name: l.player,
          line: l.line,
          sides: [side("over", l.overOdds), side("under", l.underOdds)],
          results: [null, null],
        },
        null,
      );
      return { ...priced, kind: priced.kind === null ? null : ("estimated" as const) };
    });
}
