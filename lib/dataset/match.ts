// En match ur arkivet till prissatta rader. Samma kedja för dataset:build och priserna på egna spel.
// Läser bara.

import { readdirSync } from "node:fs";
import path from "node:path";
import type { OpMarket } from "../oddspapi";
import { optionalJson, readJson, requireJson, type FixtureRow, type RawMatch } from "./archive";
import { COMPETITIONS, type DsSport } from "./config";
import type { Facit } from "./facit";
import type { Players } from "./fetch";
import { dropBroken, dropOutliers } from "./outliers";
import { priceRow, type Calibration } from "./price";
import { buildRows, effectiveStart, mergeRaw, type LineRow, type PricedRow } from "./rows";

export interface ArchiveMatch {
  sport: DsSport;
  id: string;
  raw: string[];
  facit: string | null;
  start: string;
}

export interface MatchSources {
  catalog: Map<number, OpMarket>;
  /** Spelarnas namn per sport. */
  names: (sport: DsSport) => Map<string, string>;
  cs2Start: Map<string, string>;
}

export interface MatchRead {
  rows: PricedRow[];
  facit: Facit | null;
  /** Den tid priserna räknas mot, null utan läsbar råfil. */
  start: string | null;
  /** Källfelen som kastats: trasiga linjegrupper, handikapp med fel tecken, marknader och enskilda linjer. */
  dropped: number;
  handicaps: string[];
  outliers: string[];
  strays: string[];
  /** Raderna bakom dropped och handicaps, bara ihop med ticks. */
  broken: LineRow[];
  unreadable: string[];
}

export function files(root: string, ...parts: string[]): string[] {
  try {
    return readdirSync(path.join(root, ...parts)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Alla matcher i sportens listor, även de som inte är hämtade. */
export function readFixtures(root: string, sport: DsSport): FixtureRow[] {
  const keys = [...COMPETITIONS.filter((c) => c.sport === sport).map((c) => c.key), "egen"];
  const all = keys.flatMap((k) => optionalJson<FixtureRow[]>(path.join(root, "matcher", `${k}.json`)) ?? []);
  return [...new Map(all.filter((f) => f.sport === sport).map((f) => [f.fixtureId, f])).values()];
}

/** Matcher med råfil, äldst först. Matchlistorna ger starten, så råfilen bara öppnas när den saknas där. */
export function listMatches(root: string, sport: DsSport): ArchiveMatch[] {
  const starts = new Map(readFixtures(root, sport).map((f) => [f.fixtureId, f.start]));
  const facit = new Set(files(root, "facit", sport));
  const raw = new Map<string, string[]>();
  for (const name of files(root, "ra", sport)) {
    if (!name.endsWith(".json.gz")) continue;
    const id = name.split(".")[0];
    raw.set(id, [...(raw.get(id) ?? []), path.join(root, "ra", sport, name)]);
  }
  return [...raw]
    .flatMap(([id, paths]) => {
      const start = starts.get(id) ?? readJson<RawMatch>(paths[0])?.fixture.start;
      if (!start) return [];
      return [{ sport, id, raw: paths, facit: facit.has(`${id}.json`) ? path.join(root, "facit", sport, `${id}.json`) : null, start }];
    })
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

export function matchSources(root: string): MatchSources {
  const names = new Map<DsSport, Map<string, string>>();
  return {
    catalog: new Map((optionalJson<OpMarket[]>(path.join(root, "matcher", "marknader.json")) ?? []).map((m) => [m.marketId, m])),
    // Utan namn försvinner spelarraderna tyst: då ska det smälla.
    names: (sport) => {
      let map = names.get(sport);
      if (!map) {
        const players = requireJson<Players>(path.join(root, "spelare", `${sport}.json`));
        names.set(sport, (map = new Map(Object.entries(players).map(([id, p]) => [id, p.namn]))));
      }
      return map;
    },
    cs2Start: new Map(
      (optionalJson<{ fixtureId: string; startAt: string }[]>(path.join(root, "facit", "cs2-matcher.json")) ?? []).map((l) => [
        l.fixtureId,
        l.startAt,
      ]),
    ),
  };
}

/** Råfiler och facit → rader utan källfel, med rättvist pris ur uppskattningen. */
export function readMatch(
  sources: MatchSources,
  m: ArchiveMatch,
  calibration: Calibration | null,
  markets = sources.catalog,
  keepTicks = false,
): MatchRead {
  const unreadable: string[] = [];
  const raws = m.raw.flatMap((p) => {
    const raw = readJson<RawMatch>(p);
    if (!raw) unreadable.push(p);
    return raw ?? [];
  });
  const none: MatchRead = { rows: [], facit: null, start: null, dropped: 0, handicaps: [], outliers: [], strays: [], broken: [], unreadable };
  if (!raws.length) return none;
  const facit = m.facit ? readJson<Facit>(m.facit) : null;
  const merged = mergeRaw(raws);
  const cs2StartAt = sources.cs2Start.get(m.id) ?? null;
  const built = buildRows(merged, markets, sources.names(m.sport), facit, cs2StartAt, keepTicks);
  const whole = dropBroken(built);
  const kept = new Set(whole.rows);
  const { rows, dropped, droppedLines } = dropOutliers(whole.rows);
  return {
    rows: rows.map((row) => priceRow(row, calibration)),
    facit,
    start: new Date(effectiveStart(merged.fixture, facit, cs2StartAt)).toISOString(),
    dropped: whole.dropped.length - whole.handicaps.length,
    handicaps: whole.handicaps,
    outliers: dropped,
    strays: droppedLines,
    broken: keepTicks ? built.filter((r) => !kept.has(r)) : [],
    unreadable,
  };
}
