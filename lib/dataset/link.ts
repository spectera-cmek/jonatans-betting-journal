// Vilken match, linje och pris i arkivet ett eget spel hör till. Fel pris på ett
// riktigt spel syns inte, så tveksamma fall får ett skäl i stället för en gissning.

import { betMarket, type BetMarket } from "../betMarket";
import { outOfScope } from "../betScope";
import { betTeams, MIN_MATCH_MARGIN, MIN_TEAM_SIMILARITY, teamSimilarity } from "../teamMatch";
import type { FixtureRow } from "./archive";
import { FAIR_ORDER, type DsSport } from "./config";
import { findByName, nameKey, sameName } from "./facit";
import { priceRow } from "./price";
import type { PricedRow, SidePrice } from "./rows";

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

const SPORTS: Record<string, DsSport> = { Football: "football", Basketball: "nba", Esports: "cs2" };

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
  const sport = SPORTS[bet.sport ?? ""];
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

export type Priced = { ok: true; price: BetPrice; hit: Hit } | { ok: false; reason: string; check?: boolean; hit?: Hit; raw?: number; book?: string };

/** Det priset räknas ur för en match: alla bolags linjer och alla spelare i facit. */
export interface MatchData {
  rows: PricedRow[];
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
  if (b.boosted) return "boostat spel";
  if (b.closingOdds !== null) return "har redan stängningsodds";
  if (b.eventKind !== "match") return "långtidsspel";
  if (b.odds === PLACEHOLDER_ODDS) return "oddset är en platshållare (1,01)";
  return null;
}

/**
 * Raderna för den spelare namnet i spelet pekar på. Träffarna räknas över alla i
 * matchen, inte bara dem med odds på linjen: annars väljs fel bror.
 */
function playerRows(read: string, rows: PricedRow[], data: MatchData): PricedRow[] | string {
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

/** Uppmätt före uppskattat, sedan FAIR_ORDER. */
function rank(r: PricedRow): number {
  const book = FAIR_ORDER.indexOf(BOOK_ALIAS[r.book] ?? r.book);
  return (r.kind === "measured" ? 0 : FAIR_ORDER.length) + book;
}

/*
 * Kupongens marknadsrubrik säger vilket spel det är även när texten inte gör det:
 * "Nickade skott på mål", "1:a halvlek", hörnor med tre vägar. En rubrik som inte
 * står här ger inget pris.
 */
const TEAM = "(?:hemmalag|bortalag)";
const HEADERS: Record<string, RegExp> = {
  "football.h2h": /fulltidsresultat|matchodds(?: 1-x-2)?|matchvinnare|resultat efter fulltid|vinnare av match|att vinna match/,
  "football.ah": /asian handicap|asiatiska handikapp|handikapp|match - handikapp/,
  "football.btts": /(?:gör )?båda lagen (?:gör )?mål\??/,
  "football.cards": /(?:asian - )?(?:totalt )?(?:antal )?kort(?: - asian)?/,
  "football.cards.team": new RegExp(`antal kort - lag|${TEAM} - totalt antal kort`),
  "football.corners": /(?:asian - )?(?:totalt )?(?:antal )?hörnor(?: - asian)?/,
  "football.corners.team": new RegExp(`(?:antal )?hörnor - lag|antal hörnor för lag|${TEAM} - (?:totalt )?antal hörnor`),
  "football.goals": /(?:antal mål totalt|totalt antal mål|antal mål|mål i matchen)(?: - asian)?/,
  "football.goals.team": new RegExp(`antal mål för lag|antal mål - lag|${TEAM} - (?:totalt )?antal mål`),
  "football.goals.player": /målskytt(?: \(spelare\))?|spelare - mål/,
  "football.assists.player": /(?:spelare - )?(?:målgivande passning(?:ar)?|assists?)/,
  "football.shots.player": /(?:spelare - (?:antal )?skott|skott från spelar(?:e|en)|spelarens antal skott)/,
  "football.sot.player": /spelare - skott på mål|skott på mål (?:från|för) spelar(?:e|en)|spelarens antal skott på mål/,
  "nba.h2h": /att vinna match|matchodds|matchvinnare(?: \(2-vägs\))?/,
  "nba.handicap": /handikapp(?: \(2-vägs\))?/,
  "nba.total": /totalt(?: antal poäng)?/,
  "nba.points.player": /poäng(?: - ö\/u)?/,
  "nba.rebounds.player": /returer(?: - ö\/u)?/,
  "nba.assists.player": /assists(?: - ö\/u)?/,
  "nba.threes.player": /trepoängare(?: - ö\/u)?/,
  "nba.pra.player": /poäng, assists? och returer(?: - ö\/u)?/,
  "nba.pr.player": /poäng och returer(?: - ö\/u)?/,
  "nba.pa.player": /poäng och assists?(?: - ö\/u)?/,
  "nba.ra.player": /(?:assists och returer|returer och assists)(?: - ö\/u)?/,
  "cs2.h2h": /(?:match ?- ?)?(?:match)?vinnare(?: \(2-vägs\))?/,
  "cs2.mapwinner": /karta [123] - vinnare(?: \(2-vägs\))?/,
  "cs2.maphandicap": /match - handikapp|karthandikapp/,
  "cs2.totalmaps": /(?:match - )?(?:totalt )?antal kartor/,
  "cs2.kills.player": /(?:karta [123] - )?(?:spelare - )?(?:antal )?kills(?: - ö\/u)?/,
  "cs2.headshots.player": /(?:karta [123] - )?(?:spelare - )?(?:antal )?headshots(?: - ö\/u)?/,
};

function headerProblem(legs: string | null, row: string, period: string): string | null {
  let market: unknown;
  try {
    market = (JSON.parse(legs ?? "null") as { market?: unknown }[] | null)?.[0]?.market;
  } catch {
    return null;
  }
  if (typeof market !== "string" || !market.trim()) return null;
  const header = market
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/\(opta\)/g, "")
    .replace(/(\d) ?- ?vägs/g, "$1-vägs")
    .replace(/\s+/g, " ")
    .trim();
  if (/förstärkt|boost/.test(header)) return "boostat spel";
  if (/ersättare/.test(header)) return "spelare eller ersättare";
  const map = header.match(/karta (\d)/);
  const wrongMap = map !== null && period !== `map${map[1]}`;
  return !wrongMap && HEADERS[row] !== undefined && new RegExp(`^(?:${HEADERS[row].source})$`).test(header) ? null : "kupongens marknadsrubrik säger något annat";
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

  let rows = data.rows.filter((r) => r.row === m.row && r.period === m.period && r.subject === subject);
  if (!rows.length) return none("marknaden saknas hos bolagen");
  if (subject === "player") {
    const own = playerRows(m.name!, rows, data);
    if (typeof own === "string") return none(own);
    rows = own;
  }
  rows = rows.filter((r) => (line === null ? r.line === null : r.line !== null && Math.abs(r.line - line) < 1e-9));
  if (!rows.length) return none("linjen saknas hos bolagen");

  const sides = rows.flatMap((r) => {
    const i = r.sides.findIndex((s) => s.side === side);
    return i < 0 ? [] : [{ r, price: r.sides[i] as SidePrice, fair: r.fair[i] }];
  });
  if (!sides.length) return none("sidan saknas hos bolagen");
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
  if (bet.odds / raw > MAX_ODDS_FACTOR || raw / bet.odds > MAX_ODDS_FACTOR) {
    return { ok: false, reason: "oddset skiljer över 1,7 gånger från bolagets", check: true, hit, raw, book: best.r.book };
  }
  const twin = SHOT_TWIN[m.row];
  if (twin) {
    const twins = data.rows
      .filter((r) => r.row === twin && r.period === m.period && r.name && sameName(m.name!, r.name) && r.line !== null && Math.abs(r.line - line!) < 1e-9)
      .flatMap((r) => r.sides.filter((x) => x.side === side));
    if (fitsTwin(bet.odds, best.price, twins)) {
      return { ok: false, reason: "oddset passar den andra skottmarknaden bättre", check: true, hit, raw, book: best.r.book };
    }
  }
  const prefix = best.r.kind === "measured" ? "fair" : "est";
  return {
    ok: true,
    hit,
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

/**
 * Appens egna Unibet-linjer för matchen som ett bolag. f.start ska vara den tid
 * priserna räknas mot, lines bara matchens. Priset är taget efter att spelet lades,
 * och märks uppskattat eftersom det inte är en stängning.
 */
export function cs2KillRows(f: FixtureRow, lines: Cs2LineInput[], placedAt: Date): PricedRow[] {
  const start = Date.parse(f.start);
  const latest = new Map<string, Cs2LineInput>();
  for (const l of lines) {
    if (!(l.createdAt.getTime() < start)) continue;
    const key = [l.market, l.scope, l.player, l.line].join("|");
    const old = latest.get(key);
    if (!old || l.createdAt > old.createdAt) latest.set(key, l);
  }
  return [...latest.values()]
    .filter((l) => l.createdAt > placedAt && start - l.createdAt.getTime() <= KILLS_MAX_AGE_MS && l.overOdds > 1 && l.underOdds > 1)
    .map((l) => {
      const at = l.createdAt.toISOString();
      const side = (s: "over" | "under", close: number): SidePrice => ({ side: s, open: null, h24: null, h6: null, h2: null, close, closeAt: at });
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
