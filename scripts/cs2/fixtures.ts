/**
 * Kommande CS2-matcher från Liquipedia, med HLTV:s match-id — så att
 * Unibet-linjerna (cs2:lines) fångas även när HLTV-inläsningen inte hunnit,
 * t.ex. när en major lägger ut nästa rond sent på kvällen. Körs i molnet före
 * cs2:lines (.github/workflows/moln-cs2.yml); HLTV spärrar molnet, Liquipedia
 * gör det inte.
 *
 *   npm run cs2:fixtures               # skapar saknade matcher inom 48 h
 *   npm run cs2:fixtures -- --dry-run  # skriver bara ut vad som skulle skapas
 *
 * Skapar bara matcher som saknas och där ett lag är bevakat. En match som HLTV
 * redan skrivit rörs aldrig. Liquipedia tillåter ett action=parse per 30 s:
 * en körning gör 1 + högst 4 sådana anrop. Stryper Liquipedia ändå (429)
 * avslutas körningen som "hoppad" (exit 75), inte som fel.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { cs2Prisma as prisma, hasCs2Db } from "../../lib/cs2Db";
import { LiquipediaClient, LiquipediaRateLimitError, parseMatchTicker, parseTournamentMatches, planNewMatches } from "../../lib/cs2/liquipedia";
import { SKIPPED_EXIT } from "../../lib/localJobs";
import { matchTeam } from "../../lib/cs2/propsMatch";

const HOURS = 48;
const MAX_PAGES = 4;

async function main() {
  if (!hasCs2Db()) {
    console.error("CS2_DATABASE_URL saknas");
    process.exit(1);
  }
  const dryRun = process.argv.includes("--dry-run");
  const now = new Date();
  const client = new LiquipediaClient();
  const teams = await prisma.cs2Team.findMany({ select: { id: true, name: true, tracked: true } });
  const tracked = new Set(teams.filter((t) => t.tracked).map((t) => t.id));
  const isTracked = (name: string) => {
    const id = matchTeam(name, teams);
    return id != null && tracked.has(id);
  };

  let ticker: string;
  try {
    ticker = await client.parse("Liquipedia:Matches");
  } catch (e) {
    if (!(e instanceof LiquipediaRateLimitError)) throw e;
    // Sista raden blir sammanfattningen i SyncLog.
    console.log(`${e.message} — inga nya matcher den här gången, nästa körning försöker igen`);
    process.exitCode = SKIPPED_EXIT;
    return;
  }
  const cards = parseMatchTicker(ticker).filter(
    (c) => c.startAt.getTime() > now.getTime() - 3600e3 && c.startAt.getTime() < now.getTime() + HOURS * 3600e3 && (isTracked(c.team1) || isTracked(c.team2))
  );
  // Flest bevakade matcher först, om fler sidor än taket.
  const perPage = new Map<string, number>();
  for (const c of cards) perPage.set(c.tournamentPage, (perPage.get(c.tournamentPage) ?? 0) + 1);
  const pages = [...perPage.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p).slice(0, MAX_PAGES);
  console.log(`${cards.length} kommande matcher med bevakat lag inom ${HOURS} h, på ${perPage.size} turneringssidor`);

  const found = [];
  for (const page of pages) {
    try {
      const matches = parseTournamentMatches(await client.parse(page));
      console.log(`  ${page}: ${matches.length} matcher med HLTV-id`);
      found.push(...matches);
    } catch (e) {
      console.log(`  ${page}: hoppar över (${e instanceof Error ? e.message : e})`);
    }
  }

  const existing = await prisma.cs2Match.findMany({ where: { id: { in: found.map((m) => m.hltvId) } }, select: { id: true } });
  const rows = planNewMatches(found, new Set(existing.map((m) => m.id)), teams, now, HOURS);
  for (const r of rows) console.log(`  ny: ${r.id} ${r.team1Name} – ${r.team2Name} ${(r.startAt as Date).toISOString()} ${r.format}`);
  if (!dryRun && rows.length) await prisma.cs2Match.createMany({ data: rows, skipDuplicates: true });
  // Sista raden blir sammanfattningen i SyncLog.
  const throttled = client.rateLimited ? ` · ${client.rateLimited}, resten nästa körning` : "";
  console.log(`${dryRun ? "(torrkörning) " : ""}${rows.length} nya matcher från Liquipedia (${pages.length} turneringssidor)${throttled}`);
  if (client.rateLimited) process.exitCode = SKIPPED_EXIT;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
