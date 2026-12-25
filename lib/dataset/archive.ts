// Filarkivet för odds och facit: sökvägar, läsa och skriva, prisserier och lås.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { MarketCostTable } from "../marketCost";
import type { OpHistoricalOdds } from "../oddspapi";
import type { DsSport } from "./config";

export type Tick = [ms: number, price: number, active: 0 | 1];
/** bolag → marknads-id → utfalls-id → spelar-id ("0" = ingen spelare) → prisserie */
export type RawBooks = Record<string, Record<string, Record<string, Record<string, Tick[]>>>>;

export interface FixtureRow {
  fixtureId: string;
  sport: DsSport;
  competition: string;
  homeId: number;
  home: string;
  awayId: number;
  away: string;
  start: string;
  startSource: "true" | "scheduled";
  statusId: number;
}

/** group -1 = inläst NBA-historik */
export interface RawMatch {
  v: 1;
  fixture: FixtureRow;
  group: number;
  fetchedAt: string;
  books: RawBooks;
}

export interface Miss {
  fixtureId: string;
  group: number;
  at: string;
  tries: number;
}

export function archiveRoot(): string {
  return process.env.ODDS_ARKIV || path.resolve(".cache", "odds");
}

const errorCode = (e: unknown) => (e as NodeJS.ErrnoException).code;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const isLocked = (e: unknown) => ["EPERM", "EBUSY", "EACCES"].includes(errorCode(e) ?? "");

// Windows nekar kort åtkomst när ett annat program har filen öppen.
function retry<T>(fn: () => T): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= 5 || !isLocked(e)) throw e;
      sleep(50 * attempt);
    }
  }
}

/** Skriver via en tmp-fil i samma mapp, så ett avbrott lämnar den gamla filen orörd. */
export function writeJson(file: string, data: unknown): void {
  const json = JSON.stringify(data);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    // flush: ett strömavbrott får inte lämna en omdöpt men tom fil.
    writeFileSync(tmp, file.endsWith(".gz") ? gzipSync(json) : json, { flush: true });
    retry(() => renameSync(tmp, file));
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Flyttar en färdig tmp-fil på plats. false när filen är öppen i Excel: då är den gamla kvar och tmp-filen borta. */
export function replaceCsv(tmp: string, file: string): boolean {
  try {
    retry(() => renameSync(tmp, file));
    return true;
  } catch (e) {
    if (isLocked(e)) return false;
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Skriver en CSV-fil. false när den är öppen, som replaceCsv. */
export function writeText(file: string, text: string): boolean {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { flush: true });
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return replaceCsv(tmp, file);
}

/** Tar bort tmp-filer som en avbruten körning lämnat i mappen. En som skrivs just nu får vara. */
export function removeTmp(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".tmp")) continue;
    const file = path.join(dir, name);
    const pid = Number(/\.(\d+)\.tmp$/.exec(name)?.[1]);
    if (!(alive(pid) && age(file) < LOCK_STALE_MS)) rmSync(file, { force: true });
  }
}

/** csv/index.json */
export interface CsvIndex {
  calibrationAt: string;
  /** Månad → signatur. En månad vars fil var öppen saknas, så att den skrivs nästa gång. */
  months: Record<string, string>;
  /** Tabellen bakom kostnad.csv. costOpen: filen var öppen och är inte skriven. */
  cost?: MarketCostTable;
  costOpen?: boolean;
}

/** Månader vars CSV ska byggas om, och månader som inte längre har några matcher. */
export function csvPlan(old: CsvIndex | null, now: CsvIndex, exists: (month: string) => boolean, full: boolean): { write: string[]; empty: string[] } {
  const all = full || old?.calibrationAt !== now.calibrationAt;
  return {
    write: Object.keys(now.months).filter((m) => all || old?.months[m] !== now.months[m] || !exists(m)).sort(),
    empty: Object.keys(old?.months ?? {}).filter((m) => !(m in now.months)).sort(),
  };
}

/** null om filen saknas eller är trasig. Går den inte att läsa kastas felet, så den inte skrivs över som tom. */
export function readJson<T>(file: string): T | null {
  let bytes: Buffer;
  try {
    bytes = retry(() => readFileSync(file));
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse((file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** Som readJson, men för en fil som måste finnas: annars kastas felet. */
export function requireJson<T>(file: string): T {
  const data = readJson<T>(file);
  if (data === null) throw new Error(`filen saknas eller går inte att tolka: ${path.basename(file)}`);
  return data;
}

/** Som requireJson, men null om filen inte finns. En trasig lista får inte läsas som tom och skrivas över. */
export function optionalJson<T>(file: string): T | null {
  return existsSync(file) ? requireJson<T>(file) : null;
}

export function rawFile(root: string, sport: DsSport, fixtureId: string, group: number): string {
  return path.join(root, "ra", sport, `${fixtureId}.${group}.json.gz`);
}

export function hasRaw(root: string, sport: DsSport, fixtureId: string, group: number): boolean {
  return readJson(rawFile(root, sport, fixtureId, group)) !== null;
}

/** Nyast vinner per match-id. */
export function mergeFixtures(old: FixtureRow[], fresh: FixtureRow[]): FixtureRow[] {
  return [...new Map([...old, ...fresh].map((f) => [f.fixtureId, f])).values()];
}

// Kör fn på varje värde och släpper nycklar som blir tomma.
function prune<T, U>(obj: Record<string, T> | undefined, fn: (value: T) => U | null): Record<string, U> | null {
  const out: Record<string, U> = {};
  for (const [key, value] of Object.entries(obj ?? {})) {
    const next = fn(value);
    if (next !== null) out[key] = next;
  }
  return Object.keys(out).length ? out : null;
}

/** Prisserierna före start, äldst först. Livepriser och trasiga rader kastas. */
export function trimToStart(h: OpHistoricalOdds, startMs: number): RawBooks {
  if (!Number.isFinite(startMs)) throw new Error(`Ogiltig starttid för ${h.fixtureId}`);
  const books = prune(h.bookmakers, (book) =>
    prune(book.markets, (market) =>
      prune(market.outcomes, (outcome) =>
        prune(outcome.players, (entries) => {
          const ticks: Tick[] = [];
          for (const e of entries ?? []) {
            const ms = Date.parse(e.createdAt);
            if (ms < startMs && Number.isFinite(e.price)) ticks.push([ms, e.price, e.active === false ? 0 : 1]);
          }
          return ticks.length ? ticks.sort((a, b) => a[0] - b[0]) : null;
        }),
      ),
    ),
  );
  return books ?? {};
}

interface Lock {
  pid: number;
  at: string;
}

// Så länge får en oläslig låsfil vara på väg att skrivas.
const LOCK_GRACE_MS = 10_000;
// Innehavaren förnyar låsfilens mtime. Gränsen är väl tilltagen: långt synkront arbete stoppar pulsen.
const HEARTBEAT_MS = 60_000;
const LOCK_STALE_MS = 30 * 60_000;

function createExclusive(file: string, lock: Lock): boolean {
  try {
    writeFileSync(file, JSON.stringify(lock), { flag: "wx" });
    return true;
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errorCode(e) === "EPERM";
  }
}

function age(file: string): number {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return Infinity;
  }
}

// pid:t räcker inte: Windows återanvänder dem, så ett kvarlämnat lås känns igen på gammal puls.
function held(file: string): boolean {
  const lock = readJson<Lock>(file);
  return lock ? alive(lock.pid) && age(file) < LOCK_STALE_MS : age(file) < LOCK_GRACE_MS;
}

function ownedBy(file: string, mine: Lock): boolean {
  const current = readJson<Lock>(file);
  return current?.pid === mine.pid && current.at === mine.at;
}

/** Ger en funktion som släpper låset, eller null om en annan körning lever. */
export function acquireLock(root: string, pid: number = process.pid): (() => void) | null {
  mkdirSync(root, { recursive: true });
  const file = path.join(root, "fetch.lock");
  const mine: Lock = { pid, at: new Date().toISOString() };

  if (!createExclusive(file, mine)) {
    if (held(file)) return null;
    // Bara en åt gången får ta över, annars kan två radera varandras nya lås.
    const guard = `${file}.takeover`;
    if (age(guard) > LOCK_GRACE_MS) rmSync(guard, { force: true });
    if (!createExclusive(guard, mine)) return null;
    try {
      if (held(file)) return null;
      rmSync(file, { force: true });
      if (!createExclusive(file, mine)) return null;
    } finally {
      rmSync(guard, { force: true });
    }
  }

  const heartbeat = setInterval(() => {
    try {
      const now = new Date();
      if (ownedBy(file, mine)) utimesSync(file, now, now);
    } catch {
      // Nästa puls försöker igen.
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    clearInterval(heartbeat);
    // Får inte kasta: släpps ofta i finally. Ett kvarlämnat lås tas över när processen är död.
    try {
      if (ownedBy(file, mine)) rmSync(file, { force: true });
    } catch {}
  };
}
