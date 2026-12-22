/**
 * CS2-matcher där ett andralag (akademi, junior, dam) fått A-lagets id.
 *
 *   npx tsx scripts/cs2/variantMismatches.ts             # listar bara
 *   npx tsx scripts/cs2/variantMismatches.ts --confirm   # backup, sedan öppnas matcherna igen
 *
 * --confirm tar bort kartorna som skrevs på fel lag och nollar det felaktiga
 * lag-id:t. Läs sedan in matcherna på nytt med rätt lag:
 *   npm run cs2:results -- --days 20
 * Rör bara matcher från Liquipedia vars kartor saknar spelarstatistik.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { cs2Prisma as prisma, hasCs2Db } from "../../lib/cs2Db";
import { sameVariant } from "../../lib/cs2/propsMatch";

async function main() {
  if (!hasCs2Db()) throw new Error("CS2_DATABASE_URL saknas");
  const [teams, links, matches] = await Promise.all([
    prisma.cs2Team.findMany({ select: { id: true, name: true } }),
    prisma.cs2ExternalId.findMany({ where: { source: "bo3", kind: "team" }, select: { externalId: true, cs2Id: true } }),
    prisma.cs2Match.findMany({
      where: { startAt: { gte: new Date(Date.now() - 120 * 864e5) } },
      select: { id: true, startAt: true, status: true, team1Id: true, team2Id: true, team1Name: true, team2Name: true, pageFetchedAt: true, maps: { select: { id: true, statsSource: true, _count: { select: { playerStats: true } } } } },
      orderBy: { startAt: "asc" },
    }),
  ]);
  const name = new Map(teams.map((t) => [t.id, t.name]));
  const wrong = (id: number | null, n: string) => id != null && name.has(id) && !sameVariant(name.get(id)!, n);
  let maps = 0;
  const hits = matches.filter((x) => wrong(x.team1Id, x.team1Name) || wrong(x.team2Id, x.team2Name));
  for (const m of hits) {
    maps += m.maps.length;
    const side = [wrong(m.team1Id, m.team1Name) && `${m.team1Name} = ${name.get(m.team1Id!)}`, wrong(m.team2Id, m.team2Name) && `${m.team2Name} = ${name.get(m.team2Id!)}`].filter(Boolean).join(", ");
    console.log(`${m.id} ${m.startAt.toISOString().slice(0, 16)} ${m.status} ${m.team1Name}–${m.team2Name}: ${side} · ${m.pageFetchedAt ? "HLTV" : "Liquipedia"} · kartor ${m.maps.map((x) => `${x.id}/${x.statsSource ?? "?"}/${x._count.playerStats}`).join(" ") || "inga"}`);
  }
  console.log(`${matches.length} matcher, ${links.length} bo3-kopplingar, ${maps} kartor på fel lag`);

  const fix = hits.filter((m) => m.status === "finished" && !m.pageFetchedAt && m.maps.every((x) => x.statsSource === "liquipedia" && x._count.playerStats === 0));
  if (!process.argv.includes("--confirm")) {
    console.log(`${fix.length} matcher skulle öppnas igen: ${fix.map((m) => m.id).join(", ") || "inga"}`);
    return;
  }
  if (fix.length === 0) return;
  const rows = await prisma.cs2Match.findMany({ where: { id: { in: fix.map((m) => m.id) } }, include: { maps: true, vetoes: true, lines: true, projections: true } });
  const file = path.resolve(".claude/backups", `cs2-variant-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rows, null, 1));
  if (JSON.parse(fs.readFileSync(file, "utf8")).length !== fix.length) throw new Error("Backupen är inte komplett — inget ändrat");
  console.log(`Backup: ${file}`);
  await prisma.$transaction([
    prisma.cs2Map.deleteMany({ where: { id: { in: fix.flatMap((m) => m.maps.map((x) => x.id)) }, statsSource: "liquipedia" } }),
    ...fix.map((m) =>
      prisma.cs2Match.update({
        where: { id: m.id },
        data: { status: "scheduled", score1: null, score2: null, winnerId: null, ...(wrong(m.team1Id, m.team1Name) ? { team1Id: null } : {}), ...(wrong(m.team2Id, m.team2Name) ? { team2Id: null } : {}) },
      })
    ),
  ]);
  console.log(`${fix.length} matcher öppnade igen. Kör: npm run cs2:results -- --days 20`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message.split("\n").pop() : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
