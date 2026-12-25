// Det dagliga jobbet: vilka tidsfönster som ska hämtas, vilka matcher som behålls, och vad som är dags.

import { existsSync, statfsSync } from "node:fs";
import path from "node:path";
import { SKIPPED_EXIT } from "../localJobs";
import type { OpFixture } from "../oddspapi";
import { mergeFixtures, type FixtureRow } from "./archive";
import { COMPETITIONS, SPORT_ID } from "./config";
import { SKIPPED_FILES_EXIT, toFixtureRow } from "./fetch";
import { linkFixture, type OwnBet } from "./link";
import { files } from "./match";
import { readLog } from "./writePrices";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
// /fixtures utan sport tar högst två dygn per anrop.
const WINDOW_MS = 47 * HOUR;
const MAX_WINDOWS = 5;
// En match som pågick vid förra körningen måste läsas igen för att räknas som spelad.
const LOOKBACK_MS = 12 * HOUR;

const GB = 1024 ** 3;
const MIN_FREE_GB = 2;

/** Ledigt på disken där mappen ligger. Finns mappen inte än räknas närmaste ovanför. */
export function freeBytes(dir: string): number {
  const parent = path.dirname(dir);
  if (!existsSync(dir) && parent !== dir) return freeBytes(parent);
  const disk = statfsSync(dir);
  return disk.bavail * disk.bsize;
}

/** Varför jobbet inte ska köras, eller null när det finns plats. */
export function diskProblem(free: number): string | null {
  if (free >= MIN_FREE_GB * GB) return null;
  const shown = (Math.floor((free / GB) * 10) / 10).toFixed(1).replace(".", ",");
  return `Dagsjobbet kördes inte: bara ${shown} GB ledigt på arkivets disk, minst ${MIN_FREE_GB} GB behövs. Frigör plats.`;
}

/** Fönstren för matchlistan, äldst först och utan glapp. Räcker fem inte till nu tas resten nästa körning. */
export function dailyWindows(lastUntil: Date, now: Date): { from: Date; to: Date }[] {
  const end = now.getTime();
  const windows: { from: Date; to: Date }[] = [];
  for (let from = Math.min(lastUntil.getTime(), end) - LOOKBACK_MS; from < end && windows.length < MAX_WINDOWS; ) {
    const to = Math.min(from + WINDOW_MS, end);
    windows.push({ from: new Date(from), to: new Date(to) });
    from = to;
  }
  return windows;
}

/** Hit är matchlistorna hämtade: matcher/senast.json, före första körningen den äldsta dagen i matcher/hamtat.json. */
export function lastUntil(latest: { until: string } | null, lists: Record<string, string> | null): Date {
  const text = latest?.until ?? Object.values(lists ?? {}).sort()[0];
  if (!text) throw new Error("inga matchlistor, kör dataset:fetch -- --lists först");
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) throw new Error("tiden i matcher/senast.json går inte att tolka");
  return at;
}

/**
 * Får dagsjobbet skriva priser? Bara när Jonatan har skrivit för hand efter den senaste ångringen,
 * vilken logg den än gällde. Jobbets egna loggar räcker inte. Kastar om en logg inte går att läsa.
 */
export function mayWritePrices(root: string): boolean {
  const logs = files(root, "skrivet")
    .filter((f) => f.endsWith(".json"))
    .map((f) => readLog(path.join(root, "skrivet", f)));
  const lastUndo = Math.max(...logs.map((l) => (l.undoneAt ? Date.parse(l.undoneAt) : -Infinity)));
  return logs.some((l) => l.by === "hand" && !l.undoneAt && l.items.length > 0 && Date.parse(l.at) > lastUndo);
}

export interface PartRun {
  name: string;
  /** null = processen dog. */
  code: number | null;
  /** Delens sista rad. */
  last: string;
  /** Bara matchlistan: slutet på fönstret. */
  until?: string;
}

/**
 * Jobbets slutkod, tiden till senast.json och vad som gick fel. Tiden följer bara matchlistan:
 * resten arbetar ur listorna på disk och tar igen sig nästa körning. Den går aldrig förbi ett
 * fönster som misslyckades.
 */
export function dayOutcome(parts: PartRun[]): { exitCode: number; until: string | null; problems: string[] } {
  const skipped = parts.filter((p) => p.code === SKIPPED_EXIT);
  const failed = parts.filter((p) => p.code !== 0 && p.code !== SKIPPED_EXIT && p.code !== SKIPPED_FILES_EXIT);
  const windows = parts.filter((p) => p.until !== undefined);
  const firstMiss = windows.findIndex((p) => p.code !== 0);
  const saved = firstMiss < 0 ? windows : windows.slice(0, firstMiss);
  const why = (list: PartRun[]) => list.map((p) => `${p.name} (${p.last || (p.code === null ? "ingen slutkod" : `slutkod ${p.code}`)})`).join("; ");
  return {
    exitCode: failed.length ? 1 : skipped.length ? SKIPPED_EXIT : 0,
    until: saved[saved.length - 1]?.until ?? null,
    problems: [...(failed.length ? [`Fel i ${why(failed)}`] : []), ...(skipped.length ? [`Hoppade över ${why(skipped)}`] : [])],
  };
}

/** Kostnadstabellen räknas om vid veckans första körning. Då hinner en missad måndag tas igen. */
export function weeklyDue(costAt: string | undefined, now: Date): boolean {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return !costAt || new Date(costAt) < monday;
}

/** Spelarnamnen förnyas vid månadens första körning. */
export function namesDue(fetchedAt: Date | null, now: Date): boolean {
  return !fetchedAt || fetchedAt.getMonth() !== now.getMonth() || fetchedAt.getFullYear() !== now.getFullYear();
}

/** Ett svar för alla sporter fördelat på listfilerna. Fotboll utanför tävlingarna blir "egen": kandidater som ska sållas med ownList. */
export function sortFixtures(found: OpFixture[], tournaments: Map<string, number>): Map<string, FixtureRow[]> {
  const lists = new Map<string, FixtureRow[]>();
  for (const f of found) {
    const known = COMPETITIONS.find(
      (c) => SPORT_ID[c.sport] === f.sportId && (c.sport === "cs2" || tournaments.get(c.key) === f.tournamentId),
    );
    if (!known && f.sportId !== SPORT_ID.football) continue;
    const key = known?.key ?? "egen";
    const row = toFixtureRow(f, known?.sport ?? "football", key);
    if (row) lists.set(key, [...(lists.get(key) ?? []), row]);
  }
  return lists;
}

/** Filen i matcher/ med fotboll i andra ligor. Ingen tävlingslista: den läses bara för att sållas mot egna spel. */
export const CANDIDATES = "kandidater";
const CANDIDATE_MS = 14 * DAY;
// linkFixture söker högst sju dygn framåt från spelet.
const BET_AHEAD_MS = 8 * DAY;

/**
 * Kandidaterna sparas i två veckor, så att ett spel som loggas dagar efter matchen hittar den.
 * Räknas från fönstrets slut: efter ett långt uppehåll hade nyss hämtade matcher annars gallrats direkt.
 */
export function keepCandidates(saved: FixtureRow[], fresh: FixtureRow[], windowEnd: Date): FixtureRow[] {
  return mergeFixtures(saved, fresh).filter((f) => Date.parse(f.start) >= windowEnd.getTime() - CANDIDATE_MS);
}

/**
 * Listan "egen": det som redan finns där, och kandidaterna som ett eget spel pekar på.
 * known är matcherna i tävlingarna: hör spelet dit räknas det inte här.
 */
export function ownList(bets: OwnBet[], known: FixtureRow[], saved: FixtureRow[], candidates: FixtureRow[]): FixtureRow[] {
  const listed = new Set(known.map((f) => f.fixtureId));
  const others = candidates.filter((f) => !listed.has(f.fixtureId));
  const ids = new Set(saved.map((f) => f.fixtureId));
  const oldest = others.reduce((min, f) => Math.min(min, Date.parse(f.start)), Infinity);
  const all = mergeFixtures([...known, ...saved], others);
  for (const b of bets) {
    // Spel från före kandidaterna prövas inte: varje prövning går igenom alla matcher.
    if ((b.eventAt ?? b.placedAt).getTime() < oldest - BET_AHEAD_MS) continue;
    const linked = linkFixture(b, all);
    if (linked.ok) ids.add(linked.fixture.fixtureId);
  }
  return mergeFixtures(saved, others.filter((f) => ids.has(f.fixtureId)));
}

/** Sista raden från price-bets, som det står i jobbets slutrad. */
export function pricedText(lastLine: string): string {
  const written = /^Skrev ((?:högst )?\d+) av/.exec(lastLine);
  if (written) return `${written[1]} spel fick pris`;
  const dry = /(\d+) spel skulle få pris/.exec(lastLine);
  return dry ? `${dry[1]} spel kan få pris (inget skrivet)` : "inga priser räknade";
}
