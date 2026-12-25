/**
 * Dagsjobbet för odds-arkivet: nya matcher, prishistorik, facit, CSV-filer och priser på egna spel.
 * Varje del är en egen process. Ett fel i en del stoppar inte nästa, men då flyttas inte
 * matcher/senast.json, så nästa körning börjar om från samma tid. Det som finns på disk hämtas inte igen.
 *
 *   npm run dataset:daily
 *
 * - matchlistan kostar ett debiterat anrop per 47 timmar, högst fem per körning
 * - spelarnamnen förnyas vid månadens första körning (tre anrop)
 * - kostnadstabellen räknas om vid veckans första körning, och publiceras bara om den redan
 *   är publicerad en gång för hand (dataset:build -- --publish)
 * - priser skrivs till appen bara om det redan är gjort en gång för hand (dataset:price-bets -- --confirm)
 *
 * Slutkoder: 0 = klart. 1 = någon del gick fel. 75 = hoppad (få anrop kvar eller låst arkiv).
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import net from "node:net";
import path from "node:path";
// Nodes standard (250 ms per adress) ger ETIMEDOUT på långsamma nät — ge varje adress 3 s.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { acquireLock, archiveRoot, readJson, writeJson, type CsvIndex } from "../../lib/dataset/archive";
import { KEEP_QUOTA, type DsSport } from "../../lib/dataset/config";
import { dailyWindows, lastUntil, mayWritePrices, namesDue, pricedText, weeklyDue } from "../../lib/dataset/daily";
import { felText } from "../../lib/dataset/fetch";
import { files } from "../../lib/dataset/match";
import { lastMeaningfulLine, makeUtf8Decoder, SKIPPED_EXIT } from "../../lib/localJobs";
import { MARKET_COST_KIND } from "../../lib/marketCost";
import { quotaLeft } from "../../lib/oddspapi";

const SPORTS: DsSport[] = ["football", "nba", "cs2"];
/** fetch.ts: historiken gick till slutet men filer hoppades över av fel. De tas nästa körning. */
const SKIPPED_FILES_EXIT = 3;
const TAIL_CHARS = 4000;

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);
const latestFile = inArchive("matcher", "senast.json");

const failed: string[] = [];
const busy: string[] = [];
let filesSkipped = false;

/** Kör en del med samma tsx som den här processen. Ger delens sista rad. */
async function part(name: string, script: string, args: string[] = []): Promise<string> {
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
  const last = lastMeaningfulLine(tail);
  if (code === SKIPPED_FILES_EXIT) filesSkipped = true;
  else if (code === SKIPPED_EXIT) busy.push(name);
  else if (code !== 0) failed.push(`${name} (${last || `slutkod ${code}`})`);
  return last;
}

function namesFetched(sport: DsSport): Date | null {
  try {
    return statSync(inArchive("spelare", `${sport}.ra.json.gz`)).mtime;
  } catch {
    return null;
  }
}

async function buildArgs(now: Date): Promise<string[]> {
  if (!weeklyDue(readJson<CsvIndex>(inArchive("csv", "index.json"))?.cost?.at, now)) return [];
  const { prisma } = await import("../../lib/db");
  try {
    const published = await prisma.syncLog.findFirst({ where: { kind: MARKET_COST_KIND }, select: { id: true } });
    return published ? ["--weekly", "--publish"] : ["--weekly"];
  } catch (e) {
    failed.push(`kostnadstabellen (${felText(e)})`);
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

  // Räcker kvoten inte till alla fönster tas de äldsta, och resten nästa körning.
  const windows = dailyWindows(
    lastUntil(readJson<{ until: string }>(latestFile), readJson<Record<string, string>>(inArchive("matcher", "hamtat.json"))),
    now,
  ).slice(0, left === null ? 0 : left - KEEP_QUOTA + 1);
  if (left === null) failed.push("matchlista (kvoten går inte att läsa, inga debiterade anrop görs)");
  else {
    const second = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;
    await part("matchlista", "fetch.ts", ["--fonster", windows.map((w) => `${second(w.from)}/${second(w.to)}`).join(",")]);
    if (SPORTS.some((s) => namesDue(namesFetched(s), now))) {
      if (left - windows.length >= KEEP_QUOTA + SPORTS.length) await part("spelarnamn", "fetch.ts", ["--namn"]);
      else log("spelarnamnen väntar: för få anrop kvar");
    }
  }
  await part("prishistorik", "fetch.ts");
  await part("facit", "facit.ts");
  await part("CSV-filer", "build.ts", await buildArgs(now));
  const priced = await part("priser på egna spel", "price-bets.ts", mayWritePrices(root) ? ["--confirm"] : []);

  if (!failed.length && !busy.length) writeJson(latestFile, { until: windows[windows.length - 1].to.toISOString() });
  process.exitCode = failed.length ? 1 : busy.length ? SKIPPED_EXIT : 0;

  const end = await quotaLeft();
  const counts =
    `${matchesIn("ra") - before.matches} nya matcher${filesSkipped ? " (några filer hoppades över av fel)" : ""}, ${matchesIn("facit") - before.facit} nya facit, ${pricedText(priced)}, ` +
    `${end ? end.limit - end.used : "okänt antal"} anrop kvar`;
  // Slutraden hamnar i SyncLog och i notisen, så felet står först.
  const problems = [failed.length && `Fel i ${failed.join("; ")}`, busy.length && `Låst av en annan körning: ${busy.join(", ")}`].filter(Boolean);
  log(`\n${[...problems, problems.length ? counts : `Klart: ${counts}`].join(". ")}.`);
}

async function main(): Promise<void> {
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
