// Free, keyless final-score lookup via ESPN's public scoreboard endpoints.
// No API key, no betting API — just the same JSON the espn.com site uses.
// Used to auto-grade future structured (h2h/totals/spreads) single bets from
// the real final score. Best-effort: only the leagues we can map + team-name
// matching that tolerates bet365's abbreviated "CITY Nick" naming.

import { dayIso } from "./time";

const BASE = "https://site.api.espn.com/apis/site/v2/sports";

// "<sport>|<league>" -> ESPN scoreboard path. sport values match lib/constants
// SPORTS; league is what the user typed (case-insensitive). Extend as needed.
const LEAGUE_PATHS: Record<string, string> = {
  "basketball|nba": "basketball/nba",
  "ice hockey|nhl": "hockey/nhl",
  "baseball|mlb": "baseball/mlb",
  "american football|nfl": "football/nfl",
  // Best-effort soccer leagues (ESPN slugs).
  "football|premier league": "soccer/eng.1",
  "football|epl": "soccer/eng.1",
  "football|la liga": "soccer/esp.1",
  "football|serie a": "soccer/ita.1",
  "football|bundesliga": "soccer/ger.1",
  "football|ligue 1": "soccer/fra.1",
  "football|champions league": "soccer/uefa.champions",
  "football|allsvenskan": "soccer/swe.1",
  "football|vm 2026": "soccer/fifa.world",
};

/** Resolve a bet's sport+league to an ESPN scoreboard path, or null if unknown. */
export function espnPath(sport: string | null | undefined, league: string | null | undefined): string | null {
  if (!sport) return null;
  const key = `${sport.toLowerCase()}|${(league || "").toLowerCase()}`;
  if (LEAGUE_PATHS[key]) return LEAGUE_PATHS[key];
  // A blank league means the sport's big one, and so does a variant of its name
  // ("NHL 2026/27", "NBA Cup", "AL Division Series"). Any other league is
  // unknown: SHL must not wait for an NHL score, nor KBO's Twins get Minnesota's.
  const big: Record<string, [string, RegExp]> = {
    "basketball": ["basketball/nba", /^nba\b(?!.*\b(league|g-league)\b)/],
    "ice hockey": ["hockey/nhl", /^nhl\b/],
    "baseball": ["baseball/mlb", /^(mlb|al|nl)\b/],
    "american football": ["football/nfl", /^nfl\b/],
  };
  const hit = big[sport.toLowerCase()];
  const name = (league || "").trim().toLowerCase();
  return hit && (!name || hit[1].test(name)) ? hit[0] : null;
}

interface EspnTeam {
  displayName?: string;
  shortDisplayName?: string;
  name?: string;
  abbreviation?: string;
}
interface EspnCompetitor {
  homeAway: "home" | "away";
  score?: string;
  shootoutScore?: string;
  team?: EspnTeam;
}
interface EspnEvent {
  id?: string;
  date?: string;
  status?: {
    type?: {
      completed?: boolean;
      name?: string;
      detail?: string;
      shortDetail?: string;
    };
  };
  competitions?: { competitors?: EspnCompetitor[] }[];
}

/**
 * Per-request memo of scoreboard responses, keyed "<path>|<YYYYMMDD>".
 *
 * Grading a whole journal asks for the same handful of (league, day) pages over
 * and over — one bet costs up to three fetches, and a hundred pending bets
 * would otherwise cost three hundred. Deliberately caller-owned rather than a
 * module-level cache: a warm serverless instance would then serve yesterday's
 * "not finished yet" answer forever.
 */
export type ScoreboardCache = Map<string, EspnEvent[] | null>;

/**
 * One scoreboard page, or null when it could not be fetched. The failure is
 * memoised so a broken endpoint is not retried once per bet; the next request
 * starts a fresh cache and tries again.
 */
async function loadScoreboard(path: string, day: Date, cache?: ScoreboardCache): Promise<EspnEvent[] | null> {
  const key = `${path}|${ymd(day)}`;
  const hit = cache?.get(key);
  if (hit !== undefined) return hit;
  let events: EspnEvent[] | null = null;
  try {
    const res = await fetch(`${BASE}/${path}/scoreboard?dates=${ymd(day)}`, { cache: "no-store" });
    if (res.ok) {
      const json = (await res.json()) as { events?: EspnEvent[] };
      events = json.events ?? [];
    }
  } catch {
    events = null;
  }
  cache?.set(key, events);
  return events;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Does an ESPN team match the name on the bet? Tolerates abbreviations by also
 * comparing the trailing nickname token ("SA Spurs" ~ "San Antonio Spurs").
 */
export function teamMatches(betName: string, team: EspnTeam | undefined): boolean {
  if (!betName || !team) return false;
  const b = norm(betName);
  if (!b) return false;
  const bLast = b.split(" ").pop()!;
  const candidates = [team.displayName, team.shortDisplayName, team.name, team.abbreviation]
    .filter(Boolean)
    .map((s) => norm(s as string));
  return candidates.some((c) => {
    if (!c) return false;
    if (c === b || c.includes(b) || b.includes(c)) return true;
    const cLast = c.split(" ").pop()!;
    return cLast === bLast; // nickname match
  });
}

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

export interface FinalScore {
  homeScore: number;
  awayScore: number;
  wentToExtraTime?: boolean;
}

interface Candidate {
  event: EspnEvent;
  home: EspnCompetitor;
  away: EspnCompetitor;
  /** The feed lists the teams the other way round from the bet. */
  swapped: boolean;
}

/** A timestamp at exactly midnight (UTC or Swedish) is a date without a time. */
function lacksClockTime(d: Date): boolean {
  if (d.getTime() % (24 * 3600 * 1000) === 0) return true;
  return d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0 &&
    dayIso(d.getTime() - 1) !== dayIso(d);
}

/**
 * Which of the games between these two teams did the bet mean? The one starting
 * closest to eventAt. Without a clock time distance says nothing, so only a lone
 * game counts. Not even a lone game on that date is enough: in a series the
 * night game of the 7th starts on the 8th in Sweden, and the bet typed on the
 * 8th means the game that starts on the 9th.
 */
function pickCandidate(candidates: Candidate[], eventAt: Date): Candidate | null {
  if (lacksClockTime(eventAt)) return candidates.length === 1 ? candidates[0] : null;
  if (candidates.length <= 1) return candidates[0] ?? null;
  const distance = (c: Candidate) =>
    c.event.date ? Math.abs(Date.parse(c.event.date) - eventAt.getTime()) : NaN;
  if (candidates.some((c) => Number.isNaN(distance(c)))) return null;
  const [first, second] = [...candidates].sort((a, b) => distance(a) - distance(b));
  return distance(first) < distance(second) ? first : null;
}

/**
 * Look up a finished game's score. Collects every game between the two teams on
 * the event's day, the day after and the day before (late games cross midnight /
 * timezones), then picks one — `eventRef` always wins. Returns null if no game
 * can be singled out or the chosen one isn't completed; it never moves on to
 * another game.
 */
export async function fetchFinalScore(
  path: string,
  eventAt: Date,
  homeTeam: string,
  awayTeam: string,
  eventRef?: string | null,
  cache?: ScoreboardCache
): Promise<FinalScore | null> {
  const days = [eventAt, new Date(eventAt.getTime() + 24 * 3600 * 1000), new Date(eventAt.getTime() - 24 * 3600 * 1000)];
  const found = new Map<string, Candidate>();
  let incomplete = false;
  for (const day of days) {
    const events = await loadScoreboard(path, day, cache);
    if (!events) {
      incomplete = true;
      continue;
    }

    for (const ev of events) {
      if (eventRef && ev.id !== eventRef) continue;
      const competitors = ev.competitions?.[0]?.competitors ?? [];
      const home = competitors.find((c) => c.homeAway === "home");
      const away = competitors.find((c) => c.homeAway === "away");
      if (!home || !away) continue;

      // Match either orientation (some feeds/leagues flip home/away vs the book).
      const direct = teamMatches(homeTeam, home.team) && teamMatches(awayTeam, away.team);
      const swapped = teamMatches(homeTeam, away.team) && teamMatches(awayTeam, home.team);
      if (!direct && !swapped) continue;
      found.set(ev.id ?? `${ev.date}|${home.team?.displayName}`, { event: ev, home, away, swapped: !direct });
    }
  }

  // With a page missing the intended game may be the one we cannot see.
  if (incomplete && !(eventRef && found.size)) return null;

  const chosen = pickCandidate([...found.values()], eventAt);
  if (!chosen) return null;
  const { event, home, away } = chosen;
  if (!event.status?.type?.completed) return null; // found but not finished

  const hs = Number(home.score);
  const as = Number(away.score);
  if (Number.isNaN(hs) || Number.isNaN(as)) return null;
  const statusText = `${event.status.type.name ?? ""} ${event.status.type.detail ?? ""} ${event.status.type.shortDetail ?? ""}`;
  const wentToExtraTime =
    /after extra time|\baet\b|penalt|\bft-pens?\b/i.test(statusText) ||
    // Hockey books settle 1X2 on 60 minutes: overtime/shootout needs a human.
    (path.startsWith("hockey/") && /\/\s*(\d?ot|so)\b|overtime|shootout/i.test(statusText)) ||
    home.shootoutScore !== undefined ||
    away.shootoutScore !== undefined;
  return chosen.swapped
    ? { homeScore: as, awayScore: hs, wentToExtraTime }
    : { homeScore: hs, awayScore: as, wentToExtraTime };
}
