/**
 * Spelade CS2-matcher in i CS2-databasen från molnet: Liquipedia ger HLTV:s
 * id och kontroll, bo3.gg ger scoreboards och rundhistorik. Ersätter
 * HLTV-inläsningen i cs2:update. Körs i GitHub Actions (moln-cs2.yml).
 *
 *   npm run cs2:results                    # skarpt, senaste 7 dygnen
 *   npm run cs2:results -- --dry-run       # visar vad som skulle skrivas
 *   npm run cs2:results -- --compare       # jämför bo3.gg med HLTV:s kartor, skriver inget
 *   npm run cs2:results -- --force         # skriver om kartor som redan har statistik
 *   npm run cs2:results -- --days 3
 *
 * BO3_TRANSPORT=scrapling använder Scrapling-workern i stället för curl.
 * Sista raden blir sammanfattningen i SyncLog (scripts/runJob.ts). Stryper
 * Liquipedia (429) slutar körningen som "hoppad" (exit 75), inte som fel.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { cs2Prisma as prisma, hasCs2Db } from "../../lib/cs2Db";
import { LiquipediaClient } from "../../lib/cs2/liquipedia";
import { Bo3Client, transportFromEnv } from "../../lib/cs2/results/bo3";
import { runResults, summaryLine } from "../../lib/cs2/results/run";
import { SKIPPED_EXIT } from "../../lib/localJobs";

function numberArg(flag: string, fallback: number): number {
  const i = process.argv.indexOf(flag);
  const n = i === -1 ? NaN : Number(process.argv[i + 1]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function fetchText(url: string): Promise<string> {
  const headers: Record<string, string> = { "User-Agent": "BettingTracker-cs2-results" };
  if (url.startsWith("https://api.github.com/") && process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${new URL(url).host}`);
  return res.text();
}

async function main() {
  if (!hasCs2Db()) {
    console.error("CS2_DATABASE_URL saknas");
    process.exit(1);
  }
  const { transport, close } = await transportFromEnv();
  try {
    const opts = {
      dryRun: process.argv.includes("--dry-run"),
      compare: process.argv.includes("--compare"),
      force: process.argv.includes("--force"),
      days: numberArg("--days", 7),
      now: new Date(),
    };
    const s = await runResults(prisma, { bo3: new Bo3Client(transport), lp: new LiquipediaClient(), fetchText }, opts, (m) => console.log(m));
    console.log(`bo3.gg ${s.bo3Calls} anrop, Liquipedia ${s.lpCalls}; ${s.newTeams} nya lag, ${s.newPlayers} nya spelare, ${s.backfilled} historikmatcher, ${s.settled} linjer avgjorda`);
    if (s.skipped.length) console.log(`hoppade över: ${s.skipped.map((k) => `${k.matchId}#${k.mapNumber} ${k.reason}`).join(", ")}`);
    const tooMany = s.attemptedMaps > 0 && s.skipped.length > s.attemptedMaps / 2;
    if (s.fatal || tooMany) process.exitCode = 1;
    // Liquipedia strypte: "hoppad" i SyncLog, ingen notis — nästa körning tar resten.
    else if (s.rateLimited) process.exitCode = SKIPPED_EXIT;
    // Sista raden blir sammanfattningen i SyncLog.
    console.log(`${opts.dryRun ? "(torrkörning) " : ""}${summaryLine(s)}`);
  } finally {
    await close();
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
