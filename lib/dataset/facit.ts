// Facit: resultatet för en match i arkivet, och vad det gör med en linje.
// Allt i Facit står i arkivets hemma/borta, även när källan har lagen omvänt.
// Ett fel resultat är värre än inget: tveksamma fall ger inget facit.

import { gradeBet } from "../grading";
import type { MatchEvent } from "../matchData";
import { parseEspnSoccerSummary } from "../statSources/espn";
import type { FixtureRow } from "./archive";
import { pairEvent } from "./link";

type Side = "home" | "away";
type Pair = { home: number; away: number };

export interface PlayerFacit {
  name: string;
  id: string;
  side: Side;
  started: boolean;
  played: boolean;
  stats: Record<string, number>;
}

export interface Facit {
  v: 1;
  fixtureId: string;
  source: "espn" | "nba" | "cs2";
  sourceId: string;
  /** Källans egen starttid: avslöjar när OddsPapis är för sen. */
  sourceStart: string | null;
  skip: string | null;
  score: Pair | null;
  team: Record<string, Pair>;
  players: PlayerFacit[];
  maps: { n: number; home: number; away: number; players: PlayerFacit[] }[];
}

/* ------------------------------ spelarnamn -------------------------------- */

// Bokstäver som NFD inte delar upp.
const LETTERS: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", đ: "d", ð: "d", ł: "l", ı: "i", þ: "th" };
const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv"]);

interface Name {
  all: Set<string>;
  first: string | null;
  last: Set<string>;
}

const tokens = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[øæœßđðłıþ]/g, (c) => LETTERS[c])
    .replace(/[.'’`´]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !SUFFIXES.has(t));

/** "Efternamn, Förnamn" eller "Förnamn Efternamn". */
function parseName(raw: string): Name {
  const comma = raw.indexOf(",");
  if (comma >= 0) {
    const last = tokens(raw.slice(0, comma));
    const first = tokens(raw.slice(comma + 1));
    return { all: new Set([...first, ...last]), first: first[0] ?? null, last: new Set(last) };
  }
  const all = tokens(raw);
  return { all: new Set(all), first: all.length > 1 ? all[0] : null, last: new Set(all.length > 1 ? all.slice(1) : all) };
}

const within = (a: Set<string>, b: Set<string>) => [...a].every((t) => b.has(t));
const either = (a: Set<string>, b: Set<string>) => within(a, b) || within(b, a);

/** "O" mot "Ola" och "Alex" mot "Alexander", men inte "Ola" mot "Oskar". */
function sameFirst(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.startsWith(short) && (short.length === 1 || short.length >= 3 || short === long);
}

const PARTICLES = new Set(["de", "da", "dos", "di", "van", "von", "der", "den", "ter", "ten", "el", "al", "bin", "la", "le"]);

/**
 * Är namnet som lästes ur ett spel den här spelaren? Strängare än findByName: varje läst ord
 * måste finnas i spelarens namn, och efternamnet måste vara med. Krävs innan ett pris skrivs.
 */
export function sameName(read: string, player: string): boolean {
  const words = tokens(read);
  const { all, last } = parseName(player);
  const free = new Set(all);
  let surname = false;
  // Hela ord först, så att en initial inte tar efternamnets plats.
  const rest = words.filter((w) => {
    if (!free.delete(w)) return true;
    surname ||= last.has(w) && !PARTICLES.has(w);
    return false;
  });
  const explained = rest.every((w) => {
    // Initialen får bara stå i det lästa namnet: står spelaren som "O. Norén" kan "Ola" vara Olof.
    const hit = [...free].find((t) => !last.has(t) && t.length > 1 && sameFirst(w, t));
    return hit !== undefined && free.delete(hit);
  });
  return explained && surname;
}

/** Samma nyckel för samma ord i ett namn, i vilken ordning de än står. */
export const nameKey = (name: string) => [...parseName(name).all].sort().join(" ");

// Från säkrast till lösast. Första regeln med en träff avgör.
const RULES: ((a: Name, b: Name) => boolean)[] = [
  (a, b) => a.all.size === b.all.size && within(a.all, b.all),
  (a, b) => Math.min(a.all.size, b.all.size) >= 2 && either(a.all, b.all),
  (a, b) => !!a.first && !!b.first && sameFirst(a.first, b.first) && a.last.size > 0 && b.last.size > 0 && either(a.last, b.last),
];

/** Index för spelaren med samma namn. null när ingen eller flera passar. */
export function findByName(name: string, players: { name: string }[]): number | null {
  const wanted = parseName(name);
  if (!wanted.all.size) return null;
  const parsed = players.map((p) => parseName(p.name));
  for (const rule of RULES) {
    const hits = parsed.flatMap((p, i) => (rule(wanted, p) ? [i] : []));
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

/* -------------------------------- linjer ---------------------------------- */

export type Result = "win" | "loss" | "push" | "half_win" | "half_loss";

export function overUnderResult(value: number, line: number): { over: Result; under: Result } {
  const grade = (side: "over" | "under"): Result => {
    const out = gradeBet({ market: "totals", selectionSide: side, line }, { homeScore: value, awayScore: 0 });
    if (!out || out === "pending" || out === "void") throw new Error(`Linjen ${line} går inte att rätta`);
    return out as Result;
  };
  return { over: grade("over"), under: grade("under") };
}

/* -------------------------------- fotboll --------------------------------- */

const flip = (p: Pair, swapped: boolean): Pair => (swapped ? { home: p.away, away: p.home } : p);
const flipSide = (s: Side, swapped: boolean): Side => (swapped ? (s === "home" ? "away" : "home") : s);

const TEAM_KEYS: Record<string, string> = {
  cornerKicks: "corners",
  yellowCards: "yellow",
  redCards: "red",
  totalShotsOnGoal: "shots",
  shotsOnGoal: "shotsOnTarget",
};
const PLAYER_KEYS: Record<string, string> = {
  totalShots: "shots",
  onTargetScoringAttempt: "shotsOnTarget",
  fouls: "fouls",
  yellowCards: "yellow",
  redCards: "red",
  goals: "goals",
  goalAssist: "assists",
};

function rename(stats: Record<string, number>, keys: Record<string, string>): Record<string, number> {
  return Object.fromEntries(Object.entries(keys).flatMap(([from, to]) => (from in stats ? [[to, stats[from]]] : [])));
}

/** En färdigspelad ESPN-match. `summary` behövs inte när matchen gick till förlängning. */
export function footballFacit(fixtureId: string, swapped: boolean, event: MatchEvent, summary: unknown): Facit {
  const facit: Facit = { v: 1, fixtureId, source: "espn", sourceId: String(event.id), sourceStart: event.startAt.toISOString(), skip: null, score: null, team: {}, players: [], maps: [] };
  if (event.homeScore == null || event.awayScore == null) {
    if (event.homeScoreFinal == null) throw new Error("ESPN gav inget resultat");
    return { ...facit, skip: "förlängning" };
  }
  facit.score = flip({ home: event.homeScore, away: event.awayScore }, swapped);

  const header = (summary as { header?: { id?: unknown } } | null)?.header;
  if (String(header?.id) !== String(event.id)) throw new Error("ESPN:s matchsida hör inte till matchen");
  const { stats, lineups } = parseEspnSoccerSummary(summary);

  // ESPN fyller i nollor för matcher utan statistik, och noll skott totalt händer inte i verkligheten.
  const shots = stats?.totalShotsOnGoal;
  const dead = !shots || shots.home + shots.away === 0;
  if (!dead) {
    for (const [from, to] of Object.entries(TEAM_KEYS)) if (stats?.[from]) facit.team[to] = flip(stats[from], swapped);
  }
  facit.players = lineups.players.map((p) => ({
    name: p.name,
    id: String(p.playerId),
    side: flipSide(p.side, swapped),
    started: !p.substitute,
    played: p.played !== false,
    stats: dead || p.played === false ? {} : rename(p.stats as Record<string, number>, PLAYER_KEYS),
  }));
  return facit;
}

/* ---------------------------------- NBA ----------------------------------- */

export interface NbaBox {
  id: number;
  start: string | null;
  home: number;
  away: number;
  /** Matchens byten, när de finns: vilka som stod på planen. */
  stints: { homeIds: number[]; awayIds: number[] }[] | null;
  players: {
    id: number;
    name: string;
    side: Side;
    starter: boolean;
    dnp: boolean;
    minutes: number;
    fga2?: number;
    fga3?: number;
    fta?: number;
    tov?: number;
    fgm2: number;
    fgm3: number;
    ftm: number;
    oreb: number;
    dreb: number;
    ast: number;
  }[];
}

const points = (p: NbaBox["players"][number]) => 2 * p.fgm2 + 3 * p.fgm3 + p.ftm;

// ESPN:s dnp-flagga saknas för en del bänkspelare. Noll minuter räknas bara som spelat med en siffra eller ett byte som bevis.
function appeared(p: NbaBox["players"][number], onCourt: Set<number>): boolean {
  const stats = [p.fgm2, p.fgm3, p.ftm, p.fga2, p.fga3, p.fta, p.oreb, p.dreb, p.ast, p.tov];
  return !p.dnp && (p.minutes > 0 || stats.some((n) => (n ?? 0) > 0) || onCourt.has(p.id));
}

/** null när spelarnas poäng inte går ihop med resultatet: då är boxen inte komplett. */
export function nbaFacit(fixtureId: string, swapped: boolean, box: NbaBox): Facit | null {
  const sum = (side: Side) => box.players.filter((p) => p.side === side).reduce((n, p) => n + points(p), 0);
  if (!box.home || !box.away || sum("home") !== box.home || sum("away") !== box.away) return null;
  const onCourt = new Set((box.stints ?? []).flatMap((s) => [...s.homeIds, ...s.awayIds]));
  return {
    v: 1,
    fixtureId,
    source: "nba",
    sourceId: String(box.id),
    sourceStart: box.start,
    skip: null,
    score: flip({ home: box.home, away: box.away }, swapped),
    team: {},
    players: box.players.map((p) => {
      const played = appeared(p, onCourt);
      return {
        name: p.name,
        id: String(p.id),
        side: flipSide(p.side, swapped),
        started: p.starter,
        played,
        stats: played ? { pts: points(p), reb: p.oreb + p.dreb, ast: p.ast, threes: p.fgm3 } : ({} as Record<string, number>),
      };
    }),
    maps: [],
  };
}

/* ---------------------------------- CS2 ----------------------------------- */

export interface Cs2Result {
  id: number;
  status: string;
  startAt: Date;
  format: string;
  score1: number | null;
  score2: number | null;
  team1Id: number | null;
  team2Id: number | null;
  team1Name: string;
  team2Name: string;
  maps: {
    mapNumber: number;
    team1Id: number;
    team2Id: number;
    team1Rounds: number;
    team2Rounds: number;
    playerStats: { playerId: number; nickname: string; teamId: number; kills: number; headshots: number | null }[];
  }[];
}

const MAPS_TO_WIN: Record<string, number> = { bo1: 1, bo3: 2, bo5: 3 };
// Kartor och spelarsiffror kan läsas in efter resultatet. Så länge väntar vi innan luckan godtas.
const CS2_WAIT_MS = 7 * 86400_000;
// En färdig karta har minst 13 rundor för vinnaren.
const MIN_WINNING_ROUNDS = 13;
// Samma fönster som när hämtningen parar CS2-matcher.
const CS2_MAX_HOURS = 12;

export function cs2Facit(f: FixtureRow, m: Cs2Result, now: Date): { ok: true; facit: Facit } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  // Riktningen läses ur namnen som de står nu: en sparad riktning kan vara äldre än databasens lagordning.
  const event = { id: String(m.id), start: m.startAt.toISOString(), home: m.team1Name, away: m.team2Name };
  const paired = pairEvent(f, [event], CS2_MAX_HOURS);
  if (!paired) return no("lagnamn eller tid stämmer inte med CS2-databasen");
  const { swapped } = paired;
  const fresh = now.getTime() - m.startAt.getTime() < CS2_WAIT_MS;
  const facit: Facit = { v: 1, fixtureId: f.fixtureId, source: "cs2", sourceId: String(m.id), sourceStart: event.start, skip: null, score: null, team: {}, players: [], maps: [] };
  if (m.status !== "finished") return no("inte färdigspelad");
  if (!m.maps.length) return fresh ? no("utan kartor än") : { ok: true, facit: { ...facit, skip: "utan kartor" } };
  if (fresh && m.maps.some((map) => !map.playerStats.length)) return no("spelarstatistik saknas än");
  if (new Set(m.maps.map((map) => map.mapNumber)).size !== m.maps.length) return no("kartorna stämmer inte med matchresultatet");

  const won = { home: 0, away: 0 };
  const total = { home: 0, away: 0 };
  for (const map of [...m.maps].sort((a, b) => a.mapNumber - b.mapNumber)) {
    const straight = map.team1Id === m.team1Id && map.team2Id === m.team2Id;
    const reversed = map.team1Id === m.team2Id && map.team2Id === m.team1Id;
    if (!straight && !reversed) return no("kartans lag går inte att para");
    const { team1Rounds: r1, team2Rounds: r2 } = map;
    if (Math.max(r1, r2) < MIN_WINNING_ROUNDS || r1 === r2) return no("oavslutad karta");

    // Matchens lag 1 är arkivets hemmalag om de inte är omvända.
    const rounds = flip(straight ? { home: r1, away: r2 } : { home: r2, away: r1 }, swapped);
    won[rounds.home > rounds.away ? "home" : "away"]++;
    total.home += rounds.home;
    total.away += rounds.away;
    const homeTeam = swapped ? m.team2Id : m.team1Id;
    const awayTeam = swapped ? m.team1Id : m.team2Id;
    facit.maps.push({
      n: map.mapNumber,
      ...rounds,
      players: map.playerStats
        .filter((p) => p.teamId === homeTeam || p.teamId === awayTeam)
        .map((p) => ({
          name: p.nickname,
          id: String(p.playerId),
          side: p.teamId === homeTeam ? ("home" as const) : ("away" as const),
          started: true,
          played: true,
          stats: { kills: p.kills, ...(p.headshots == null ? {} : { headshots: p.headshots }) },
        })),
    });
  }

  if (Math.max(won.home, won.away) < (MAPS_TO_WIN[m.format] ?? 0)) return no("kartorna stämmer inte med matchresultatet");
  if (m.score1 != null && m.score2 != null) {
    const score = flip({ home: m.score1, away: m.score2 }, swapped);
    const is = (p: Pair) => p.home === score.home && p.away === score.away;
    // En bo1 anges ibland i rundor.
    if (!is(won) && !(m.maps.length === 1 && is(total))) return no("kartorna stämmer inte med matchresultatet");
  }
  facit.score = won;
  return { ok: true, facit };
}
