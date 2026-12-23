// Krypterad backup av alla användare, inställningar, spel, rättningar, synkloggar och kassaboken.
//
//   npm run backup                          # till BACKUP_DIR, annars .claude/backups/journal/
//   npm run backup -- --out D:\backuper     # annan mapp
//   npm run backup -- --prune               # gallra: 30 dagliga + 12 månatliga
//   npm run backup -- --allow-fewer         # efter en avsiktlig rensning
//
// Läser bara ur databasen (DATABASE_URL). Kräver BACKUP_KEY. Filen läses tillbaka
// och kontrolleras innan den får sitt namn; 0 spel eller klart färre spel än i
// förra filen ger fel och ingen ny fil.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { PrismaClient } from "@prisma/client";
import {
  DEFAULT_BACKUP_DIR,
  parseBackupKey,
  pruneBackups,
  readTables,
  redact,
  writeBackupFile,
  type Row,
} from "../lib/backup";

async function main() {
  const args = process.argv.slice(2);
  const out = args.indexOf("--out");
  if (out >= 0 && (!args[out + 1] || args[out + 1].startsWith("--"))) throw new Error("--out kräver en mapp.");
  const dir = (out >= 0 ? args[out + 1] : process.env.BACKUP_DIR) || DEFAULT_BACKUP_DIR;
  const key = parseBackupKey(process.env.BACKUP_KEY);

  const prisma = new PrismaClient();
  try {
    // En gemensam ögonblicksbild: en rättning mitt i körningen får inte ge
    // en BetSettlement utan sitt spel.
    const tables = await prisma.$transaction(
      (tx) => readTables((sql) => tx.$queryRawUnsafe<Row[]>(sql)),
      { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 120_000 }
    );
    const result = writeBackupFile({ dir, tables, key, now: new Date(), allowFewer: args.includes("--allow-fewer") });
    console.log(`Backup skriven och kontrollerad: ${result.path}`);
    console.log(Object.entries(result.counts).map(([t, n]) => `${t} ${n}`).join(" · "));
    if (args.includes("--prune")) console.log(`Gallrade ${pruneBackups(dir).length} gamla filer.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(`Backupen misslyckades: ${redact((e as Error).message)}`);
  process.exit(1);
});
