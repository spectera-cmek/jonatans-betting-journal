/**
 * Råfiler och facit → csv/<sport>-<år-månad>.csv, med rättvist pris per linje.
 * Skriver bara under csv/ och matcher/uppskattning.json i arkivet. En CSV som är öppen i
 * Excel hoppas över och skrivs nästa gång. En borttagen CSV byggs om.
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
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { acquireLock, archiveRoot, csvPlan, readJson, removeTmp, replaceCsv, writeJson, writeText, type CsvIndex } from "../../lib/dataset/archive";
import type { DsSport } from "../../lib/dataset/config";
import { felText, timeLeft } from "../../lib/dataset/fetch";
import { files, listMatches, matchSources, readMatch, type ArchiveMatch as Match } from "../../lib/dataset/match";
import { calibrate, marketCosts, type Calibration } from "../../lib/dataset/price";
import { allCloses, tooWide, toCsv, type PricedRow } from "../../lib/dataset/rows";
import { SKIPPED_EXIT } from "../../lib/localJobs";
import { publishCosts, refuseShrink, type MarketCostTable } from "../../lib/marketCost";
import type { OpMarket } from "../../lib/oddspapi";

const SPORTS: DsSport[] = ["football", "nba", "cs2"];

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const csvDir = inArchive("csv");
const csvFile = (name: string) => path.join(csvDir, `${name}.csv`);
const costFile = csvFile("kostnad");

/* -------------------------------- underlag -------------------------------- */

const monthOf = (m: Match) => `${m.sport}-${m.start.slice(0, 7)}`;

/** Ändras när en match i månaden får en ny eller omskriven råfil eller facit. */
function signature(matches: Match[]): string {
  const paths = matches.flatMap((m) => (m.facit ? [...m.raw, m.facit] : m.raw));
  return `${paths.length}:${Math.round(paths.reduce((max, p) => Math.max(max, statSync(p).mtimeMs), 0))}`;
}

const sources = matchSources(root);
const catalog = sources.catalog;
// Uppskattningen räknas bara på spelarlinjer och 1X2: resten behöver inte byggas i första varvet.
const fitCatalog = new Map([...catalog].filter(([, m]) => m.playerProp || (m.sportId === 10 && m.marketType === "1x2")));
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

function matchRows(m: Match, calibration: Calibration | null, markets = catalog) {
  const read = readMatch(sources, m, calibration, markets);
  for (const p of read.unreadable) unreadable.add(p);
  peak = Math.max(peak, process.memoryUsage().rss);
  return read;
}

/* --------------------------------- skrivning ------------------------------ */

/** Säger till när filen var öppen, och ger tillbaka om den skrevs. */
function placed(name: string, ok: boolean): boolean {
  if (!ok) log(`csv/${name}.csv är öppen i ett annat program: den skrivs nästa gång`);
  return ok;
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

/** Skriver månadens CSV en match i taget och ger raderna från matcher med facit vidare. Returnerar false när filen var öppen. */
function* writeMonth(name: string, matches: Match[], calibration: Calibration): Generator<PricedRow, boolean> {
  const tmp = `${csvFile(name)}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  let done = false;
  try {
    const header = toCsv([]);
    writeSync(fd, header);
    for (const m of matches) {
      const built = matchRows(m, calibration);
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
      built.rows.forEach(tally);
      writeSync(fd, toCsv(built.rows).slice(header.length));
      if (built.facit) yield* built.rows;
    }
    fsyncSync(fd);
    done = true;
  } finally {
    closeSync(fd);
    if (!done) rmSync(tmp, { force: true });
  }
  return placed(name, replaceCsv(tmp, csvFile(name)));
}

const decimal = (n: number) => String(n).replace(".", ",");

function costLines(table: MarketCostTable): string[] {
  return table.rows.flatMap((r) =>
    Object.entries(r.cost).map(([book, c]) => [r.key, r.side ?? "", book, decimal(c.pct), c.n, c.moe === undefined ? "" : decimal(c.moe)].join(";")),
  );
}

function writeCosts(table: MarketCostTable): boolean {
  const text = "\uFEFF" + ["marknad;sida;bolag;kostnad;linjer;felmarginal", ...costLines(table)].join("\r\n") + "\r\n";
  return placed("kostnad", writeText(costFile, text));
}

function printCosts(table: MarketCostTable): void {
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
  const matches = SPORTS.flatMap((sport) => listMatches(root, sport));
  // Namnen läses innan något skrivs: saknas en fil ska körningen stanna här.
  for (const sport of new Set(matches.map((m) => m.sport))) sources.names(sport);
  const months = new Map<string, Match[]>();
  for (const m of matches) months.set(monthOf(m), [...(months.get(monthOf(m)) ?? []), m]);

  const calibrationFile = inArchive("matcher", "uppskattning.json");
  const stored = readJson<Calibration>(calibrationFile);
  const full = weekly || publish || stored?.v !== 1;

  let calibration = stored;
  if (full) {
    calibration = calibrate(
      (function* () {
        for (const m of matches) if (m.facit) yield* matchRows(m, null, fitCatalog).rows;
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
  const index = readJson<CsvIndex>(indexFile);
  // Signaturen tas före läsningen: det som kommer in under tiden räknas nästa körning.
  const next: CsvIndex = { calibrationAt: calibration!.at, months: Object.fromEntries([...months].map(([name, list]) => [name, signature(list)])) };
  const plan = csvPlan(index, next, (name) => existsSync(csvFile(name)), full);
  let written = 0;

  const rows = (function* () {
    for (const name of plan.write) {
      const list = months.get(name)!;
      if (yield* writeMonth(name, list, calibration!)) {
        written++;
        log(`${name}: ${list.length} matcher`);
      } else delete next.months[name];
    }
  })();

  let table: MarketCostTable | null = null;
  if (full) table = marketCosts(rows, new Date().toISOString());
  else for (const _ of rows);
  for (const name of plan.empty) {
    if (placed(name, writeText(csvFile(name), toCsv([])))) log(`${name}: inga matcher kvar`);
    else next.months[name] = "";
  }
  if (table && index?.cost) refuseShrink("kostnad.csv", costLines(index.cost).length, costLines(table).length, force);
  next.cost = table ?? index?.cost;
  if (next.cost && (table || index?.costOpen || !existsSync(costFile)) && !writeCosts(next.cost)) next.costOpen = true;
  if (table) printCosts(table);

  if (publish && table) {
    const { prisma } = await import("../../lib/db");
    try {
      await publishCosts(prisma, table);
      log("kostnadstabellen publicerad");
    } finally {
      await prisma.$disconnect();
    }
  }
  // Sist: ett fel på vägen gör att allt räknas om nästa gång.
  writeJson(indexFile, next);

  const size = files(root, "csv").reduce((n, f) => n + statSync(path.join(csvDir, f)).size, 0);
  for (const [market, n] of [...handicaps].sort()) log(`fel tecken på handikappet: ${market} i ${n} matcher`);
  for (const [market, n] of [...wide].sort()) log(`marginal över 25 %: ${market} ${n} rader`);
  for (const p of unreadable) log(`oläslig råfil: ${path.basename(p)}`);
  for (const [market, n] of [...outliers].sort((a, b) => b[1] - a[1])) log(`källfel: ${market} i ${n} fall`);
  for (const [market, n] of [...strays].sort((a, b) => b[1] - a[1])) log(`enskild linje: ${market} ${n} i ${strayMatches.get(market)} matcher`);
  log(
    `\n${written} av ${months.size} månader skrivna: ${count.matches} matcher, ${count.rows} rader ` +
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
    removeTmp(csvDir);
    await run(values.weekly ?? false, values.publish ?? false, values.force ?? false);
  } finally {
    release();
  }
}

main().catch((e) => {
  console.error(felText(e));
  process.exitCode = 1;
});
