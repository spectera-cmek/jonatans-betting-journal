// Läser tillbaka en backup till en uttryckligen angiven, tom databas.
//
//   npm run backup:restore -- --target-env RESTORE_URL            # visar bara vad som skulle hända
//   npm run backup:restore -- --target-env RESTORE_URL --confirm  # skriver
//   ... --file <sökväg>   annars nyaste filen i BACKUP_DIR / .claude/backups/journal/
//
// --target-env är NAMNET på en env-variabel med måldatabasens anslutningssträng.
// Tabellerna måste finnas (prisma db push) och vara tomma. Allt sker i en
// transaktion. Utan --confirm skrivs aldrig något, och pekar målet på samma
// databas som DATABASE_URL vägrar skriptet helt utan --confirm.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readFileSync } from "node:fs";
import { PrismaClient, type Prisma } from "@prisma/client";
import {
  checkBackup,
  DEFAULT_BACKUP_DIR,
  decryptBackup,
  latestBackupFile,
  nonEmptyTables,
  parseBackupKey,
  redact,
  restoreGate,
  restoreTables,
  type RestoreDb,
  type Row,
} from "../lib/backup";

const restoreDb = (tx: Prisma.TransactionClient): RestoreDb => ({
  query: (sql) => tx.$queryRawUnsafe<Row[]>(sql),
  execute: (sql, ...params) => tx.$executeRawUnsafe(sql, ...params),
});

async function main() {
  const args = process.argv.slice(2);
  const gate = restoreGate(args, process.env);
  const dir = process.env.BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const file = args.includes("--file") ? args[args.indexOf("--file") + 1] : latestBackupFile(dir);
  if (!file) throw new Error(`Ingen backup i ${dir}. Ange --file <sökväg>.`);

  const payload = decryptBackup(readFileSync(file), parseBackupKey(process.env.BACKUP_KEY));
  const problems = checkBackup(payload);
  if (problems.length) throw new Error(`Backupen är inte hel: ${problems.join(" ")}`);
  console.log(`${file}\nSkapad ${payload.createdAt}`);
  console.log(Object.entries(payload.counts).map(([t, n]) => `${t} ${n}`).join(" · "));
  if (gate.sameAsSource) console.log("OBS: målet är SAMMA databas som DATABASE_URL.");

  const prisma = new PrismaClient({ datasourceUrl: gate.targetUrl });
  try {
    if (!gate.write) {
      const occupied = await nonEmptyTables(restoreDb(prisma));
      console.log(occupied.length ? `Målet är inte tomt: ${occupied.join(", ")}.` : "Målets tabeller är tomma.");
      console.log("Torrkörning — inget skrevs. Lägg till --confirm för att läsa in.");
      return;
    }
    await prisma.$transaction((tx) => restoreTables(restoreDb(tx), payload), { maxWait: 10_000, timeout: 600_000 });
    console.log("Återställningen är klar. Antalen i måldatabasen stämmer med backupen.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(`Återställningen misslyckades, inget sparades: ${redact((e as Error).message)}`);
  process.exit(1);
});
