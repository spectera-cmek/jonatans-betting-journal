/**
 * Råfiler och facit → csv/<sport>-<år-månad>.csv, med rättvist pris per linje.
 * Skriver bara under csv/ och matcher/uppskattning.json i arkivet.
 *
 *   npm run dataset:build                 # sparad uppskattning, bara månader med nytt
 *   npm run dataset:build -- --weekly     # räknar om uppskattningen och kostnadstabellen
 *   npm run dataset:build -- --publish    # som --weekly, och skriver tabellen till appens databas
 *   npm run dataset:build -- --force      # skriver även en uppskattning eller tabell med under hälften så många rader
 *
 * Slutkoder: 0 = klart. 1 = fel. 75 = csv var låst.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { acquireLock, archiveRoot, readJson, requireJson, writeJson, type FixtureRow, type RawMatch } from "../../lib/dataset/archive";
import { COMPETITIONS, type DsSport } from "../../lib/dataset/config";
import type { Facit } from "../../lib/dataset/facit";
import { felText, timeLeft, type Players } from "../../lib/dataset/fetch";
import { dropBroken, dropOutliers } from "../../lib/dataset/outliers";
import { calibrate, marketCosts, priceRow, type Calibration } from "../../lib/dataset/price";
import { allCloses, buildRows, mergeRaw, tooWide, toCsv, type LineRow, type PricedRow } from "../../lib/dataset/rows";
import { SKIPPED_EXIT } from "../../lib/localJobs";
import { publishCosts, refuseShrink, type MarketCostTable } from "../../lib/marketCost";
import type { OpMarket } from "../../lib/oddspapi";

const SPORTS: DsSport[] = ["football", "nba", "cs2"];

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const csvDir = inArchive("csv");

interface Match {
  sport: DsSport;
  id: string;
  raw: string[];
  facit: string | null;
  start: string;
}

interface Index {
  calibrationAt: string;
  months: Record<string, string>;
}

/* -------------------------------- underlag -------------------------------- */

function files(...parts: string[]): string[] {
  try {
    return readdirSync(inArchive(...parts)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** Matcher med råfil, äldst först. Matchlistorna ger starten, så råfilen bara öppnas när den saknas där. */
function listMatches(sport: DsSport): Match[] {
  const keys = [...COMPETITIONS.filter((c) => c.sport === sport).map((c) => c.key), "egen"];
  const starts = new Map(keys.flatMap((k) => readJson<FixtureRow[]>(inArchive("matcher", `${k}.json`)) ?? []).map((f) => [f.fixtureId, f.start]));
  const facit = new Set(files("facit", sport));
  const raw = new Map<string, string[]>();
  for (const name of files("ra", sport)) {
    if (!name.endsWith(".json.gz")) continue;
    const id = name.split(".")[0];
    raw.set(id, [...(raw.get(id) ?? []), inArchive("ra", sport, name)]);
  }
  return [...raw]
    .flatMap(([id, paths]) => {
      const start = starts.get(id) ?? readJson<RawMatch>(paths[0])?.fixture.start;
      if (!start) return [];
      return [{ sport, id, raw: paths, facit: facit.has(`${id}.json`) ? inArchive("facit", sport, `${id}.json`) : null, start }];
    })
    .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

const monthOf = (m: Match) => `${m.sport}-${m.start.slice(0, 7)}`;

/** Ändras när en match i månaden får en ny eller omskriven råfil eller facit. */
function signature(matches: Match[]): string {
  const paths = matches.flatMap((m) => (m.facit ? [...m.raw, m.facit] : m.raw));
  return `${paths.length}:${Math.round(paths.reduce((max, p) => Math.max(max, statSync(p).mtimeMs), 0))}`;
}

const catalog = new Map((readJson<OpMarket[]>(inArchive("matcher", "marknader.json")) ?? []).map((m) => [m.marketId, m]));
// Uppskattningen räknas bara på spelarlinjer och 1X2: resten behöver inte byggas i första varvet.
const fitCatalog = new Map([...catalog].filter(([, m]) => m.playerProp || (m.sportId === 10 && m.marketType === "1x2")));
/** Spelarnamnen per sport. Fylls innan något skrivs: utan dem försvinner spelarraderna tyst. */
const names = new Map<DsSport, Map<string, string>>();
const cs2Start = new Map(
  (readJson<{ fixtureId: string; startAt: string }[]>(inArchive("facit", "cs2-matcher.json")) ?? []).map((l) => [l.fixtureId, l.startAt]),
);

const unreadable = new Set<string>();
let peak = 0;
/** "<bolag> <marknad>" → källfel i de skrivna månaderna: hela marknaden i en match, och enskilda linjer. */
const outliers = new Map<string, number>();
const strays = new Map<string, number>();
const strayMatches = new Map<string, number>();
/** "<bolag> <marknad> <månad>" → matcher där handikappet hade fel tecken. */
const handicaps = new Map<string, number>();
/** "<bolag> <marknad>" → rader utan pris för att marginalen är för stor för att vara en marginal. */
const wide = new Map<string, number>();

function matchRows(
  m: Match,
  markets: Map<number, OpMarket>,
): { rows: LineRow[]; dropped: number; handicaps: string[]; outliers: string[]; strays: string[]; facit: boolean } {
  const raws = m.raw.flatMap((p) => {
    const raw = readJson<RawMatch>(p);
    if (!raw) unreadable.add(p);
    return raw ?? [];
  });
  if (!raws.length) return { rows: [], dropped: 0, handicaps: [], outliers: [], strays: [], facit: false };
  const facit = m.facit ? readJson<Facit>(m.facit) : null;
  const built = buildRows(mergeRaw(raws), markets, names.get(m.sport)!, facit, cs2Start.get(m.id) ?? null);
  const whole = dropBroken(built);
  const { rows, dropped, droppedLines } = dropOutliers(whole.rows);
  peak = Math.max(peak, process.memoryUsage().rss);
  return {
    rows,
    dropped: whole.dropped.length - whole.handicaps.length,
    handicaps: whole.handicaps,
    outliers: dropped,
    strays: droppedLines,
    facit: facit !== null,
  };
}

/* --------------------------------- skrivning ------------------------------ */

function replaceFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const count = { matches: 0, rows: 0, dropped: 0, measured: 0, estimated: 0, none: 0, belowOne: 0 };

function tally(r: PricedRow): void {
  count.rows++;
  count[r.kind ?? "none"]++;
  const all = allCloses(r);
  if (all && tooWide(all)) wide.set(`${r.book} ${r.row}`, (wide.get(`${r.book} ${r.row}`) ?? 0) + 1);
  const closes = r.sides.map((s) => s.close);
  if (r.sides.length > 1 && closes.every((c) => c !== null) && closes.reduce((s, c) => s + 1 / c!, 0) < 1 - 1e-9) count.belowOne++;
}

/** Skriver månadens CSV en match i taget och ger raderna från matcher med facit vidare. */
function* writeMonth(name: string, matches: Match[], calibration: Calibration): Generator<PricedRow> {
  const file = path.join(csvDir, `${name}.csv`);
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    const header = toCsv([]);
    writeSync(fd, header);
    for (const m of matches) {
      const built = matchRows(m, catalog);
      count.matches++;
      count.dropped += built.dropped;
      for (const key of built.handicaps) {
        const market = `${key.split(" ").slice(1).join(" ")} ${m.start.slice(0, 7)}`;
        handicaps.set(market, (handicaps.get(market) ?? 0) + 1);
      }
      for (const [keys, counts] of [[built.outliers, outliers], [built.strays, strays], [new Set(built.strays), strayMatches]] as const) {
        for (const key of keys) {
          const market = key.split(" ").slice(1, 3).join(" ");
          counts.set(market, (counts.get(market) ?? 0) + 1);
        }
      }
      const priced = built.rows.map((row) => priceRow(row, calibration));
      priced.forEach(tally);
      writeSync(fd, toCsv(priced).slice(header.length));
      if (built.facit) yield* priced;
    }
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

const decimal = (n: number) => String(n).replace(".", ",");

function writeCosts(table: MarketCostTable, force: boolean): void {
  const lines = table.rows.flatMap((r) =>
    Object.entries(r.cost).map(([book, c]) => [r.key, r.side ?? "", book, decimal(c.pct), c.n, c.moe === undefined ? "" : decimal(c.moe)].join(";")),
  );
  const file = path.join(csvDir, "kostnad.csv");
  let before = 0;
  try {
    before = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).length - 1;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  refuseShrink("kostnad.csv", before, lines.length, force);
  replaceFile(file, "\uFEFF" + ["marknad;sida;bolag;kostnad;linjer;felmarginal", ...lines].join("\r\n") + "\r\n");
  log(`\nKostnad i procent (linjer), räknad ${table.at}`);
  for (const r of table.rows) {
    const cost = Object.entries(r.cost).map(
      ([book, c]) => `${book} ${decimal(c.pct)}${c.moe === undefined ? "" : ` ±${decimal(c.moe)}`} (${c.n})`,
    );
    log(`${`${r.key} ${r.side ?? ""}`.padEnd(32)} ${cost.join("  ")}`);
  }
}

/* ----------------------------------- kör ---------------------------------- */

async function run(weekly: boolean, publish: boolean, force: boolean): Promise<void> {
  const started = Date.now();
  if (!catalog.size) throw new Error("marknadskatalogen saknas: kör dataset:fetch -- --lists");
  const matches = SPORTS.flatMap(listMatches);
  for (const sport of new Set(matches.map((m) => m.sport))) {
    const players = requireJson<Players>(inArchive("spelare", `${sport}.json`));
    names.set(sport, new Map(Object.entries(players).map(([id, p]) => [id, p.namn])));
  }
  const months = new Map<string, Match[]>();
  for (const m of matches) months.set(monthOf(m), [...(months.get(monthOf(m)) ?? []), m]);

  const calibrationFile = inArchive("matcher", "uppskattning.json");
  const stored = readJson<Calibration>(calibrationFile);
  const full = weekly || publish || stored?.v !== 1;

  let calibration = stored;
  if (full) {
    calibration = calibrate(
      (function* () {
        for (const m of matches) if (m.facit) yield* matchRows(m, fitCatalog).rows;
      })(),
      new Date().toISOString(),
    );
    refuseShrink("uppskattning.json", Object.keys(stored?.fits ?? {}).length, Object.keys(calibration.fits).length, force);
    writeJson(calibrationFile, calibration);
    const h = calibration.h2h!;
    log(`metodvalet: 1X2 i ${h.matches} matcher, power minus proportionell ${h.diff.toFixed(6)} ± standardfel ${h.se.toFixed(6)}`);
    log(`uppskattning: metod ${calibration.method}, ${Object.keys(calibration.fits).length} anpassningar (${timeLeft(Date.now() - started)})`);
    for (const [key, g] of Object.entries(calibration.gates)) {
      log(
        `  ${g.ok ? "godkänd" : "FALLER "} ${key.padEnd(38)} ${calibration.fits[key].n} linjer, prov ${g.matches} matcher: ` +
          `inne ${g.hits}, väntat ${g.expected.toFixed(0)}, fel ${g.errPct.toFixed(1)} % ±${g.marginPct.toFixed(1)}`,
      );
    }
  }

  const indexFile = path.join(csvDir, "index.json");
  const index = readJson<Index>(indexFile);
  const next: Index = { calibrationAt: calibration!.at, months: {} };
  const changed = [...months].sort(([a], [b]) => a.localeCompare(b)).filter(([name, list]) => {
    // Signaturen tas före läsningen: det som kommer in under tiden räknas nästa körning.
    next.months[name] = signature(list);
    return full || index?.calibrationAt !== calibration!.at || index.months[name] !== next.months[name];
  });

  const rows = (function* () {
    for (const [name, list] of changed) {
      yield* writeMonth(name, list, calibration!);
      log(`${name}: ${list.length} matcher`);
    }
  })();

  let table: MarketCostTable | null = null;
  if (full) table = marketCosts(rows, new Date().toISOString());
  else for (const _ of rows);
  writeJson(indexFile, next);
  if (table) writeCosts(table, force);

  if (publish && table) {
    const { prisma } = await import("../../lib/db");
    try {
      await publishCosts(prisma, table);
      log("kostnadstabellen publicerad");
    } finally {
      await prisma.$disconnect();
    }
  }

  const size = files("csv").reduce((n, f) => n + statSync(path.join(csvDir, f)).size, 0);
  for (const [market, n] of [...handicaps].sort()) log(`fel tecken på handikappet: ${market} i ${n} matcher`);
  for (const [market, n] of [...wide].sort()) log(`marginal över 25 %: ${market} ${n} rader`);
  for (const p of unreadable) log(`oläslig råfil: ${path.basename(p)}`);
  for (const [market, n] of [...outliers].sort((a, b) => b[1] - a[1])) log(`källfel: ${market} i ${n} fall`);
  for (const [market, n] of [...strays].sort((a, b) => b[1] - a[1])) log(`enskild linje: ${market} ${n} i ${strayMatches.get(market)} matcher`);
  log(
    `\n${changed.length} av ${months.size} månader skrivna: ${count.matches} matcher, ${count.rows} rader ` +
      `(${count.measured} uppmätta, ${count.estimated} uppskattade, ${count.none} utan pris). ` +
      `${count.dropped} trasiga linjegrupper kastade, ${[...outliers.values()].reduce((a, b) => a + b, 0)} marknader kastade ` +
      `som källfel, ${[...strays.values()].reduce((a, b) => a + b, 0)} enskilda linjer kastade, ${count.belowOne} rader med summa under 1.`,
  );
  log(
    `${timeLeft(Date.now() - started)} (${Math.round((Date.now() - started) / 1000)} s), ` +
      `minne högst ${Math.round(peak / 1e6)} MB, csv/ ${(size / 1e6).toFixed(0)} MB`,
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { weekly: { type: "boolean" }, publish: { type: "boolean" }, force: { type: "boolean" } } });
  mkdirSync(csvDir, { recursive: true });
  const release = acquireLock(csvDir);
  if (!release) {
    log("csv är låst av en annan körning");
    process.exitCode = SKIPPED_EXIT;
    return;
  }
  try {
    await run(values.weekly ?? false, values.publish ?? false, values.force ?? false);
  } finally {
    release();
  }
}

main().catch((e) => {
  console.error(felText(e));
  process.exitCode = 1;
});
