// Vad som ska hämtas till arkivet, i vilken ordning, och vad som händer vid fel.

import { OddspapiError, oddspapiRetry, type OpFixture, type OpHistoricalOdds } from "../oddspapi";
import { trimToStart, type FixtureRow, type Miss, type RawBooks } from "./archive";
import { BOOK_GROUPS, COMPETITIONS, type Competition, type DsSport } from "./config";

export interface FetchJob {
  fixture: FixtureRow;
  group: number;
  books: string[];
  own: boolean;
}

const DAY = 86400_000;
const PLAYED = 2;
const MISS_WAIT_MS = 7 * DAY;
const MISS_MAX_TRIES = 2;
const MAX_FAILURES = 5;
const PROGRESS_EVERY = 25;

const SIMULATED = /\bsrl\b|simulated reality/i;
const WOMEN = /women/i;
const HAS_WOMEN_MARKER = /\((w|d|f|wom)\)|\b(women|dam|damer|ladies|female)\b|\sw$/i;

export function toFixtureRow(f: OpFixture, sport: DsSport, competition: string): FixtureRow | null {
  const names = [f.participant1Name?.trim(), f.participant2Name?.trim()];
  if (!names[0] || !names[1]) return null;
  const context = `${f.tournamentName ?? ""} ${f.categoryName ?? ""}`;
  if (SIMULATED.test(`${context} ${names[0]} ${names[1]}`)) return null;
  const start = f.trueStartTime || f.startTime;
  if (!Number.isFinite(Date.parse(start))) return null;
  // Källan skriver ofta damlag bara i turneringen, och då får de inte se ut som herrarna.
  const [home, away] = (names as string[]).map((n) => (WOMEN.test(context) && !HAS_WOMEN_MARKER.test(n) ? `${n} (W)` : n));
  return {
    fixtureId: f.fixtureId,
    sport,
    competition,
    homeId: f.participant1Id,
    home,
    awayId: f.participant2Id,
    away,
    start,
    startSource: f.trueStartTime ? "true" : "scheduled",
    statusId: f.statusId,
  };
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Fönstren för /fixtures. lastTo = sista dag i det senast hämtade fönstret. */
export function listWindows(c: Competition, lastTo: string | null, now: Date): { from: string; to: string }[] {
  const tomorrow = day(now.getTime() + DAY);
  const parts =
    c.sport === "nba"
      ? [{ from: c.from, to: "2026-07-01" }, { from: "2026-10-01", to: tomorrow }]
      : [{ from: c.from, to: tomorrow }];
  if (c.sport === "football") return parts;
  if (c.sport === "nba") return parts.filter((p) => !(lastTo && p.to <= lastTo && p.to < day(now.getTime())));

  // CS2 har ingen turnering: utan den får ett fönster vara högst tio dagar.
  const lookback = lastTo ? day(Date.parse(lastTo) - 2 * DAY) : c.from;
  const windows: { from: string; to: string }[] = [];
  for (let from = lookback > c.from ? lookback : c.from; from < tomorrow; ) {
    const next = day(Date.parse(from) + 9 * DAY);
    const to = next < tomorrow ? next : tomorrow;
    windows.push({ from, to });
    from = to;
  }
  return windows;
}

export type Players = Record<string, { namn: string; lagId: number }>;

/** /players: { participants: { <lag-id>: { players: [{ playerId, playerName }] } } } */
export function parsePlayers(response: unknown): Players {
  const teams = (response as { participants?: Record<string, { players?: { playerId?: number; playerName?: string }[] }> })
    ?.participants;
  const out: Players = {};
  for (const [teamId, team] of Object.entries(teams ?? {})) {
    for (const p of team.players ?? []) {
      if (p.playerId != null && p.playerName) out[String(p.playerId)] = { namn: p.playerName, lagId: Number(teamId) };
    }
  }
  return out;
}

export function planFetch(p: {
  fixtures: FixtureRow[];
  ownIds: Set<string>;
  cs2Ids: Set<string>;
  has: (f: FixtureRow, group: number) => boolean;
  hasUnibet: (f: FixtureRow) => boolean;
  misses: Miss[];
  now: Date;
}): FetchJob[] {
  const missed = new Map(p.misses.map((m) => [`${m.fixtureId}.${m.group}`, m]));
  const jobs: FetchJob[] = [];

  for (const fixture of p.fixtures) {
    if (fixture.statusId !== PLAYED) continue;
    const own = p.ownIds.has(fixture.fixtureId);
    // Okänd tävling ("egen") finns bara för egna spels skull.
    const competition = COMPETITIONS.find((c) => c.key === fixture.competition);
    if ((competition?.ownBetsOnly ?? true) && !own) continue;
    if (fixture.sport === "cs2" && !p.cs2Ids.has(fixture.fixtureId)) continue;
    if (competition && fixture.start.slice(0, 10) < competition.fetchFrom && (!own || p.hasUnibet(fixture))) continue;

    BOOK_GROUPS[fixture.sport].forEach((books, group) => {
      const miss = missed.get(`${fixture.fixtureId}.${group}`);
      if (miss && (miss.tries >= MISS_MAX_TRIES || p.now.getTime() - Date.parse(miss.at) < MISS_WAIT_MS)) return;
      if (!p.has(fixture, group)) jobs.push({ fixture, group, books, own });
    });
  }

  return jobs.sort(
    (a, b) =>
      Number(b.own) - Number(a.own) ||
      Date.parse(b.fixture.start) - Date.parse(a.fixture.start) ||
      a.fixture.fixtureId.localeCompare(b.fixture.fixtureId) ||
      a.group - b.group,
  );
}

/** Feltext utan adresser, nycklar, serversvar eller databasvärdar. */
export function felText(e: unknown): string {
  if (e instanceof OddspapiError) return `${e.statusCode} ${e.code}`.slice(0, 80);
  const err = e as { name?: string; code?: string; message?: string };
  if (err.name?.startsWith("Prisma")) return `databasfel (${[err.name, err.code].filter(Boolean).join(" ")})`;
  return String(err.message ?? e)
    .replace(/\w+:\/\/\S+/g, "[adress]")
    .replace(/api_?key=\S+/gi, "[nyckel]")
    .slice(0, 200);
}

function timeLeft(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export async function runFetch(
  jobs: FetchJob[],
  d: {
    get(id: string, books: string[]): Promise<OpHistoricalOdds>;
    save(j: FetchJob, books: RawBooks): void;
    miss(j: FetchJob): void;
    log(s: string): void;
  },
): Promise<{ saved: number; missing: number; stopped: string | null }> {
  const total = new Set(jobs.map((j) => j.fixture.fixtureId)).size;
  const startedAt = Date.now();
  let saved = 0;
  let missing = 0;
  let failures = 0;
  let matches = 0;

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const id = job.fixture.fixtureId;
    let books: RawBooks | null = null;
    try {
      const response = await oddspapiRetry(() => d.get(id, job.books), 5, () => d.log(`${id}: försöker igen`));
      if (!response) throw new Error("tomt svar");
      books = trimToStart(response, Date.parse(job.fixture.start));
    } catch (e) {
      if (e instanceof OddspapiError && e.quotaExceeded) return { saved, missing, stopped: "kvoten är slut" };
      if (e instanceof OddspapiError && e.statusCode === 404) {
        d.miss(job);
        missing++;
      } else {
        d.log(`${id} grupp ${job.group}: ${felText(e)}`);
        if (++failures >= MAX_FAILURES) return { saved, missing, stopped: `fem fel i rad, senast ${felText(e)}` };
      }
    }
    // Utanför try: går filen inte att skriva ska körningen stanna.
    if (books) {
      d.save(job, books);
      saved++;
      failures = 0;
    }

    if (jobs[i + 1]?.fixture.fixtureId !== id && ++matches % PROGRESS_EVERY === 0) {
      const left = ((Date.now() - startedAt) / (i + 1)) * (jobs.length - i - 1);
      d.log(`${matches}/${total} matcher, ${saved} filer, ca ${timeLeft(left)} kvar`);
    }
  }
  return { saved, missing, stopped: null };
}
