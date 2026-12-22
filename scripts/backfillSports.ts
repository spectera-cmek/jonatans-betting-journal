// One name per sport in the log.
//
//   npm run backfill:sports               # dry-run: every row that would change
//   npm run backfill:sports -- --confirm  # back up to file, then write
//
// The same sport logged under several names ("Fotboll" and "Football") is split
// in filters and analytics, and rows with the wrong name are left out of the CLV
// selection and the auto-grading. normalizeSport() folds them at write time;
// this does the same to the history. Nothing but the sport column is written.
//
// The backup holds id and old name for every affected row. The write is a single
// transaction and is rolled back if any row was changed after it was read.

import { config } from "dotenv";
config({ path: ".env.local" });
config();

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { normalizeSport } from "../lib/constants";

const BACKUP_DIR = ".claude/backups";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const prisma = new PrismaClient();

  try {
    const rows = await prisma.bet.findMany({
      where: { sport: { not: null } },
      select: { id: true, sport: true, league: true, event: true, placedAt: true },
      orderBy: { placedAt: "asc" },
    });
    const groups = new Map<string, { from: string; to: string | null; rows: typeof rows }>();
    for (const r of rows) {
      const from = r.sport as string;
      const to = normalizeSport(from);
      if (to === from) continue;
      const group = groups.get(from) ?? { from, to, rows: [] };
      group.rows.push(r);
      groups.set(from, group);
    }
    const changes = [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
    const affected = changes.flatMap((c) => c.rows);
    if (!affected.length) {
      console.log(`Inget att göra: alla ${rows.length} spel har redan ett kanoniskt namn.`);
      return;
    }

    for (const c of changes) {
      console.log(`\n"${c.from}" -> ${c.to === null ? "(tomt)" : `"${c.to}"`}: ${c.rows.length} rader`);
      for (const r of c.rows)
        console.log(`  ${r.id}  ${r.placedAt.toISOString().slice(0, 10)}  [${r.league ?? "-"}]  ${r.event}`);
    }
    console.log(`\nSumma: ${affected.length} av ${rows.length} rader`);
    for (const c of changes) console.log(`  "${c.from}" -> ${c.to === null ? "(tomt)" : `"${c.to}"`}: ${c.rows.length}`);

    if (!confirm) {
      console.log("\nTorrkörning, inget skrivet. Kör med --confirm för att skriva.");
      return;
    }

    mkdirSync(BACKUP_DIR, { recursive: true });
    const backup = `${BACKUP_DIR}/sports-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    writeFileSync(backup, JSON.stringify(affected.map(({ id, sport }) => ({ id, sport })), null, 2));
    if (JSON.parse(readFileSync(backup, "utf8")).length !== affected.length)
      throw new Error("Backupen gick inte att läsa tillbaka. Inget skrivet.");
    console.log(`\nBackup: ${backup} (${affected.length} rader)`);

    await prisma.$transaction(
      async (tx) => {
        for (const c of changes) {
          const { count } = await tx.bet.updateMany({
            where: { id: { in: c.rows.map((r) => r.id) }, sport: c.from },
            data: { sport: c.to },
          });
          if (count !== c.rows.length)
            throw new Error(`"${c.from}": ${count} av ${c.rows.length} rader träffades. Allt återställt, kör om.`);
        }
      },
      { maxWait: 10_000, timeout: 60_000 }
    );
    console.log(`Klart: ${affected.length} rader uppdaterade.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
