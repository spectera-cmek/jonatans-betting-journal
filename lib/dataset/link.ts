// Vilken match i arkivet ett eget spel hör till. Fel match ger fel pris utan att
// det syns, så tveksamma fall får ett skäl i stället för en gissning.

import { outOfScope } from "../betScope";
import { teamsOf } from "../propsGrading";
import { MIN_MATCH_MARGIN, MIN_TEAM_SIMILARITY, teamSimilarity } from "../teamMatch";
import type { FixtureRow } from "./archive";
import type { DsSport } from "./config";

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
  const teams = teamsOf(bet);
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
