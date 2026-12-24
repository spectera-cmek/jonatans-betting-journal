// Filarkivet för odds och facit: sökvägar, läsa och skriva, prisserier och lås.

import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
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

// Windows nekar rename kort när ett annat program har målfilen öppen.
function renameRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(errorCode(e) ?? "")) throw e;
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
    writeFileSync(tmp, file.endsWith(".gz") ? gzipSync(json) : json);
    renameRetry(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function readJson<T>(file: string): T | null {
  try {
    const bytes = readFileSync(file);
    return JSON.parse((file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8")) as T;
  } catch {
    return null;
  }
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

function held(file: string): boolean {
  const lock = readJson<Lock>(file);
  return lock ? alive(lock.pid) : age(file) < LOCK_GRACE_MS;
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

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = readJson<Lock>(file);
    if (current?.pid === mine.pid && current.at === mine.at) rmSync(file, { force: true });
  };
}
