/**
 * Parar arkivets matcher med resultat och skriver facit/<sport>/<match>.json.
 * Går att avbryta och starta om när som helst: matcher med facit hoppas över, och
 * misslyckade försök skrivs inte utan prövas igen nästa körning.
 *
 *   npm run dataset:facit
 *   flaggor: --dry  --max N (matcher)  --sport football|nba|cs2
 *            --alla (alla spelade matcher i listorna, inte bara hämtade; med --max ett jämnt urval)
 *            --nba-cache <fil> (annars NBA_CACHE, annars nba/history.json bredvid arkivet)
 *
 * Slutkoder: 0 = klart. 1 = en sport stoppad (fem fel i rad) eller oväntat fel. 75 = facit var låst.
 *
 * Läser NBA- och CS2-databasen, skriver aldrig till någon av dem.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
// Nodes standard (250 ms per adress) ger ETIMEDOUT på långsamma nät — ge varje adress 3 s.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { cs2Prisma, hasCs2Db } from "../../lib/cs2Db";
import { acquireLock, archiveRoot, optionalJson, readJson, writeJson, type FixtureRow } from "../../lib/dataset/archive";
import { COMPETITIONS, type DsSport } from "../../lib/dataset/config";
import { cs2Facit, footballFacit, nbaFacit, type Cs2Result, type Facit, type NbaBox } from "../../lib/dataset/facit";
import { felText, timeLeft } from "../../lib/dataset/fetch";
import { isWomenLeague, pairEvent } from "../../lib/dataset/link";
import { SKIPPED_EXIT } from "../../lib/localJobs";
import type { MatchEvent } from "../../lib/matchData";
import { espnDate as easternDate, fetchScoreboard, fetchSummary, type EspnGame } from "../../lib/nba/espn";
import { readCache, type CachedGame } from "../../lib/nba/historyCache";
import { hasNbaDb, nbaPrisma } from "../../lib/nbaDb";
import { espnDate as utcDate, espnUrls, parseEspnScoreboard } from "../../lib/statSources/espn";

const SPORTS: DsSport[] = ["football", "nba", "cs2"];
const PLAYED = 2;
const HOUR = 3600_000;
const FOOTBALL_HOURS = 3;
const NBA_HOURS = 36;
// Så nära i tid måste en match i NBA-listan ligga, annars får ESPN avgöra. Lag möts två kvällar i rad, listan kan
// sakna den nyaste och databasens oddspapiFixtureId pekar ibland på grannmatchen, så kopplingen används inte.
const NBA_LIST_HOURS = 3;
const ESPN_PAUSE_MS = 300;
const MAX_FAILURES = 5;
const PROGRESS_EVERY = 50;
const CS2_CHUNK = 500;
const EXAMPLES = 5;
const NBA_SINCE = new Date("2026-01-01T00:00:00Z");

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const facitFile = (f: FixtureRow) => inArchive("facit", f.sport, `${f.fixtureId}.json`);

type Outcome = { facit: Facit } | { reason: string };

let failures = 0;

/** Ett lyckat anrop bryter en felsvit. */
async function online<T>(call: Promise<T>): Promise<T> {
  const value = await call;
  failures = 0;
  return value;
}

/* -------------------------------- urval ----------------------------------- */

function playedFixtures(sport: DsSport): FixtureRow[] {
  const keys = [...COMPETITIONS.filter((c) => c.sport === sport).map((c) => c.key), "egen"];
  const all = keys.flatMap((key) => optionalJson<FixtureRow[]>(inArchive("matcher", `${key}.json`)) ?? []);
  return [...new Map(all.filter((f) => f.sport === sport && f.statusId === PLAYED).map((f) => [f.fixtureId, f])).values()];
}

/** Filnamnen räcker: råfilerna öppnas inte. */
function fetchedIds(sport: DsSport): Set<string> {
  try {
    const names = readdirSync(inArchive("ra", sport)).filter((n) => n.endsWith(".json.gz"));
    return new Set(names.map((n) => n.split(".")[0]));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw e;
  }
}

/** Jämnt utspritt urval, så en provkörning täcker alla tävlingar och hela perioden. */
function spread(list: FixtureRow[], n: number): FixtureRow[] {
  const sorted = [...list].sort((a, b) => a.competition.localeCompare(b.competition) || a.start.localeCompare(b.start));
  return n >= sorted.length ? sorted : Array.from({ length: n }, (_, i) => sorted[Math.floor((i * sorted.length) / n)]);
}

/* -------------------------------- fotboll --------------------------------- */

let lastEspn = 0;

async function espnJson(url: string): Promise<unknown> {
  const wait = ESPN_PAUSE_MS - (Date.now() - lastEspn);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastEspn = Date.now();
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`ESPN svarade ${res.status}`);
  return online(res.json());
}

const scoreboards = new Map<string, MatchEvent[]>();

/** Dagens matcher. Damlag får (W), så de aldrig paras med herrarna. */
async function scoreboard(ymd: string): Promise<MatchEvent[]> {
  let events = scoreboards.get(ymd);
  if (!events) {
    const json = (await espnJson(espnUrls.scoreboard("soccer/all", ymd))) as { events?: unknown };
    if (!Array.isArray(json?.events)) throw new Error("ESPN:s matchlista gick inte att läsa");
    events = parseEspnScoreboard(json, "soccer").map((e) =>
      isWomenLeague(e.tournamentName ?? "")
        ? { ...e, homeTeam: { ...e.homeTeam, name: `${e.homeTeam.name} (W)` }, awayTeam: { ...e.awayTeam, name: `${e.awayTeam.name} (W)` } }
        : e,
    );
    scoreboards.set(ymd, events);
  }
  return events;
}

async function football(f: FixtureRow): Promise<Outcome> {
  const start = Date.parse(f.start);
  // ESPN delar in dagarna efter amerikansk tid: nära midnatt kan matchen ligga på dagen intill.
  const days = new Set(
    [-FOOTBALL_HOURS, 0, FOOTBALL_HOURS].flatMap((h) => {
      const at = new Date(start + h * HOUR);
      return [easternDate(at), utcDate(at)];
    }),
  );
  const events = new Map<string, MatchEvent>();
  for (const day of days) for (const e of await scoreboard(day)) events.set(String(e.id), e);
  const hit = pairEvent(
    f,
    [...events].map(([id, e]) => ({ id, start: e.startAt.toISOString(), home: e.homeTeam.name, away: e.awayTeam.name })),
    FOOTBALL_HOURS,
  );
  if (!hit) return { reason: "matchen hittas inte entydigt hos ESPN" };
  const event = events.get(hit.id)!;
  if (event.status !== "finished") return { reason: "inte färdigspelad hos ESPN" };
  const summary = event.homeScore == null ? null : await espnJson(espnUrls.summary("soccer/all", event.id));
  return { facit: footballFacit(f.fixtureId, hit.swapped, event, summary) };
}

/* ---------------------------------- NBA ----------------------------------- */

interface NbaNames {
  at: string;
  games: { id: number; startAt: string; homeTeamId: number; awayTeamId: number }[];
  teams: Record<string, string>;
  players: Record<string, string>;
}

let nbaData: { names: NbaNames; cache: Map<number, CachedGame> } | null = null;

/** En liten läsning ur NBA-databasen, sedan återanvänds filen. */
async function nbaNames(): Promise<NbaNames> {
  const file = inArchive("facit", "nba-namn.json");
  const saved = readJson<NbaNames>(file);
  if (saved) return saved;
  const empty: NbaNames = { at: new Date().toISOString(), games: [], teams: {}, players: {} };
  if (!hasNbaDb()) {
    log("NBA_DATABASE_URL saknas, NBA hämtas bara från ESPN");
    return empty;
  }
  try {
    const [games, teams, players] = await Promise.all([
      nbaPrisma.nbaGame.findMany({
        where: { startAt: { gte: NBA_SINCE }, status: "final" },
        select: { id: true, startAt: true, homeTeamId: true, awayTeamId: true },
      }),
      nbaPrisma.nbaTeam.findMany({ select: { id: true, name: true } }),
      nbaPrisma.nbaPlayer.findMany({ select: { id: true, name: true } }),
    ]);
    const names: NbaNames = {
      at: empty.at,
      games: games.map((g) => ({ ...g, startAt: g.startAt.toISOString() })),
      teams: Object.fromEntries(teams.map((t) => [t.id, t.name])),
      players: Object.fromEntries(players.map((p) => [p.id, p.name])),
    };
    writeJson(file, names);
    log(`NBA-namn: ${games.length} matcher, ${players.length} spelare sparade`);
    return names;
  } catch (e) {
    log(`NBA-databasen går inte att läsa (${felText(e)}), NBA hämtas bara från ESPN`);
    return empty;
  }
}

function cachedBox(game: CachedGame, players: Record<string, string>): NbaBox | null {
  const home = game.team.find((t) => t.home);
  const away = game.team.find((t) => !t.home);
  // Ett namn som saknas kan göra en annan spelare till enda träffen: ta då ESPN, som har alla namn.
  if (!game.hasBox || !home || !away || !game.players.every((p) => players[p.playerId])) return null;
  return {
    id: game.id,
    start: game.startAt,
    home: home.pts,
    away: away.pts,
    stints: game.stints,
    players: game.players.map((p) => ({
      ...p,
      id: p.playerId,
      name: players[p.playerId],
      side: p.teamId === game.homeTeamId ? "home" : "away",
    })),
  };
}

const scoreboardsNba = new Map<string, EspnGame[]>();

async function espnGames(start: number): Promise<EspnGame[]> {
  const out = new Map<number, EspnGame>();
  for (const h of [-NBA_HOURS, -24, 0, 24, NBA_HOURS]) {
    const at = new Date(start + h * HOUR);
    const day = easternDate(at);
    let games = scoreboardsNba.get(day);
    if (!games) {
      games = await online(fetchScoreboard(at));
      scoreboardsNba.set(day, games);
    }
    for (const g of games) out.set(g.id, g);
  }
  return [...out.values()];
}

const nbaEvent = (g: EspnGame) => ({ id: String(g.id), start: g.startAt.toISOString(), home: g.home.name, away: g.away.name });

async function nba(f: FixtureRow, cacheFile: string): Promise<Outcome> {
  if (!nbaData) {
    nbaData = { names: await nbaNames(), cache: readCache(cacheFile) };
    log(`NBA-cache ${cacheFile}: ${nbaData.cache.size} matcher`);
  }
  const { names, cache } = nbaData;
  const listed = names.games.map((g) => ({
    id: String(g.id),
    start: g.startAt,
    home: names.teams[g.homeTeamId] ?? "",
    away: names.teams[g.awayTeamId] ?? "",
  }));
  const known = pairEvent(f, listed, NBA_LIST_HOURS);
  if (known) {
    const cached = cache.get(Number(known.id));
    const box = cached && cachedBox(cached, names.players);
    const facit = box && nbaFacit(f.fixtureId, known.swapped, box);
    if (facit) return { facit };
  }

  let id = known ? Number(known.id) : null;
  if (id === null) {
    const hit = pairEvent(f, (await espnGames(Date.parse(f.start))).map(nbaEvent), NBA_HOURS);
    if (!hit) return { reason: "matchen hittas inte entydigt hos ESPN" };
    id = Number(hit.id);
  }
  const summary = await online(fetchSummary(id));
  if (!summary) return { reason: "ESPN:s matchsida gick inte att läsa" };
  const { game } = summary;
  if (game.status !== "final" || game.homeScore == null || game.awayScore == null) return { reason: "inte färdigspelad hos ESPN" };
  const side = pairEvent(f, [nbaEvent(game)], NBA_HOURS);
  if (!side) return { reason: "lag eller tid stämmer inte med ESPN" };
  const facit = nbaFacit(f.fixtureId, side.swapped, {
    id: game.id,
    start: game.startAt.toISOString(),
    home: game.homeScore,
    away: game.awayScore,
    stints: summary.stints?.stints ?? null,
    players: summary.players.map((p) => ({ ...p, id: p.playerId, side: p.teamId === game.home.id ? "home" : "away" })),
  });
  return facit ? { facit } : { reason: "boxscoren går inte ihop med resultatet" };
}

/* ---------------------------------- CS2 ----------------------------------- */

interface Cs2Link {
  fixtureId: string;
  id: number;
}

const cs2Links = () => new Map((optionalJson<Cs2Link[]>(inArchive("facit", "cs2-matcher.json")) ?? []).map((l) => [l.fixtureId, l]));

const cs2Rows = new Map<number, Cs2Result>();

/** Läser nästa bunt ur CS2-databasen: bara matcher utan facit, bara fälten som behövs. */
async function loadCs2(ids: number[]): Promise<void> {
  const rows = await online(
    cs2Prisma.cs2Match.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        status: true,
        startAt: true,
        format: true,
        score1: true,
        score2: true,
        team1Id: true,
        team2Id: true,
        team1Name: true,
        team2Name: true,
        maps: {
          select: {
            mapNumber: true,
            team1Id: true,
            team2Id: true,
            team1Rounds: true,
            team2Rounds: true,
            playerStats: { where: { side: "all" }, select: { playerId: true, nickname: true, teamId: true, kills: true, headshots: true } },
          },
        },
      },
    }),
  );
  for (const row of rows) cs2Rows.set(row.id, row);
}

async function cs2(f: FixtureRow, links: Map<string, Cs2Link>, queue: FixtureRow[]): Promise<Outcome> {
  const link = links.get(f.fixtureId);
  if (!link) return { reason: "finns inte bland de parade CS2-matcherna" };
  if (!hasCs2Db()) return { reason: "CS2_DATABASE_URL saknas" };
  if (!cs2Rows.has(link.id)) {
    const from = queue.indexOf(f);
    await loadCs2(queue.slice(from, from + CS2_CHUNK).flatMap((q) => links.get(q.fixtureId)?.id ?? []));
  }
  const row = cs2Rows.get(link.id);
  if (!row) return { reason: "matchen finns inte i CS2-databasen" };
  const result = cs2Facit(f, row, new Date());
  return result.ok ? { facit: result.facit } : { reason: result.reason };
}

/* --------------------------------- start ---------------------------------- */

interface Tally {
  total: number;
  facit: number;
  result: number;
  reasons: Map<string, string[]>;
}

function count(t: Tally, reason: string, f: FixtureRow): void {
  const example = `${f.start.slice(0, 10)} ${f.home} - ${f.away} (${f.competition})`;
  t.reasons.set(reason, [...(t.reasons.get(reason) ?? []), example]);
}

function add(t: Tally, facit: Facit, f: FixtureRow): void {
  t.facit++;
  if (facit.skip) count(t, `skip: ${facit.skip}`, f);
  else t.result++;
}

const percent = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1).replace(".", ",")} %` : "-");

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      dry: { type: "boolean" },
      max: { type: "string" },
      sport: { type: "string" },
      alla: { type: "boolean" },
      "nba-cache": { type: "string" },
    },
  });
  const max = values.max === undefined ? Infinity : Number(values.max);
  if (!(max >= 0)) throw new Error("--max ska vara ett tal");
  if (values.sport && !SPORTS.includes(values.sport as DsSport)) throw new Error(`--sport ska vara ${SPORTS.join(", ")}`);
  const sports = values.sport ? [values.sport as DsSport] : SPORTS;
  const nbaCache = values["nba-cache"] || process.env.NBA_CACHE || path.join(root, "..", "nba", "history.json");
  const dry = !!values.dry;

  // Eget lås: hämtningen håller sitt i timmar, och de två skriver aldrig samma filer.
  const release = dry ? null : acquireLock(inArchive("facit"));
  if (!dry && !release) {
    log("Hoppar över: en annan facitkörning har låset.");
    process.exitCode = SKIPPED_EXIT;
    return;
  }

  const summaries: string[] = [];
  const reasons: string[] = [];
  const stops: string[] = [];
  try {
    for (const sport of sports) {
      // Fel hos en källa stoppar bara den sporten.
      let stopped = false;
      let lastError = "";
      failures = 0;
      const links = sport === "cs2" ? cs2Links() : new Map<string, Cs2Link>();
      const fetched = fetchedIds(sport);
      let fixtures = playedFixtures(sport);
      if (!values.alla) fixtures = fixtures.filter((f) => fetched.has(f.fixtureId));
      else if (sport === "cs2") fixtures = fixtures.filter((f) => links.has(f.fixtureId));
      fixtures.sort((a, b) => b.start.localeCompare(a.start));
      if (values.alla && Number.isFinite(max)) fixtures = spread(fixtures, max);

      const tally: Tally = { total: 0, facit: 0, result: 0, reasons: new Map() };
      let todo: FixtureRow[] = [];
      for (const f of fixtures) {
        const old = readJson<Facit>(facitFile(f));
        // Facit från före sourceStart räknas om och skrivs över.
        if (old && old.sourceStart !== undefined) {
          tally.total++;
          add(tally, old, f);
        } else todo.push(f);
      }
      const waiting = todo.length;
      todo = todo.slice(0, max);
      log(`${sport}: ${fixtures.length} matcher, ${tally.total} har facit, ${waiting} saknar, ${todo.length} prövas nu`);
      if (dry) continue;

      const startedAt = Date.now();
      for (const [i, f] of todo.entries()) {
        let outcome: Outcome;
        try {
          outcome = sport === "football" ? await football(f) : sport === "nba" ? await nba(f, nbaCache) : await cs2(f, links, todo);
        } catch (e) {
          lastError = felText(e);
          outcome = { reason: `fel: ${lastError}` };
          if (++failures >= MAX_FAILURES) {
            stopped = true;
            stops.push(`${sport}: fem fel i rad, senast ${lastError}`);
          }
        }
        tally.total++;
        // Utanför try: går filen inte att skriva ska körningen stanna.
        if ("facit" in outcome) {
          writeJson(facitFile(f), outcome.facit);
          add(tally, outcome.facit, f);
        } else count(tally, outcome.reason, f);
        if (stopped) break;
        if ((i + 1) % PROGRESS_EVERY === 0) {
          const left = ((Date.now() - startedAt) / (i + 1)) * (todo.length - i - 1);
          log(`${sport} ${i + 1}/${todo.length}, ca ${timeLeft(left)} kvar`);
        }
      }

      // Är databasen nere hinner det inte bli fem fel när få matcher väntar.
      if (sport === "cs2" && failures && !stopped) stops.push(`cs2: databasen svarade inte, ${lastError}`);

      const byCount = [...tally.reasons].sort((a, b) => b[1].length - a[1].length);
      const why = byCount.map(([reason, examples]) => `${reason} ${examples.length}`).join(", ");
      summaries.push(
        `${sport}: facit för ${tally.facit} av ${tally.total} (${percent(tally.facit, tally.total)}), ` +
          `med resultat ${tally.result} (${percent(tally.result, tally.total)})` +
          (waiting > todo.length ? `, ${waiting - todo.length} inte prövade` : "") +
          (why ? `; skäl: ${why}` : ""),
      );
      for (const [reason, examples] of byCount) {
        reasons.push(`${sport} - ${reason}: ${examples.length}`);
        for (const example of examples.slice(0, EXAMPLES)) reasons.push(`    ${example}`);
      }
    }
  } finally {
    release?.();
  }

  if (dry) return log("Torrkörning: inget hämtat, inget skrivet.");
  if (stops.length) process.exitCode = 1;
  for (const line of reasons) log(line);
  for (const line of summaries) log(line);
  const end = stops.length ? `Stoppad (${stops.join("; ")}). Kör igen för att fortsätta.` : "Klart.";
  log(`${end} ${summaries.join(" | ")}`);
}

main()
  .catch((e) => {
    process.exitCode = 1;
    log(`Körningen stoppades: ${felText(e)}.`);
  })
  .finally(async () => {
    await cs2Prisma.$disconnect();
    await nbaPrisma.$disconnect();
  });
