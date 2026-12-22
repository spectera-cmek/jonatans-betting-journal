// Kontrollerar en backupfil utan att röra någon databas.
//
//   npm run backup:verify                        # nyaste filen i backupmappen
//   npm run backup:verify -- --file <sökväg>
//   npm run backup:verify -- --out D:\backuper   # nyaste filen i den mappen

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readFileSync } from "node:fs";
import { checkBackup, DEFAULT_BACKUP_DIR, decryptBackup, latestBackupFile, parseBackupKey, redact, shrinkProblem } from "../lib/backup";

function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const dir = value("--out") || process.env.BACKUP_DIR || DEFAULT_BACKUP_DIR;
  const file = value("--file") || latestBackupFile(dir);
  if (!file) throw new Error(`Ingen backup i ${dir}.`);

  const payload = decryptBackup(readFileSync(file), parseBackupKey(process.env.BACKUP_KEY));
  const problems = checkBackup(payload);
  const empty = shrinkProblem(payload.counts?.Bet ?? 0, null);
  if (empty) problems.push(empty);
  console.log(`${file}\nSkapad ${payload.createdAt}`);
  console.log(Object.entries(payload.counts).map(([t, n]) => `${t} ${n}`).join(" · "));
  if (problems.length) throw new Error(problems.join(" "));
  console.log("Filen är hel: antal och kontrollsumma stämmer.");
}

try {
  main();
} catch (e) {
  console.error(`Kontrollen misslyckades: ${redact((e as Error).message)}`);
  process.exit(1);
}
