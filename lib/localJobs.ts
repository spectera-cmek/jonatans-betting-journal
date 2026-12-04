// Lokala jobb: npm-skript som Windows Schemaläggare kör via scripts/run-job.cmd.
// killTree och makeUtf8Decoder används bara av kör-filen (node:child_process).
// Varje körning lämnar en SyncLog-rad "lokal:<skript>" i huvuddatabasen, så att
// sidorna kan visa hur färsk datan är. Övriga funktioner är rena och används av både
// scripts/runJob.ts och appen.

import { execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const SUMMARY_MAX = 500;
const NOTIFY_EVERY_MS = 24 * 3600e3;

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
 * "ok · 42 s", "FEL (notis) · exit 1 · 3 s · <felrad>" eller
 * "FEL · tidsgräns 170 min · …", högst 500 tecken.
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
  const text =
    r.exitCode === 0 && r.timedOutAfterMin == null
      ? `ok · ${secs}`
      : [r.notified ? "FEL (notis)" : "FEL", why, secs, r.lastLine].filter(Boolean).join(" · ");
  return text.slice(0, SUMMARY_MAX);
}

/**
 * `[--max-minutes N] [--origin lokal|moln] <npm-skript> [argument…]` (flaggorna i valfri ordning)
 * → tidsgräns, ursprung, skript och skriptets argument.
 */
export function parseRunArgs(argv: string[]): { maxMinutes: number | null; origin: JobOrigin; script: string; args: string[] } {
  let maxMinutes: number | null = null;
  let origin: JobOrigin = "lokal";
  let rest = argv;
  for (;;) {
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
  return { maxMinutes, origin, script, args };
}

/** UTF-8-avkodare som håller kvar ett tecken som delats mellan två bitar av utdata. */
export function makeUtf8Decoder(): (chunk: Buffer) => string {
  const decoder = new StringDecoder("utf8");
  return (chunk) => decoder.write(chunk);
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

/** `rows` = jobbets senaste SyncLog-rader, nyast först. */
export function summarizeFreshness(rows: { ranAt: Date; summary: string }[], now: Date): Freshness {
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
