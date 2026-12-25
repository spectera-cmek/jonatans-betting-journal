/**
 * Dagsjobbet för odds-arkivet: nya matcher, prishistorik, facit, CSV-filer och priser på egna spel.
 * Varje del är en egen process, och ett fel i en del stoppar inte nästa. matcher/senast.json säger
 * hur långt matchlistan är hämtad och flyttas så fort ett fönster är sparat. Övriga delar arbetar ur
 * filerna på disk: det som missas tas nästa körning.
 *
 *   npm run dataset:daily
 *
 * - matchlistan kostar ett debiterat anrop per 47 timmar, högst fem per körning
 * - spelarnamn och marknader förnyas vid månadens första körning (fyra anrop)
 * - kostnadstabellen räknas om vid veckans första körning, och publiceras bara om den redan
 *   är publicerad en gång för hand (dataset:build -- --publish)
 * - priser skrivs till appen bara om det är gjort för hand efter den senaste ångringen
 *   (dataset:price-bets -- --confirm)
 *
 * Slutkoder: 0 = klart. 1 = någon del gick fel, eller under 2 GB ledigt på arkivets disk. 75 = hoppad (få anrop kvar eller låst arkiv).
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import net from "node:net";
import path from "node:path";
// Nodes standard (250 ms per adress) ger ETIMEDOUT på långsamma nät. Ge varje adress 3 s.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { acquireLock, archiveRoot, optionalJson, readJson, writeJson, type CsvIndex } from "../../lib/dataset/archive";
import { KEEP_QUOTA, type DsSport } from "../../lib/dataset/config";
import { dailyWindows, dayOutcome, diskProblem, freeBytes, lastUntil, namesDue, pricedText, weeklyDue, type PartRun } from "../../lib/dataset/daily";
import { felText, SKIPPED_FILES_EXIT } from "../../lib/dataset/fetch";
import { files } from "../../lib/dataset/match";
import { lastMeaningfulLine, makeUtf8Decoder, SKIPPED_EXIT } from "../../lib/localJobs";
import { MARKET_COST_KIND } from "../../lib/marketCost";
import { quotaLeft } from "../../lib/oddspapi";

const SPORTS: DsSport[] = ["football", "nba", "cs2"];
const TAIL_CHARS = 4000;

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const latestFile = inArchive("matcher", "senast.json");
/** Filerna som förnyas en gång i månaden. */
const monthly = [...SPORTS.map((s) => inArchive("spelare", `${s}.json`)), inArchive("matcher", "marknader.json")];

const parts: PartRun[] = [];

/** Kör en del med samma tsx som den här processen, och minns hur det gick. */
async function part(name: string, script: string, args: string[] = [], until?: string): Promise<PartRun> {
  log(`\n== ${name}`);
  let tail = "";
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, path.join(__dirname, script), ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    for (const stream of [child.stdout, child.stderr]) {
      const decode = makeUtf8Decoder();
      stream.on("data", (chunk: Buffer) => {
        const text = decode(chunk);
        process.stdout.write(text);
        tail = (tail + text).slice(-TAIL_CHARS);
      });
    }
    child.on("error", (e) => {
      tail += `\n${felText(e)}`;
      resolve(null);
    });
    child.on("close", resolve);
  });
  const run: PartRun = { name, code, last: lastMeaningfulLine(tail), ...(until && { until }) };
  parts.push(run);
  return run;
}

function modified(file: string): Date | null {
  try {
    return statSync(file).mtime;
  } catch {
    return null;
  }
}

/** Ett fönster i taget, äldst först. Tiden flyttas när fönstret är sparat, och ett fel stoppar de senare. */
async function matchList(left: number, now: Date): Promise<void> {
  const since = lastUntil(optionalJson<{ until: string }>(latestFile), optionalJson<Record<string, string>>(inArchive("matcher", "hamtat.json")));
  const second = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;
  // Räcker kvoten inte till alla fönster tas de äldsta, och resten nästa körning.
  for (const w of dailyWindows(since, now).slice(0, left - KEEP_QUOTA + 1)) {
    const { code } = await part("matchlista", "fetch.ts", ["--fonster", `${second(w.from)}/${second(w.to)}`], w.to.toISOString());
    const { until } = dayOutcome(parts);
    if (until) writeJson(latestFile, { until });
    if (code !== 0) return;
  }
}

async function buildArgs(now: Date): Promise<string[]> {
  if (!weeklyDue(readJson<CsvIndex>(inArchive("csv", "index.json"))?.cost?.at, now)) return [];
  const { prisma } = await import("../../lib/db");
  try {
    const published = await prisma.syncLog.findFirst({ where: { kind: MARKET_COST_KIND }, select: { id: true } });
    return published ? ["--weekly", "--publish"] : ["--weekly"];
  } catch (e) {
    parts.push({ name: "kostnadstabellen", code: 1, last: felText(e) });
    return [];
  } finally {
    await prisma.$disconnect();
  }
}

const matchesIn = (folder: string) =>
  SPORTS.reduce((n, sport) => n + new Set(files(root, folder, sport).map((f) => f.split(".")[0])).size, 0);

async function run(): Promise<void> {
  const now = new Date();
  const quota = await quotaLeft();
  const left = quota ? quota.limit - quota.used : null;
  if (left !== null && left < KEEP_QUOTA) {
    log(`Hoppar över: bara ${left} anrop kvar, ${KEEP_QUOTA} sparas till andra jobb.`);
    process.exitCode = SKIPPED_EXIT;
    return;
  }
  const before = { matches: matchesIn("ra"), facit: matchesIn("facit") };

  if (left === null) parts.push({ name: "matchlista", code: 1, last: "kvoten går inte att läsa, inga debiterade anrop görs" });
  else {
    try {
      await matchList(left, now);
    } catch (e) {
      parts.push({ name: "matchlista", code: 1, last: felText(e) });
    }
    if (monthly.some((file) => namesDue(modified(file), now))) await part("spelarnamn och marknader", "fetch.ts", ["--namn"]);
  }
  const history = await part("prishistorik", "fetch.ts");
  await part("facit", "facit.ts");
  await part("CSV-filer", "build.ts", await buildArgs(now));
  // Skriptet avgör självt om det får skriva, och märker det som jobbets.
  const priced = await part("priser på egna spel", "price-bets.ts", ["--dag"]);

  const { exitCode, problems } = dayOutcome(parts);
  process.exitCode = exitCode;
  const end = await quotaLeft();
  const counts =
    `${matchesIn("ra") - before.matches} nya matcher${history.code === SKIPPED_FILES_EXIT ? " (några filer hoppades över av fel)" : ""}, ` +
    `${matchesIn("facit") - before.facit} nya facit, ${pricedText(priced.last)}, ${end ? end.limit - end.used : "okänt antal"} anrop kvar`;
  // Slutraden hamnar i SyncLog och i notisen, så felet står först.
  log(`\n${[...problems, problems.length ? counts : `Klart: ${counts}`].join(". ")}.`);
}

async function main(): Promise<void> {
  // Först av allt: på en full disk går varken låset, listorna eller skrivloggen att spara.
  const full = diskProblem(freeBytes(root));
  if (full) {
    log(full);
    process.exitCode = 1;
    return;
  }
  const release = acquireLock(inArchive("matcher"));
  if (!release) {
    log("Hoppar över: dagsjobbet körs redan.");
    process.exitCode = SKIPPED_EXIT;
    return;
  }
  try {
    await run();
  } finally {
    release();
  }
}

main().catch((e) => {
  log(`Dagsjobbet stoppades: ${felText(e)}.`);
  process.exitCode = 1;
});
