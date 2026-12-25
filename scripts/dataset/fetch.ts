/**
 * Hämtar odds till arkivet (ODDS_ARKIV, annars .cache/odds). Går att avbryta
 * och starta om när som helst: det som finns på disk hämtas inte igen.
 *
 *   npm run dataset:fetch -- --lists          # matchlistor, spelarnamn, marknader (debiterade anrop)
 *   npm run dataset:fetch                     # prishistorik (gratis)
 *   npm run dataset:fetch -- --import-nba <mapp>   # gammal NBA-historik, mappen läses bara
 *   --fonster <från>/<till>   # dagsjobbet: matcher i alla sporter, ett debiterat anrop
 *   --namn                    # dagsjobbet: spelarnamn och marknader som inte hämtats den här månaden
 *   flaggor: --dry  --max N (filer)  --sport football|nba|cs2  --user namn
 *
 * Slutkoder: 0 = allt i planen gick igenom. 1 = körningen stoppades (fem fel i
 * rad, taket eller ett oväntat fel) eller CS2-databasen svarade inte. 3 = historiken
 * gick till slutet men filer hoppades över av fel, en omstart tar dem. 75 = arkivet
 * var låst, eller för få anrop kvar.
 *
 * Läser speljournalen och CS2-databasen, skriver aldrig till någon av dem.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
// Nodes standard (250 ms per adress) ger ETIMEDOUT på långsamma nät — ge varje adress 3 s.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { cs2Prisma, hasCs2Db } from "../../lib/cs2Db";
import {
  acquireLock,
  archiveRoot,
  hasRaw,
  mergeFixtures,
  optionalJson,
  rawFile,
  readJson,
  trimToStart,
  writeJson,
  type FixtureRow,
  type Miss,
  type RawMatch,
} from "../../lib/dataset/archive";
import { COMPETITIONS, FAIR_ORDER, MAX_BILLED_PER_RUN, SPORT_ID, type Competition, type DsSport } from "../../lib/dataset/config";
import { CANDIDATES, keepCandidates, namesDue, ownList, sortFixtures } from "../../lib/dataset/daily";
import {
  billingStop,
  felText,
  fixtureList,
  historyExit,
  listWindows,
  marketList,
  pairCs2,
  parseHistory,
  parsePlayers,
  planFetch,
  playerList,
  runFetch,
  toFixtureRow,
  tournamentList,
  windowFixtures,
  type FetchJob,
  type Players,
} from "../../lib/dataset/fetch";
import { isTrueSingle, linkFixture, type OwnBet } from "../../lib/dataset/link";
import { prisma } from "../../lib/db";
import { SKIPPED_EXIT } from "../../lib/localJobs";
import {
  getFixtures,
  getHistoricalOdds,
  getMarkets,
  getTournaments,
  hasOddspapiKey,
  oddspapiCallsThisRun,
  oddspapiGet,
  oddspapiRetry,
  OddspapiError,
  quotaLeft,
  type OpMarket,
  type OpTournament,
} from "../../lib/oddspapi";

const MONTH_MS = 30 * 86400_000;
const SPORTS: DsSport[] = ["football", "nba", "cs2"];
const CS2_FROM = new Date("2026-08-01T00:00:00Z");
const CS2_MAX_HOURS = 12;

const log = (s: string) => console.log(s);
const today = () => new Date().toISOString().slice(0, 10);

const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const listFile = (key: string) => inArchive("matcher", `${key}.json`);
const readList = (key: string) => optionalJson<FixtureRow[]>(listFile(key)) ?? [];

/** Kvoten eller taket säger stopp: inte ett fel att försöka igen på. */
class Stop extends Error {
  constructor(
    reason: string,
    readonly exitCode: number,
  ) {
    super(reason);
  }
}

async function quotaText(): Promise<string> {
  const q = await quotaLeft();
  return q ? `${q.limit - q.used}` : "okänt antal";
}

async function billed<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  return oddspapiRetry(
    async () => {
      const stop = billingStop(oddspapiCallsThisRun(), await quotaLeft());
      if (stop) throw new Stop(stop.reason, stop.exitCode);
      return fn().catch((e) => {
        last = e;
        throw e;
      });
    },
    3,
    () => log(`försöker igen (${felText(last)})`),
  );
}

const loadCompetitions = () => COMPETITIONS.flatMap((c) => readList(c.key));

function fetchedAt(file: string): Date | null {
  try {
    return statSync(file).mtime;
  } catch {
    return null;
  }
}

/** Är det som hämtades då för gammalt? null = aldrig hämtat. */
type Due = (fetched: Date | null) => boolean;
const overMonth: Due = (at) => Date.now() - (at?.getTime() ?? 0) > MONTH_MS;
const newMonth: Due = (at) => namesDue(at, new Date());

const rawPlayers = (sport: DsSport) => inArchive("spelare", `${sport}.ra.json.gz`);
const playerNames = (sport: DsSport) => inArchive("spelare", `${sport}.json`);
const catalogFile = inArchive("matcher", "marknader.json");

/* ------------------------------- listor ----------------------------------- */

/** Europa League och Nations League har inget fast id i config. */
function findTournament(list: OpTournament[], key: string): number | null {
  const wanted = new RegExp(`^(uefa )?${key.replace("-", " ")}$`, "i");
  let hits = list.filter((t) => wanted.test(t.tournamentName.trim()) && !/women/i.test(t.categoryName));
  if (hits.length > 1) hits = hits.filter((t) => /europe|international/i.test(t.categoryName));
  if (hits.length === 1) return hits[0].tournamentId;
  const seen = hits.map((t) => `${t.tournamentId} ${t.categoryName} / ${t.tournamentName}`).join("; ");
  log(`${key}: hittar inte turneringen entydigt${seen ? ` (${seen})` : ""}, hoppar över`);
  return null;
}

async function tournamentId(c: Competition): Promise<number | null> {
  if (c.tournamentId !== null) return c.tournamentId;
  const file = inArchive("matcher", "turneringar.json");
  let list = optionalJson<OpTournament[]>(file);
  if (!list?.length) {
    list = tournamentList(await billed(() => getTournaments(SPORT_ID.football)));
    writeJson(file, list);
  }
  return findTournament(list, c.key);
}

async function fetchList(c: Competition): Promise<void> {
  const stateFile = inArchive("matcher", "hamtat.json");
  const state = optionalJson<Record<string, string>>(stateFile) ?? {};
  let rows = optionalJson<FixtureRow[]>(listFile(c.key));
  const windows = listWindows(c, rows ? (state[c.key] ?? null) : null, new Date());
  if (!windows.length) return;

  let id: number | null = null;
  if (c.sport !== "cs2") {
    id = await tournamentId(c);
    if (id === null) return;
  }
  for (const w of windows) {
    const params = id === null ? { sportId: SPORT_ID[c.sport], ...w } : { tournamentId: id, ...w };
    let found: ReturnType<typeof fixtureList> = [];
    try {
      found = fixtureList(await billed(() => getFixtures(params)));
    } catch (e) {
      // Tomt fönster svarar 404.
      if (!(e instanceof OddspapiError && e.statusCode === 404)) throw e;
    }
    const fresh = found.flatMap((f) => toFixtureRow(f, c.sport, c.key) ?? []);
    rows = mergeFixtures(rows ?? [], fresh);
    writeJson(listFile(c.key), rows);
    state[c.key] = w.to < today() ? w.to : today();
    writeJson(stateFile, state);
    log(`${c.key} ${w.from} till ${w.to}: ${found.length} matcher, ${fresh.length} med lagnamn, ${fresh.filter((f) => f.statusId === 2).length} spelade`);
  }
}

async function fetchPlayers(sport: DsSport, due: Due = overMonth): Promise<void> {
  const rawPath = rawPlayers(sport);
  let response = due(fetchedAt(rawPath)) ? null : readJson<unknown>(rawPath);
  if (!Object.keys(parsePlayers(response)).length) {
    response = await billed(() => oddspapiGet<unknown>("/players", { sportId: SPORT_ID[sport] }));
    playerList(response);
    // Råsvaret sparas så att en ändring i tolkningen inte kostar ett anrop till.
    writeJson(rawPath, response);
  }
  const file = playerNames(sport);
  const players: Players = { ...(optionalJson<Players>(file) ?? {}), ...playerList(response) };
  writeJson(file, players);
  // Namnfilen skrivs sist och får råsvarets tid: den visar när namnen verkligen hämtades.
  const at = fetchedAt(rawPath);
  if (at) utimesSync(file, at, at);
  log(`spelare ${sport}: ${Object.keys(players).length} namn`);
}

async function fetchCatalog(): Promise<void> {
  const before = optionalJson<OpMarket[]>(catalogFile)?.length ?? 0;
  const markets = marketList(await billed(() => getMarkets()), before);
  writeJson(catalogFile, markets);
  log(`marknadskatalog: ${markets.length} marknader`);
}

async function fetchLists(sports: DsSport[], dry: boolean): Promise<void> {
  const competitions = COMPETITIONS.filter((c) => sports.includes(c.sport));

  if (dry) {
    const state = optionalJson<Record<string, string>>(inArchive("matcher", "hamtat.json")) ?? {};
    let calls = 0;
    for (const c of competitions) {
      const n = listWindows(c, readJson(listFile(c.key)) ? (state[c.key] ?? null) : null, new Date()).length;
      log(`${c.key}: ${n} anrop`);
      calls += n;
    }
    const extra = [
      competitions.some((c) => c.sport === "football" && c.tournamentId === null) && !readJson(inArchive("matcher", "turneringar.json"))
        ? "turneringar"
        : null,
      ...sports.filter((s) => overMonth(fetchedAt(rawPlayers(s)))).map((s) => `spelare ${s}`),
      overMonth(fetchedAt(catalogFile)) ? "marknadskatalog" : null,
    ].filter((x): x is string => x !== null);
    for (const x of extra) log(`${x}: 1 anrop`);
    log(`Torrkörning: ${calls + extra.length} debiterade anrop (tak ${MAX_BILLED_PER_RUN}), ${await quotaText()} anrop kvar.`);
    return;
  }

  for (const c of competitions) await fetchList(c);
  for (const sport of sports) await fetchPlayers(sport);
  if (overMonth(fetchedAt(catalogFile))) await fetchCatalog();
  const fixtures = [...loadCompetitions(), ...readList("egen")];
  if (sports.includes("cs2")) await cs2Ids(fixtures, true);
  if (cs2Down) process.exitCode = 1;
  const perSport = sports.map((s) => `${s} ${fixtures.filter((f) => f.sport === s && f.statusId === 2).length}`).join(", ");
  log(`${cs2Down}Klart: spelade matcher i listorna: ${perSport}. ${oddspapiCallsThisRun()} debiterade anrop, ${await quotaText()} anrop kvar.`);
}

/* -------------------------------- dagsjobbet ------------------------------ */

function parseWindow(text: string): { from: string; to: string } {
  const [from, to] = text.split("/");
  if (!(Date.parse(from) < Date.parse(to))) throw new Error("--fonster ska vara <från>/<till>");
  return { from, to };
}

/** Alla sporter i samma svar. Fotboll i andra ligor sparas som kandidater: historiken väljer dem som har ett eget spel. */
async function fetchWindow(w: { from: string; to: string }): Promise<void> {
  const tournaments = new Map<string, number>();
  for (const c of COMPETITIONS) {
    const id = c.sport === "cs2" ? null : await tournamentId(c);
    if (id !== null) tournaments.set(c.key, id);
  }
  const response = await billed(() => getFixtures(w)).catch((e) => {
    if (e instanceof OddspapiError && e.statusCode === 404) return null;
    throw e;
  });
  const found = windowFixtures(response);
  const lists = sortFixtures(found, tournaments);
  const candidates = lists.get("egen") ?? [];
  lists.delete("egen");
  // Alla listor läses innan någon skrivs: en trasig fil ska stoppa innan något är sparat.
  const merged = [...lists].map(([key, rows]) => [key, mergeFixtures(readList(key), rows)] as const);
  const kept = keepCandidates(readList(CANDIDATES), candidates, new Date(w.to));
  for (const [key, rows] of [...merged, [CANDIDATES, kept] as const]) writeJson(listFile(key), rows);
  const counts = [...lists].map(([key, rows]) => `${key} ${rows.length}`);
  log(
    `Klart: ${w.from} till ${w.to}, ${found.length} matcher: ${[...counts, `andra ligor ${candidates.length} (${kept.length} sparade)`].join(", ")}. ` +
      `${oddspapiCallsThisRun()} debiterade anrop, ${await quotaText()} anrop kvar.`,
  );
}

async function renewNames(): Promise<void> {
  for (const sport of SPORTS) if (newMonth(fetchedAt(playerNames(sport)))) await fetchPlayers(sport, newMonth);
  if (newMonth(fetchedAt(catalogFile))) await fetchCatalog();
  log(`Klart: spelarnamn och marknader är från den här månaden. ${oddspapiCallsThisRun()} debiterade anrop.`);
}

/* ------------------------------- databaser -------------------------------- */

/** Satt när CS2-databasen inte svarade: resten går vidare, men körningen slutar med 1. Står först i slutraden. */
let cs2Down = "";

/** Vilka CS2-matcher i arkivet som finns i CS2-databasen. Svarar den inte gäller de sparade. */
async function cs2Ids(fixtures: FixtureRow[], write: boolean): Promise<Set<string>> {
  const file = inArchive("facit", "cs2-matcher.json");
  const saved = () => new Set((optionalJson<{ fixtureId: string }[]>(file) ?? []).map((m) => m.fixtureId));
  if (!hasCs2Db()) {
    log("CS2_DATABASE_URL saknas, använder sparade CS2-matcher");
    return saved();
  }
  const read = cs2Prisma.cs2Match.findMany({
    where: { startAt: { gte: CS2_FROM } },
    select: { id: true, startAt: true, team1Name: true, team2Name: true, status: true },
  });
  const rows = await read.catch((e: unknown) => {
    cs2Down = `CS2-databasen svarade inte (${felText(e)}), de sparade CS2-matcherna används. `;
    return null;
  });
  if (!rows) {
    log(cs2Down);
    return saved();
  }
  const byId = new Map(rows.map((m) => [String(m.id), m]));
  const events = rows.map((m) => ({ id: String(m.id), start: m.startAt.toISOString(), home: m.team1Name, away: m.team2Name }));
  const paired = pairCs2(fixtures, events, CS2_MAX_HOURS).map(({ fixtureId, swapped, id }) => ({
    fixtureId,
    swapped,
    ...byId.get(id)!,
  }));
  if (write) writeJson(file, paired);
  log(`CS2-databasen: ${rows.length} matcher, ${paired.length} parade med arkivet`);
  return new Set(paired.map((m) => m.fixtureId));
}

async function ownSingles(username: string): Promise<OwnBet[]> {
  const user = await prisma.user.findFirstOrThrow({ where: { username }, select: { id: true } });
  const bets = await prisma.bet.findMany({
    where: { userId: user.id, placedAt: { gte: new Date("2026-01-01T00:00:00Z") }, betType: "single" },
    select: {
      id: true,
      sport: true,
      league: true,
      event: true,
      homeTeam: true,
      awayTeam: true,
      eventAt: true,
      placedAt: true,
      market: true,
      marketCategory: true,
      marketScope: true,
      selection: true,
      selectionSide: true,
      line: true,
      betType: true,
      eventKind: true,
      odds: true,
      closingOdds: true,
      boosted: true,
      legs: true,
      bookmaker: true,
    },
  });
  return bets.filter(isTrueSingle);
}

function ownFixtureIds(singles: OwnBet[], fixtures: FixtureRow[]): Set<string> {
  const ids = singles.flatMap((b) => {
    const linked = linkFixture(b, fixtures);
    return linked.ok ? [linked.fixture.fixtureId] : [];
  });
  log(`egna singlar: ${singles.length}, ${ids.length} hittade i arkivet (${new Set(ids).size} matcher)`);
  return new Set(ids);
}

/* ------------------------------- historik --------------------------------- */

const matchCount = (jobs: FetchJob[]) => new Set(jobs.map((j) => j.fixture.fixtureId)).size;

async function fetchHistory(sports: DsSport[], username: string, max: number, dry: boolean): Promise<void> {
  const known = loadCompetitions();
  if (!known.length) throw new Error("inga matchlistor, kör --lists först");
  const bets = await ownSingles(username);
  const saved = readList("egen");
  const others = ownList(bets, known, saved, readList(CANDIDATES));
  if (!dry && others.length) writeJson(listFile("egen"), others);
  if (others.length > saved.length) log(`andra ligor: ${others.length - saved.length} nya matcher med eget spel`);
  const fixtures = [...known, ...others];
  const ownIds = ownFixtureIds(bets, fixtures);
  const cs2 = sports.includes("cs2") ? await cs2Ids(fixtures, !dry) : new Set<string>();
  const unibet = optionalJson<Record<string, string[]>>(inArchive("matcher", "nba-historik.json")) ?? {};
  const missFile = inArchive("matcher", "missar.json");
  const misses = optionalJson<Miss[]>(missFile) ?? [];

  const plan = planFetch({
    fixtures,
    ownIds,
    cs2Ids: cs2,
    has: (f, group) => hasRaw(root, f.sport, f.fixtureId, group),
    hasUnibet: (f) => unibet[f.fixtureId]?.includes("unibet.se") ?? false,
    misses,
    now: new Date(),
  }).filter((j) => sports.includes(j.fixture.sport));

  for (const sport of sports) {
    const jobs = plan.filter((j) => j.fixture.sport === sport);
    log(`plan ${sport}: ${matchCount(jobs)} matcher (${matchCount(jobs.filter((j) => j.own))} med eget spel), ${jobs.length} filer`);
  }
  log(`plan totalt: ${matchCount(plan)} matcher (${matchCount(plan.filter((j) => j.own))} med eget spel), ${plan.length} filer`);
  if (dry) {
    log(`Torrkörning: ${Math.min(max, plan.length)} gratis anrop mot /historical-odds, 0 debiterade, ${await quotaText()} anrop kvar.`);
    return;
  }

  const stored = new Set<string>();
  const batch = plan.slice(0, max);
  const r = await runFetch(batch, {
    get: (id, books) => getHistoricalOdds(id, books),
    save: (j, books) => {
      const raw: RawMatch = { v: 1, fixture: j.fixture, group: j.group, fetchedAt: new Date().toISOString(), books };
      writeJson(rawFile(root, j.fixture.sport, j.fixture.fixtureId, j.group), raw);
      stored.add(j.fixture.fixtureId);
    },
    miss: (j) => {
      const at = new Date().toISOString();
      const old = misses.find((m) => m.fixtureId === j.fixture.fixtureId && m.group === j.group);
      if (old) Object.assign(old, { at, tries: old.tries + 1 });
      else misses.push({ fixtureId: j.fixture.fixtureId, group: j.group, at, tries: 1 });
      writeJson(missFile, misses);
    },
    log,
  });
  const skipped = batch.length - r.saved - r.missing;
  process.exitCode = historyExit({ stopped: r.stopped, skipped, cs2Down: !!cs2Down });
  log(
    `${cs2Down}${r.stopped ? `Stoppad (${r.stopped})` : "Klart"}: ${stored.size} matcher sparade (${r.saved} filer), ${r.missing} saknas, ` +
      (r.stopped ? "" : `${skipped} hoppades över av fel, `) +
      `${oddspapiCallsThisRun()} debiterade anrop, ${await quotaText()} anrop kvar.`,
  );
}

/* ------------------------------ gammal NBA -------------------------------- */

/** Originalen öppnas bara för läsning, en i taget (upp till 139 MB styck). */
async function importNba(dir: string, max: number, dry: boolean): Promise<void> {
  const byId = new Map(readList("nba").map((f) => [f.fixtureId, f]));
  if (!byId.size) throw new Error("ingen NBA-lista, kör --lists först");
  const indexFile = inArchive("matcher", "nba-historik.json");
  const index = optionalJson<Record<string, string[]>>(indexFile) ?? {};

  const files = readdirSync(dir).filter((n) => n.endsWith(".json"));
  const ids = files.map((n) => n.slice(0, -".json".length));
  const todo = ids.filter((id) => byId.has(id) && !index[id]);
  const known = ids.filter((id) => index[id]).length;
  const outside = ids.filter((id) => !byId.has(id) && !index[id]).length;
  log(`${files.length} filer: ${todo.length} att läsa in, ${known} redan inlästa, ${outside} utanför listan`);
  if (dry) return;

  const batch = todo.slice(0, max);
  const startedAt = Date.now();
  let saved = 0;
  let empty = 0;
  let broken = 0;
  for (const [i, id] of batch.entries()) {
    const fixture = byId.get(id)!;
    const parsed = parseHistory(readFileSync(path.join(dir, `${id}.json`), "utf8"), id);
    if (parsed.kind === "broken") {
      // Markeras inte som inläst: filen kan lagas och läsas in senare.
      log(`${id}: trasig fil, hoppar över`);
      broken++;
      continue;
    }
    const all = parsed.kind === "ok" ? parsed.history.bookmakers : {};
    const bookmakers = Object.fromEntries(Object.entries(all).filter(([book]) => FAIR_ORDER.includes(book)));
    const books = trimToStart({ fixtureId: id, bookmakers }, Date.parse(fixture.start));
    if (Object.keys(books).length) {
      const raw: RawMatch = { v: 1, fixture, group: -1, fetchedAt: new Date().toISOString(), books };
      writeJson(rawFile(root, "nba", id, -1), raw);
      saved++;
    } else empty++;
    // Indexet sist: avbryts körningen däremellan läses filen in igen.
    index[id] = Object.keys(books);
    writeJson(indexFile, index);
    if ((i + 1) % 25 === 0) {
      const left = Math.round(((Date.now() - startedAt) / (i + 1)) * (batch.length - i - 1) / 60_000);
      log(`${i + 1}/${batch.length} filer, ca ${left} min kvar`);
    }
  }
  log(`Klart: ${saved} NBA-matcher inlästa, ${empty} utan priser, ${broken} trasiga, ${known} redan inlästa, ${outside} utanför listan, 0 debiterade anrop.`);
}

/* --------------------------------- start ---------------------------------- */

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      lists: { type: "boolean" },
      dry: { type: "boolean" },
      max: { type: "string" },
      sport: { type: "string" },
      user: { type: "string", default: "jonatan" },
      "import-nba": { type: "string" },
      fonster: { type: "string" },
      namn: { type: "boolean" },
    },
  });
  const max = values.max === undefined ? Infinity : Number(values.max);
  if (!(max >= 0)) throw new Error("--max ska vara ett tal");
  if (values.sport && !SPORTS.includes(values.sport as DsSport)) throw new Error(`--sport ska vara ${SPORTS.join(", ")}`);
  const sports = values.sport ? [values.sport as DsSport] : SPORTS;
  const dry = !!values.dry;
  const dir = values["import-nba"];
  const window = values.fonster === undefined ? null : parseWindow(values.fonster);
  if (dry && (window || values.namn)) throw new Error("--dry går inte att kombinera med --fonster eller --namn");
  if (!dir && !dry && !hasOddspapiKey()) throw new Error("ODDSPAPI_KEY saknas");

  const release = dry ? null : acquireLock(root);
  if (!dry && !release) {
    log("Hoppar över: en annan körning har arkivet låst.");
    process.exitCode = SKIPPED_EXIT;
    return;
  }
  try {
    if (dir) await importNba(dir, max, dry);
    else if (window) await fetchWindow(window);
    else if (values.namn) await renewNames();
    else if (values.lists) await fetchLists(sports, dry);
    else await fetchHistory(sports, values.user!, max, dry);
  } finally {
    release?.();
  }
}

main()
  .catch(async (e) => {
    const quotaOut = e instanceof OddspapiError && e.quotaExceeded;
    process.exitCode = e instanceof Stop ? e.exitCode : quotaOut ? SKIPPED_EXIT : 1;
    if (e instanceof Stop) log(`Stoppad: ${e.message}. ${oddspapiCallsThisRun()} debiterade anrop, ${await quotaText()} anrop kvar.`);
    else log(`Körningen stoppades: ${felText(e)}. ${oddspapiCallsThisRun()} debiterade anrop.`);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await cs2Prisma.$disconnect();
  });
