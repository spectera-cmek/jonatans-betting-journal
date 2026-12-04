/**
 * Fixtures och lagstatistik från ESPN till ShotMatch — skottmodellens underlag,
 * i stället för Sofascore (som spärrar molnet). Samma siffror som Sofascore
 * (jämfört 2026-12-04). Körs i molnet (.github/workflows/moln-shots.yml).
 *
 *   npm run shots:ingest:espn                     # bara räkning, inget skrivs
 *   npm run shots:ingest:espn -- --confirm        # alla ligor
 *   npm run shots:ingest:espn -- --league allsvenskan --confirm
 *
 * Per liga läses ESPN:s månadslistor (?dates=YYYYMM) för förra, denna och vid
 * behov nästa månad. Lagen kopplas till befintliga ss_t_-id (ShotTeamAlias,
 * byggs ur matcher som finns i båda källorna); ett lag utan koppling får
 * espn_t_<id>. En match som redan finns (samma lag, avspark inom 36 h)
 * uppdateras; annars skapas espn_<eventId> — men inte om ett okopplat lag
 * möter en befintlig rad vid samma avspark, då hoppas den över (dubbelräkning).
 * Spelade matcher utan statistik hämtas en gång; finns ingen efter två dygn
 * ges de upp (statsFetchedAt sätts ändå), som i Sofascore-skriptet.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { SHOT_LEAGUES, findLeague, type ShotLeague } from "../../lib/shotData";
import { shotsPrisma as prisma, hasShotsDb } from "../../lib/shotsDb";
import { ESPN_LEAGUES, ESPN_SOCCER, parseSoccerScoreboard, parseSoccerStats, type EspnFixture } from "../../lib/shots/espn";
import { buildAliases, findExisting, mayCreate, type AliasRow } from "../../lib/shots/espnTeams";

const UA = "BettingTracker/1.0 (personal non-commercial model)";
const DAY = 86_400_000;
/** Matcher i det här fönstret hålls uppdaterade (tid, status); äldre bara för statistik. */
const PAST_DAYS = 3;
const AHEAD_DAYS = 10;
/** Historik att bygga lagkopplingen ur. */
const ALIAS_DAYS = 35;
const STATS_GRACE_MS = 2 * DAY;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (!res.ok) throw new Error(`ESPN ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 1) throw e;
      await sleep(2000);
    }
  }
}

/** "YYYYMM" för varje månad som [from, to] berör. */
function monthsBetween(from: Date, to: Date): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  while (d <= to) {
    out.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

interface LeagueResult {
  fixtures: number;
  created: number;
  updated: number;
  stats: number;
  aliases: number;
  skipped: number;
}

async function ingestLeague(league: ShotLeague, code: string, now: Date, confirm: boolean): Promise<LeagueResult> {
  const r: LeagueResult = { fixtures: 0, created: 0, updated: 0, stats: 0, aliases: 0, skipped: 0 };
  const from = new Date(now.getTime() - ALIAS_DAYS * DAY);
  const to = new Date(now.getTime() + AHEAD_DAYS * DAY);
  const byId = new Map<string, EspnFixture>();
  for (const m of monthsBetween(from, to)) {
    for (const f of parseSoccerScoreboard(await getJson(`${ESPN_SOCCER}/${code}/scoreboard?dates=${m}`))) byId.set(f.eventId, f);
  }
  const fixtures = [...byId.values()].filter((f) => f.kickoffAt >= from && f.kickoffAt <= to);
  r.fixtures = fixtures.length;

  const rows = await prisma.shotMatch.findMany({
    where: { leagueKey: league.key, kickoffAt: { gte: new Date(from.getTime() - 2 * DAY), lte: new Date(to.getTime() + 2 * DAY) } },
    select: { id: true, kickoffAt: true, status: true, statsFetchedAt: true, homeTeamId: true, homeTeamName: true, awayTeamId: true, awayTeamName: true },
  });
  const aliasRows: AliasRow[] = rows;

  // Lagkopplingen: befintliga plus nya ur matcher som finns i båda källorna.
  const aliases = new Map(
    (await prisma.shotTeamAlias.findMany({ where: { source: "espn" } })).map((a) => [a.externalId, { teamId: a.teamId, name: a.name }])
  );
  const built = buildAliases(
    fixtures.filter((f) => f.status === "finished"),
    aliasRows.filter((x) => x.id.startsWith("ss_"))
  );
  const fresh = [...built].filter(([id]) => !aliases.has(id));
  r.aliases = fresh.length;
  if (confirm && fresh.length) {
    await prisma.shotTeamAlias.createMany({
      data: fresh.map(([externalId, a]) => ({ source: "espn", externalId, teamId: a.teamId, name: a.name, leagueKey: league.key })),
      skipDuplicates: true,
    });
  }
  for (const [id, a] of fresh) aliases.set(id, a);
  const teamId = (t: { id: string }) => aliases.get(t.id)?.teamId ?? `espn_t_${t.id}`;

  const windowFrom = now.getTime() - PAST_DAYS * DAY;
  for (const f of fixtures) {
    const home = teamId(f.home);
    const away = teamId(f.away);
    const known = findExisting(f, home, away, aliasRows) ?? rows.find((x) => x.id === `espn_${f.eventId}`)?.id ?? null;
    const row = known ? rows.find((x) => x.id === known) ?? null : null;
    const inWindow = f.kickoffAt.getTime() >= windowFrom;

    if (!row) {
      if (!inWindow && f.status !== "finished") continue;
      if (!mayCreate(f, aliases.has(f.home.id), aliases.has(f.away.id), aliasRows)) {
        r.skipped++;
        console.log(`    hoppar över ${f.home.name}–${f.away.name} ${f.kickoffAt.toISOString().slice(0, 10)}: okänt lag och en befintlig match vid samma tid`);
        continue;
      }
      r.created++;
      if (confirm) {
        await prisma.shotMatch.create({
          data: {
            id: `espn_${f.eventId}`,
            leagueKey: league.key,
            competitionId: `espn_${code}`,
            kickoffAt: f.kickoffAt,
            status: f.status,
            homeTeamId: home,
            awayTeamId: away,
            homeTeamName: f.home.name,
            awayTeamName: f.away.name,
          },
        });
      }
    } else if (inWindow && row.status !== "finished" && (row.status !== f.status || row.kickoffAt.getTime() !== f.kickoffAt.getTime())) {
      r.updated++;
      if (confirm) await prisma.shotMatch.update({ where: { id: row.id }, data: { status: f.status, kickoffAt: f.kickoffAt } });
    }

    const id = row?.id ?? `espn_${f.eventId}`;
    if (f.status !== "finished" || row?.statsFetchedAt) continue;
    if (!confirm) {
      r.stats++;
      continue;
    }
    await sleep(300);
    const stats = parseSoccerStats(await getJson(`${ESPN_SOCCER}/${code}/summary?event=${f.eventId}`));
    if (!stats && now.getTime() - f.kickoffAt.getTime() < STATS_GRACE_MS) continue;
    await prisma.shotMatch.update({ where: { id }, data: { ...(stats ?? {}), status: "finished", statsFetchedAt: new Date() } });
    if (stats) r.stats++;
  }
  return r;
}

async function main() {
  const confirm = process.argv.includes("--confirm");
  if (!hasShotsDb()) {
    console.error("SHOTS_DATABASE_URL saknas — skottmodellen har en egen databas.");
    process.exit(1);
  }
  const i = process.argv.indexOf("--league");
  const key = i === -1 ? "all" : process.argv[i + 1];
  const leagues = key === "all" ? SHOT_LEAGUES : [findLeague(key)].filter((l): l is ShotLeague => l !== null);
  if (!leagues.length) {
    console.error(`Okänd liga "${key}". Välj bland: ${SHOT_LEAGUES.map((l) => l.key).join(", ")}, all`);
    process.exit(1);
  }
  const now = new Date();
  const total: LeagueResult = { fixtures: 0, created: 0, updated: 0, stats: 0, aliases: 0, skipped: 0 };
  let failed = 0;
  for (const league of leagues) {
    const code = ESPN_LEAGUES[league.key];
    if (!code) {
      console.log(`=== ${league.label}: ingen ESPN-kod, hoppar över`);
      continue;
    }
    try {
      const r = await ingestLeague(league, code, now, confirm);
      console.log(
        `=== ${league.label}: ${r.fixtures} matcher hos ESPN, ${r.created} nya, ${r.updated} uppdaterade, ${r.stats} ${confirm ? "med ny statistik" : "saknar statistik"}, ${r.aliases} nya lagkopplingar${r.skipped ? `, ${r.skipped} hoppade över` : ""}`
      );
      for (const k of Object.keys(total) as (keyof LeagueResult)[]) total[k] += r[k];
    } catch (e) {
      failed++;
      console.log(`=== ${league.label}: misslyckades (${e instanceof Error ? e.message : e})`);
    }
  }
  // Sista raden blir sammanfattningen i SyncLog.
  console.log(
    `${confirm ? "" : "(räkning) "}${total.fixtures} fixtures, ${total.stats} matchstatistik, ${total.created} nya, ${total.aliases} nya lagkopplingar${total.skipped ? `, ${total.skipped} hoppade över` : ""}`
  );
  if (failed) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
