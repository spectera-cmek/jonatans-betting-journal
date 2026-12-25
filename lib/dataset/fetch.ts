// Vad som ska hämtas till arkivet, i vilken ordning, och vad som händer vid fel.

import { OddspapiError, oddspapiRetry, type OpFixture, type OpHistoricalOdds, type OpMarket, type OpTournament } from "../oddspapi";
import { SKIPPED_EXIT } from "../localJobs";
import { trimToStart, type FixtureRow, type Miss, type RawBooks } from "./archive";
import { BOOK_GROUPS, COMPETITIONS, KEEP_QUOTA, MAX_BILLED_PER_RUN, type Competition, type DsSport } from "./config";
import { isWomenLeague, pairEvent } from "./link";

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
// "Int. Friendly Games W", men inte "Bundesliga S/S-W" (Süd/Südwest).
const LAST_W = /\sw$/i;
const women = (league: string | undefined) => !!league && (isWomenLeague(league) || LAST_W.test(league.trim()));
const HAS_WOMEN_MARKER = /\((w|d|f|wom)\)|\b(women|dam|damer|ladies|female)\b|\sw$/i;

export function toFixtureRow(f: OpFixture, sport: DsSport, competition: string): FixtureRow | null {
  const names = [f.participant1Name?.trim(), f.participant2Name?.trim()];
  if (!names[0] || !names[1]) return null;
  const context = `${f.tournamentName ?? ""} ${f.categoryName ?? ""}`;
  if (SIMULATED.test(`${context} ${names[0]} ${names[1]}`)) return null;
  const start = f.trueStartTime || f.startTime;
  if (!Number.isFinite(Date.parse(start))) return null;
  // Källan skriver ofta damlag bara i turneringen, och då får de inte se ut som herrarna.
  const womenOnly = women(f.tournamentName) || women(f.categoryName);
  const [home, away] = (names as string[]).map((n) => (womenOnly && !HAS_WOMEN_MARKER.test(n) ? `${n} (W)` : n));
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
    for (const p of team?.players ?? []) {
      if (p.playerId != null && p.playerName) out[String(p.playerId)] = { namn: p.playerName, lagId: Number(teamId) };
    }
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Ett 200-svar kan vara tomt eller en felkropp. Bara historik för rätt match godtas. */
function isHistory(response: unknown, fixtureId: string): response is OpHistoricalOdds {
  return isObject(response) && response.fixtureId === fixtureId && isObject(response.bookmakers);
}

/** En fil ur den gamla NBA-historiken. "null" = OddsPapi hade ingen historik. */
export function parseHistory(
  text: string,
  fixtureId: string,
): { kind: "none" } | { kind: "broken" } | { kind: "ok"; history: OpHistoricalOdds } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "broken" };
  }
  if (parsed === null) return { kind: "none" };
  return isHistory(parsed, fixtureId) ? { kind: "ok", history: parsed } : { kind: "broken" };
}

// Listsvaren kontrolleras innan något sparas: en felkropp får inte se ut som en tom lista.
export function fixtureList(response: unknown): OpFixture[] {
  if (!Array.isArray(response)) throw new Error("/fixtures svarade inte med en lista");
  return response as OpFixture[];
}

/** Ett fönster med alla sporter har alltid matcher. Noll, också som 404 (null), är ett fel: annars passeras tiden utan matcher. */
export function windowFixtures(response: unknown): OpFixture[] {
  const found = response === null ? [] : fixtureList(response);
  if (!found.length) throw new Error("/fixtures gav 0 matcher för alla sporter");
  return found;
}

export function tournamentList(response: unknown): OpTournament[] {
  const ok =
    Array.isArray(response) &&
    response.length > 0 &&
    response.every((t) => typeof t?.tournamentId === "number" && typeof t.tournamentName === "string");
  if (!ok) throw new Error("/tournaments svarade inte med en turneringslista");
  return response as OpTournament[];
}

export function playerList(response: unknown): Players {
  const players = parsePlayers(response);
  if (!Object.keys(players).length) throw new Error("/players gav inga namn");
  return players;
}

/** before = marknader i den gamla katalogen. Ett stympat svar får inte ersätta den. */
export function marketList(response: unknown, before = 0): OpMarket[] {
  const ok = Array.isArray(response) && response.length > 0 && response.every((m) => typeof m?.marketId === "number");
  if (!ok) throw new Error("/markets svarade inte med en marknadskatalog");
  if (response.length * 2 < before) throw new Error(`/markets gav ${response.length} marknader mot ${before} förut: den gamla katalogen behålls`);
  return response as OpMarket[];
}

/** Spelade CS2-matcher i arkivet som finns i databasen. En databasmatch går bara till en, den närmaste i tid. */
export function pairCs2(
  fixtures: FixtureRow[],
  events: { id: string; start: string; home: string; away: string }[],
  maxHours: number,
): { fixtureId: string; swapped: boolean; id: string }[] {
  const starts = new Map(events.map((e) => [e.id, Date.parse(e.start)]));
  const best = new Map<string, { fixtureId: string; swapped: boolean; id: string; distance: number }>();
  for (const f of fixtures) {
    if (f.sport !== "cs2" || f.statusId !== PLAYED) continue;
    const hit = pairEvent(f, events, maxHours);
    if (!hit) continue;
    const distance = Math.abs(starts.get(hit.id)! - Date.parse(f.start));
    const old = best.get(hit.id);
    if (!old || distance < old.distance) best.set(hit.id, { fixtureId: f.fixtureId, ...hit, distance });
  }
  return [...best.values()].map(({ distance: _, ...pair }) => pair);
}

/** Varför inget mer debiterat anrop får göras, och körningens slutkod då. Få anrop kvar är inget fel. */
export function billingStop(callsThisRun: number, quota: { used: number; limit: number } | null): { reason: string; exitCode: number } | null {
  const left = quota ? quota.limit - quota.used : null;
  if (left !== null && left < KEEP_QUOTA) return { reason: `bara ${left} anrop kvar, ${KEEP_QUOTA} sparas till andra jobb`, exitCode: SKIPPED_EXIT };
  if (callsThisRun >= MAX_BILLED_PER_RUN) return { reason: `taket på ${MAX_BILLED_PER_RUN} debiterade anrop är nått`, exitCode: 1 };
  return left === null ? { reason: "kvoten går inte att läsa, inga debiterade anrop görs", exitCode: 1 } : null;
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

const scrub = (text: string) =>
  text
    .replace(/\w+:\/\/\S+/g, "[adress]")
    .replace(/api_?key=\S+/gi, "[nyckel]")
    .slice(0, 200);

/** Feltext med status- eller nätverkskod, utan adresser, nycklar, serversvar eller databasvärdar. */
export function felText(e: unknown): string {
  if (e instanceof OddspapiError) return scrub(`${e.statusCode} ${e.code}`);
  const err = e as { name?: string; code?: string; message?: string; cause?: { code?: unknown } };
  if (err.name?.startsWith("Prisma")) return `databasfel (${[err.name, err.code].filter(Boolean).join(" ")})`;
  const code = err.cause?.code;
  return scrub(`${err.message ?? e}${typeof code === "string" ? ` (${code})` : ""}`);
}

export function timeLeft(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const QUOTA_OUT = "kvoten är slut";
/** Historiken gick till slutet, men filer hoppades över av fel. */
export const SKIPPED_FILES_EXIT = 3;

/** Slutkoden när historiken är hämtad. cs2Down: CS2-databasen svarade inte, så sparade matcher användes. */
export function historyExit(r: { stopped: string | null; skipped: number; cs2Down: boolean }): number {
  if (r.cs2Down || (r.stopped && r.stopped !== QUOTA_OUT)) return 1;
  if (r.stopped) return SKIPPED_EXIT;
  return r.skipped > 0 ? SKIPPED_FILES_EXIT : 0;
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
    let result: RawBooks | "miss" | null = null;
    try {
      let last: unknown;
      const get = () =>
        d.get(id, job.books).catch((e) => {
          last = e;
          throw e;
        });
      const response = await oddspapiRetry(get, 5, () => d.log(`${id}: försöker igen (${felText(last)})`));
      if (!isHistory(response, id)) throw new Error("trasigt svar");
      // Inga bolag alls kan fyllas på senare. Bolag utan pris före start gör det inte.
      result = Object.keys(response.bookmakers).length ? trimToStart(response, Date.parse(job.fixture.start)) : "miss";
    } catch (e) {
      if (e instanceof OddspapiError && e.quotaExceeded) return { saved, missing, stopped: QUOTA_OUT };
      if (e instanceof OddspapiError && e.statusCode === 404) result = "miss";
      else {
        d.log(`${id} grupp ${job.group}: ${felText(e)}`);
        if (++failures >= MAX_FAILURES) return { saved, missing, stopped: `fem fel i rad, senast ${felText(e)}` };
      }
    }
    // Utanför try: går filen inte att skriva ska körningen stanna.
    if (result === "miss") {
      d.miss(job);
      missing++;
    } else if (result) {
      d.save(job, result);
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
