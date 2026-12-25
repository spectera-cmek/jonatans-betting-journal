// Lokala jobb: npm-skript som Windows Schemaläggare kör via scripts/run-job.cmd.
// killTree, makeUtf8Decoder och makeJobLog används bara av skripten (node:child_process, node:fs).
// Varje körning lämnar en SyncLog-rad "lokal:<skript>" i huvuddatabasen, så att
// sidorna kan visa hur färsk datan är. Övriga funktioner är rena och används av både
// scripts/runJob.ts och appen.

import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

const SUMMARY_MAX = 500;
const NOTIFY_EVERY_MS = 24 * 3600e3;

/**
 * Exit-kod för "hoppade över, försök igen nästa körning" (sysexits EX_TEMPFAIL),
 * t.ex. när Liquipedia stryper GitHubs runners. runJob.ts skriver "hoppad · …"
 * i SyncLog, skickar ingen notis och avslutar med 0.
 */
export const SKIPPED_EXIT = 75;

/** "cs2:update" → "cs2" — avgör loggfilen (.claude/logs/<område>.log). */
export function jobArea(script: string): string {
  return script.split(":")[0];
}

/** Var jobbet körs: Windows Schemaläggare ("lokal") eller GitHub Actions ("moln"). */
export type JobOrigin = "lokal" | "moln";
const ORIGINS: JobOrigin[] = ["lokal", "moln"];

/** SyncLog.kind för ett jobb: "lokal:cs2:lines" eller "moln:cs2:lines". */
export function syncKind(script: string, origin: JobOrigin = "lokal"): string {
  return `${origin}:${script}`;
}

/** SyncLog-typerna som sidornas "Uppdaterad" räknar för ett jobb — både lokala och molnkörningar. */
export function freshnessKinds(job: string): string[] {
  return ORIGINS.map((o) => syncKind(job, o));
}

/**
 * "ok · 42 s · <sista raden>", "hoppad · 7 s · <orsak>",
 * "FEL (notis) · exit 1 · 3 s · <felrad>" eller "FEL · tidsgräns 170 min · …",
 * högst 500 tecken. Skripten skriver sin sammanfattning sist, så den hamnar här.
 */
export function runSummary(r: {
  exitCode: number | null;
  seconds: number;
  lastLine: string;
  notified: boolean;
  /** Satt när kör-filen själv avbröt jobbet efter så många minuter. */
  timedOutAfterMin?: number | null;
}): string {
  const secs = `${Math.round(r.seconds)} s`;
  const why = r.timedOutAfterMin != null ? `tidsgräns ${r.timedOutAfterMin} min` : `exit ${r.exitCode ?? "?"}`;
  const finished = r.timedOutAfterMin == null;
  const parts =
    finished && r.exitCode === 0
      ? ["ok", secs, r.lastLine]
      : finished && r.exitCode === SKIPPED_EXIT
        ? ["hoppad", secs, r.lastLine]
        : [r.notified ? "FEL (notis)" : "FEL", why, secs, r.lastLine];
  return parts.filter(Boolean).join(" · ").slice(0, SUMMARY_MAX);
}

/** Hoppade körningen över (SKIPPED_EXIT)? Då är den varken fel eller lyckad. */
export function isSkipped(r: { exitCode: number | null; timedOutAfterMin?: number | null }): boolean {
  return r.exitCode === SKIPPED_EXIT && r.timedOutAfterMin == null;
}

/**
 * `[--max-minutes N] [--origin lokal|moln] [--echo] <npm-skript> [argument…]` (flaggorna i valfri ordning)
 * → tidsgräns, ursprung, om utskriften ska visas i konsolen, skript och skriptets argument.
 */
export function parseRunArgs(argv: string[]): { maxMinutes: number | null; origin: JobOrigin; echo: boolean; script: string; args: string[] } {
  let maxMinutes: number | null = null;
  let origin: JobOrigin = "lokal";
  let echo = false;
  let rest = argv;
  for (;;) {
    if (rest[0] === "--echo") {
      echo = true;
      rest = rest.slice(1);
      continue;
    }
    if (rest[0] === "--max-minutes") {
      const n = Number(rest[1]);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--max-minutes kräver ett positivt tal, fick "${rest[1]}"`);
      maxMinutes = n;
    } else if (rest[0] === "--origin") {
      if (!ORIGINS.includes(rest[1] as JobOrigin)) throw new Error(`--origin ska vara ${ORIGINS.join(" eller ")}, fick "${rest[1]}"`);
      origin = rest[1] as JobOrigin;
    } else break;
    rest = rest.slice(2);
  }
  const [script = "", ...args] = rest;
  return { maxMinutes, origin, echo, script, args };
}

/**
 * Jobbets utskrift som en hopfällbar grupp i GitHub Actions-loggen. Utskriften
 * kommer från webbsidor och API:er, så workflow-kommandon (`::…::`) i den
 * stängs av med en engångsnyckel medan den skrivs ut.
 */
export function actionsLogGroup(title: string, output: string, token: string): string {
  const body = output.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  return [`::group::${title}`, `::stop-commands::${token}`, body, `::${token}::`, "::endgroup::"].join("\n");
}

/** UTF-8-avkodare som håller kvar ett tecken som delats mellan två bitar av utdata. */
export function makeUtf8Decoder(): (chunk: Buffer) => string {
  const decoder = new StringDecoder("utf8");
  return (chunk) => decoder.write(chunk);
}

/** Skriver till jobbets logg. Går det inte (full disk) sägs felet en gång på stderr, och jobbet går vidare. */
export function makeJobLog(file: string): (text: string) => void {
  let failed = false;
  return (text) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, text);
    } catch (e) {
      if (!failed) console.error(`loggen går inte att skriva: ${(e as Error).message}`);
      failed = true;
    }
  };
}

/**
 * Stoppar en process och allt den startat. Schemaläggarens egen tidsgräns
 * stoppar bara cmd.exe — node-processerna under fortsatte (en cs2:update gick
 * 11 h, nov 2026).
 */
export async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => execFile("taskkill", ["/PID", String(pid), "/T", "/F"], () => resolve()));
    return;
  }
  // Samla hela trädet först (pgrep -P i flera led) och döda sedan alla, så att
  // inget barnbarn hinner få en ny förälder. Fungerar oavsett processgrupp.
  const children = (p: number) =>
    new Promise<number[]>((resolve) =>
      execFile("pgrep", ["-P", String(p)], (err, out) => resolve(err ? [] : out.split(/\s+/).filter(Boolean).map(Number)))
    );
  const tree: number[] = [];
  const queue = [pid];
  while (queue.length) {
    const p = queue.shift()!;
    tree.push(p);
    queue.push(...(await children(p)));
  }
  for (const p of tree) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      // redan borta
    }
  }
}

/** Högst en notis per jobb och dygn — ett ihållande fel ska inte larma varje timme. */
export function shouldNotify(lastNotifiedAt: Date | null, now: Date): boolean {
  return !lastNotifiedAt || now.getTime() - lastNotifiedAt.getTime() >= NOTIFY_EVERY_MS;
}

/** Rader som inte säger något om felet: npm-brus, stackrader och resten av ett utskrivet felobjekt. */
const NOISE = [
  /^>/, // "> tsx scripts/…"
  /^npm (error|ERR!)( A complete log|$)/,
  /^at /, // stackrad
  /^Node\.js v\d/, // sist efter ett fel som ingen fångat
  /^[{}[\]()]+[,;]?$/, // ensam klammer
  /^\w+: ('.*'|".*"|undefined|null|true|false|-?\d[\d.]*|\[.*\]|\{.*\}),?$/, // "clientVersion: '5.22.0',"
];

/** Sista raden i utskriften som beskriver felet. */
export function lastMeaningfulLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !NOISE.some((re) => re.test(l)));
  return lines[lines.length - 1] ?? "";
}

/** Timmar utan lyckad körning innan sidan varnar. */
export const STALE_HOURS = 30;

export interface Freshness {
  lastOkAt: string | null;
  lastRunAt: string | null;
  failed: boolean;
  error: string | null;
  /** "" = färskt, "warn" = gammalt eller aldrig kört, "neg" = senaste körningen misslyckades. */
  tone: "" | "warn" | "neg";
  /** Tid sedan senaste lyckade körning: "nyss", "5 h sedan", "3 d sedan", "aldrig". */
  label: string;
}

export function agoLabel(from: Date | null, now: Date): string {
  if (!from) return "aldrig";
  const hours = (now.getTime() - from.getTime()) / 3600e3;
  if (hours < 1) return "nyss";
  if (hours < 48) return `${Math.floor(hours)} h sedan`;
  return `${Math.floor(hours / 24)} d sedan`;
}

/**
 * `rows` = jobbets senaste SyncLog-rader, nyast först. "hoppad"-rader (t.ex.
 * Liquipedia 429) räknas varken som fel eller som lyckade.
 */
export function summarizeFreshness(rows: { ranAt: Date; summary: string }[], now: Date): Freshness {
  rows = rows.filter((r) => !r.summary.startsWith("hoppad"));
  const last = rows[0] ?? null;
  const ok = rows.find((r) => r.summary.startsWith("ok")) ?? null;
  const failed = !!last && !last.summary.startsWith("ok");
  const stale = !ok || now.getTime() - ok.ranAt.getTime() > STALE_HOURS * 3600e3;
  return {
    lastOkAt: ok?.ranAt.toISOString() ?? null,
    lastRunAt: last?.ranAt.toISOString() ?? null,
    failed,
    error: failed ? last!.summary : null,
    tone: failed ? "neg" : stale ? "warn" : "",
    label: agoLabel(ok?.ranAt ?? null, now),
  };
}
