// Krypterad backup av trackerns sex tabeller och återläsning av den.
//
// Filformat: "BTBK" (4 byte) + version (1) + IV (12) + GCM-tagg (16) + chiffertext.
// Klartexten är gzippad JSON (BackupPayload). Huvudet (magi + version) är
// autentiserat, så en ändrad fil går aldrig att öppna.
//
// Modulen öppnar ingen databas och läser inga env-filer: skripten
// (scripts/backup*.ts) skickar in rader, nyckel och sökvägar. Felmeddelanden får
// aldrig innehålla nyckeln eller en anslutningssträng.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/** I den ordning raderna måste läggas in för att främmande nycklar ska hålla. */
export const BACKUP_TABLES = ["User", "Setting", "Bet", "BetSettlement", "SyncLog", "CashEntry"] as const;
export type TableName = (typeof BACKUP_TABLES)[number];
export type Row = Record<string, unknown>;
export type BackupTables = Record<TableName, Row[]>;
export type TableCounts = Record<TableName, number>;

/** Tabeller som kom till efter de första backuperna. En äldre fil saknar dem, och
 *  dess kontrollsumma räknades utan dem; den ska gå att läsa ändå. */
const ADDED_LATER: readonly TableName[] = ["CashEntry"];

/** Tabellerna en backup omfattar: alla, utom nyare som filen inte känner till. */
function tablesIn(payload: Pick<BackupPayload, "tables"> & { counts?: Partial<TableCounts> }): TableName[] {
  return BACKUP_TABLES.filter(
    (t) => !(ADDED_LATER.includes(t) && payload.tables?.[t] === undefined && payload.counts?.[t] === undefined)
  );
}

export interface BackupPayload {
  format: "betting-tracker-backup";
  createdAt: string;
  counts: TableCounts;
  checksum: string;
  tables: BackupTables;
}

export const DEFAULT_BACKUP_DIR = path.join(".claude", "backups", "journal");

const MAGIC = Buffer.from("BTBK");
const VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + 1;
const FILE_RE = /^betting-backup-(\d{4})(\d{2})(\d{2})T\d{6}Z\.btbk$/;

// ---------------------------------------------------------------------------
// Nyckel, serialisering och kryptering
// ---------------------------------------------------------------------------

/** BACKUP_KEY: 32 byte som hex (64 tecken) eller base64. */
export function parseBackupKey(value: string | undefined): Buffer {
  const text = value?.trim();
  if (!text) throw new Error("BACKUP_KEY saknas. Se DEPLOY.md, avsnittet Backup.");
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(text)) key = Buffer.from(text, "hex");
  else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) key = Buffer.from(text, "base64");
  if (key?.length !== 32) throw new Error("BACKUP_KEY måste vara 32 byte, skriven som hex eller base64.");
  return key;
}

/** Nycklarna sorterade, så att samma innehåll alltid ger samma sträng. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Row;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Kontrollsumma av radinnehållet, oberoende av radordningen. */
export function checksumTables(tables: BackupTables): string {
  const hash = createHash("sha256");
  for (const name of BACKUP_TABLES) {
    if (ADDED_LATER.includes(name) && tables[name] === undefined) continue;
    hash.update(`${name}\n`);
    for (const row of (tables[name] ?? []).map(canonical).sort()) hash.update(`${row}\n`);
  }
  return hash.digest("hex");
}

function countTables(tables: BackupTables): TableCounts {
  return Object.fromEntries(BACKUP_TABLES.map((t) => [t, tables[t]?.length ?? 0])) as TableCounts;
}

export function buildPayload(source: BackupTables, createdAt: Date): BackupPayload {
  // Genom JSON en gång: datum blir ISO-strängar, precis som efter återläsning.
  const tables = JSON.parse(JSON.stringify(source)) as BackupTables;
  return {
    format: "betting-tracker-backup",
    createdAt: createdAt.toISOString(),
    counts: countTables(tables),
    checksum: checksumTables(tables),
    tables,
  };
}

export function encryptBackup(payload: BackupPayload, key: Buffer): Buffer {
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION])]);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(header);
  const data = Buffer.concat([cipher.update(gzipSync(JSON.stringify(payload))), cipher.final()]);
  return Buffer.concat([header, iv, cipher.getAuthTag(), data]);
}

export function decryptBackup(file: Buffer, key: Buffer): BackupPayload {
  if (file.length < HEADER_LENGTH + IV_LENGTH + TAG_LENGTH || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Filen är inte en backup från den här appen.");
  }
  if (file[MAGIC.length] !== VERSION) throw new Error(`Okänd version av backupformatet: ${file[MAGIC.length]}.`);
  const iv = file.subarray(HEADER_LENGTH, HEADER_LENGTH + IV_LENGTH);
  const tag = file.subarray(HEADER_LENGTH + IV_LENGTH, HEADER_LENGTH + IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(file.subarray(0, HEADER_LENGTH));
  decipher.setAuthTag(tag);
  let packed: Buffer;
  try {
    packed = Buffer.concat([decipher.update(file.subarray(HEADER_LENGTH + IV_LENGTH + TAG_LENGTH)), decipher.final()]);
  } catch {
    throw new Error("Kunde inte dekryptera: fel nyckel eller skadad fil.");
  }
  return JSON.parse(gunzipSync(packed).toString("utf8")) as BackupPayload;
}

/** Tom lista = filen hänger ihop. */
export function checkBackup(payload: BackupPayload): string[] {
  const expected = tablesIn(payload);
  const missing = expected.filter((t) => !Array.isArray(payload.tables?.[t]));
  if (missing.length) return missing.map((t) => `Tabellen ${t} saknas.`);
  const problems = expected.filter((t) => payload.counts?.[t] !== payload.tables[t].length).map(
    (t) => `${t}: ${payload.tables[t].length} rader, väntade ${payload.counts?.[t]}.`
  );
  if (checksumTables(payload.tables) !== payload.checksum) problems.push("Fel kontrollsumma för radinnehållet.");
  return problems;
}

/** Orsaken att underkänna en ny backup, eller null. "Klart färre" = mer än 2 % (minst 6 spel). */
export function shrinkProblem(bets: number, previousBets: number | null): string | null {
  if (bets === 0) return "Backupen innehåller 0 spel.";
  if (previousBets !== null && previousBets - bets > Math.max(5, Math.ceil(previousBets * 0.02))) {
    return `Klart färre spel än i förra backupen: ${bets} mot ${previousBets}.`;
  }
  return null;
}

/** Felutskrift utan anslutningssträngar, värdnamn eller lösenord. */
export function redact(message: string): string {
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[anslutningssträng]")
    .replace(/\b[a-z0-9.-]+\.(?:neon\.tech|amazonaws\.com|supabase\.co)(?::\d+)?/gi, "[databasvärd]")
    .replace(/password=[^\s&]+/gi, "password=[dolt]");
}

// ---------------------------------------------------------------------------
// Filer
// ---------------------------------------------------------------------------

export function backupFileName(at: Date): string {
  return `betting-backup-${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z.btbk`;
}

export function isBackupFile(name: string): boolean {
  return FILE_RE.test(name);
}

export function latestBackupFile(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const latest = readdirSync(dir).filter(isBackupFile).sort().pop();
  return latest ? path.join(dir, latest) : null;
}

/**
 * Skriver en ny backup. Den får sitt riktiga namn först när den lästs tillbaka
 * från disk och stämmer, så en underkänd körning blir aldrig "förra filen".
 */
export function writeBackupFile(opts: {
  dir: string;
  tables: BackupTables;
  key: Buffer;
  now: Date;
  /** Hoppa över jämförelsen med förra filen (efter en avsiktlig rensning). */
  allowFewer?: boolean;
}): { path: string; counts: TableCounts } {
  const payload = buildPayload(opts.tables, opts.now);
  const previous = opts.allowFewer ? null : latestBackupFile(opts.dir);
  let previousBets: number | null = null;
  if (previous) {
    try {
      previousBets = decryptBackup(readFileSync(previous), opts.key).counts.Bet;
    } catch (e) {
      throw new Error(
        `Kunde inte läsa förra backupen ${path.basename(previous)} (${(e as Error).message}) ` +
          "Ingen ny fil skrevs. Har nyckeln bytts: kör med --allow-fewer eller välj en ny mapp."
      );
    }
  }
  const problem = shrinkProblem(payload.counts.Bet, previousBets);
  if (problem) throw new Error(`${problem} Ingen fil skrevs.`);

  mkdirSync(opts.dir, { recursive: true });
  const target = path.join(opts.dir, backupFileName(opts.now));
  if (existsSync(target)) throw new Error(`${path.basename(target)} finns redan.`);
  const partial = `${target}.tmp`;
  try {
    writeFileSync(partial, encryptBackup(payload, opts.key), { mode: 0o600 });
    const back = decryptBackup(readFileSync(partial), opts.key);
    const problems = checkBackup(back);
    for (const t of BACKUP_TABLES) {
      if (back.counts[t] !== opts.tables[t].length) problems.push(`${t}: fel antal efter återläsning.`);
    }
    if (back.checksum !== payload.checksum) problems.push("Kontrollsumman ändrades vid återläsning.");
    if (problems.length) throw new Error(`Kontrollen efter skrivning föll: ${problems.join(" ")}`);
    renameSync(partial, target);
  } finally {
    if (existsSync(partial)) unlinkSync(partial);
  }
  return { path: target, counts: payload.counts };
}

/** Filerna som kan tas bort: allt utom nyaste per dag (30) och per månad (12). */
export function selectForPruning(names: string[], daily = 30, monthly = 12): string[] {
  const newestFirst = names.filter(isBackupFile).sort().reverse();
  const days = new Set<string>();
  const months = new Set<string>();
  return newestFirst.filter((name) => {
    const [, y, m, d] = FILE_RE.exec(name)!;
    let keep = false;
    if (days.size < daily && !days.has(y + m + d)) {
      days.add(y + m + d);
      keep = true;
    }
    if (months.size < monthly && !months.has(y + m)) {
      months.add(y + m);
      keep = true;
    }
    return !keep;
  });
}

export function pruneBackups(dir: string): string[] {
  const remove = selectForPruning(readdirSync(dir));
  for (const name of remove) unlinkSync(path.join(dir, name));
  return remove;
}

// ---------------------------------------------------------------------------
// Databas
// ---------------------------------------------------------------------------

/** Alla rader i alla tabeller. SELECT * så att även omodellerade kolumner följer med. */
export async function readTables(query: (sql: string) => Promise<Row[]>): Promise<BackupTables> {
  const tables = {} as BackupTables;
  for (const name of BACKUP_TABLES) tables[name] = await query(`SELECT * FROM "${name}" ORDER BY "id"`);
  return tables;
}

/** Värd (utan Neons -pooler), port, databas och schema. Null om strängen inte går att tolka. */
function databaseIdentity(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) return null;
    let host = u.hostname.toLowerCase().replace(/^([^.]+)-pooler\./, "$1.");
    if (host === "127.0.0.1" || host === "[::1]") host = "localhost";
    const database = decodeURIComponent(u.pathname.slice(1)) || u.username;
    return [host, u.port || "5432", database, u.searchParams.get("schema") || "public"].join("|");
  } catch {
    return null;
  }
}

/** Vid minsta tvekan: samma. Då krävs --confirm. */
export function sameDatabase(a: string, b: string): boolean {
  const x = databaseIdentity(a);
  const y = databaseIdentity(b);
  return x === null || y === null || x === y;
}

/** Vart får återställningen skriva? Kastar om målet inte är uttryckligt valt. */
export function restoreGate(
  args: string[],
  env: Record<string, string | undefined>
): { targetUrl: string; write: boolean; sameAsSource: boolean } {
  const at = args.indexOf("--target-env");
  const name = at >= 0 ? args[at + 1] : undefined;
  if (!name || name.startsWith("--")) {
    throw new Error("Ange målet med --target-env <namn på env-variabel med anslutningssträngen>.");
  }
  const targetUrl = env[name]?.trim();
  if (!targetUrl) throw new Error(`Env-variabeln ${name} är inte satt.`);
  const write = args.includes("--confirm");
  const sameAsSource = [env.DATABASE_URL, env.DIRECT_URL].some((u) => !!u && sameDatabase(targetUrl, u));
  if (sameAsSource && !write) {
    throw new Error(`${name} pekar på samma databas som DATABASE_URL. Det kräver --confirm.`);
  }
  return { targetUrl, write, sameAsSource };
}

/** Det återställningen behöver av en transaktion (Prismas $queryRawUnsafe/$executeRawUnsafe). */
export interface RestoreDb {
  query(sql: string): Promise<Row[]>;
  execute(sql: string, ...params: unknown[]): Promise<unknown>;
}

async function rowCount(db: RestoreDb, table: TableName): Promise<number> {
  const [row] = await db.query(`SELECT COUNT(*)::int AS n FROM "${table}"`);
  return Number(row.n);
}

export async function nonEmptyTables(db: RestoreDb): Promise<string[]> {
  const found: string[] = [];
  for (const t of BACKUP_TABLES) {
    const n = await rowCount(db, t);
    if (n > 0) found.push(`${t} (${n})`);
  }
  return found;
}

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESTORE_CHUNK = 500;

/**
 * Lägger in en backup i tomma tabeller. Anropas inuti en transaktion: varje fel
 * ska backa allt. Postgres typar värdena efter måltabellen via
 * json_populate_recordset; en kolumn som saknas i målet ger fel i stället för
 * att tappas bort.
 */
export async function restoreTables(db: RestoreDb, payload: BackupPayload): Promise<TableCounts> {
  const problems = checkBackup(payload);
  if (problems.length) throw new Error(`Backupen är inte hel: ${problems.join(" ")}`);

  const included = tablesIn(payload);
  const columns = {} as Record<TableName, string>;
  for (const t of included) {
    const names = [...new Set(payload.tables[t].flatMap((row) => Object.keys(row)))];
    const bad = names.filter((n) => !IDENTIFIER_RE.test(n));
    if (bad.length) throw new Error(`Ogiltigt kolumnnamn i ${t}.`);
    columns[t] = names.map((n) => `"${n}"`).join(", ");
  }

  const occupied = await nonEmptyTables(db);
  if (occupied.length) throw new Error(`Måltabellen är inte tom: ${occupied.join(", ")}.`);

  for (const t of included) {
    const rows = payload.tables[t];
    for (let i = 0; i < rows.length; i += RESTORE_CHUNK) {
      await db.execute(
        `INSERT INTO "${t}" (${columns[t]}) SELECT ${columns[t]} FROM json_populate_recordset(NULL::"${t}", $1::text::json)`,
        JSON.stringify(rows.slice(i, i + RESTORE_CHUNK))
      );
    }
  }

  // Setting.id är autoincrement: utan detta krockar nästa nya användare.
  if (payload.tables.Setting.length) {
    await db.query(`SELECT setval(pg_get_serial_sequence('"Setting"', 'id'), MAX("id")) FROM "Setting"`);
  }

  for (const t of included) {
    const n = await rowCount(db, t);
    if (n !== payload.counts[t]) throw new Error(`${t}: ${n} rader efter återläsning, väntade ${payload.counts[t]}.`);
  }
  return payload.counts;
}
