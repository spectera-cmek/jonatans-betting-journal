// Rättar bet builders som importerats som singlar (Bet365 listar dem under
// "Singlar"). Ändrar bara betType, marketCategory och marketScope.
// Med --combos rättas i stället kombinationer som fått första benets marknad.
// Då ändras bara marketCategory och marketScope.
//
//   npx tsx scripts/backfillBetBuilders.ts --user <namn>                  # torrkörning
//   npx tsx scripts/backfillBetBuilders.ts --user <namn> --combos         # torrkörning, kombinationer
//   npx tsx scripts/backfillBetBuilders.ts --user <namn> [--combos] --confirm   # skriver
//   npx tsx scripts/backfillBetBuilders.ts --user <namn> --undo <fil>     # torrkörning av ångra
//   npx tsx scripts/backfillBetBuilders.ts --user <namn> --undo <fil> --confirm
//
// Före skrivning sparas de gamla värdena i huvudmappens .claude/backups/, även
// när skriptet körs från en worktree. Allt skrivs i en transaktion. Rader med ben
// från olika matcher rörs inte: där har nästa kupong i utdraget klistrats på.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyChanges, parseLegs, planBackfill, planComboBackfill, planUndo, readUndoFile, undoFile, type TagChange } from "../lib/betBuilderBackfill";
import { betTypeLabel, breakdownBy, computeMetrics, type BetLike, type Breakdown, type Outcome } from "../lib/betting";
import { redact } from "../lib/backup";
import { FABRICATED_TAG } from "../lib/dataQuality";
import { deriveDisciplineRules } from "../lib/disciplineRules";
import { computeEdgeSegments } from "../lib/edge";
import { VM_2026_LEAGUE } from "../lib/betTaxonomy";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (i >= 0 && (!v || v.startsWith("--"))) throw new Error(`${name} kräver ett värde.`);
  return v;
};
const num = (n: number, d = 1) => (n < 0 ? "−" : "") + Math.abs(n).toFixed(d).replace(".", ",");
const units = (n: number) => (n > 0 ? "+" : "") + num(n);
const heading = (s: string) => console.log(`\n=== ${s} ===`);

function backupDir(): string {
  const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  return join(dirname(git), ".claude", "backups");
}

type Row = Awaited<ReturnType<typeof loadBets>>[number];
function loadBets(prisma: PrismaClient, userId: string) {
  return prisma.bet.findMany({
    where: { userId },
    orderBy: { placedAt: "asc" },
    select: {
      id: true, betType: true, marketCategory: true, marketScope: true, legs: true, bookmaker: true, event: true,
      selection: true, market: true, sport: true, league: true, odds: true, closingOdds: true, stakeUnits: true, outcome: true,
      profitUnits: true, eventAt: true, placedAt: true, createdAt: true, notes: true,
    },
  });
}

const SCOPES: Record<string, string> = { player: "Spelare", team: "Lag", match: "Match (totalt)" };
const asBet = (b: Row) => ({ ...b, outcome: b.outcome as Outcome });

function table(title: string, before: Row[], after: Row[], keyOf: (b: Row) => string | null) {
  const rows = (bets: Row[]) =>
    new Map(breakdownBy(bets.map(asBet), (b) => keyOf(b as BetLike & Row), "Okänd").map((r) => [r.key, r]));
  const a = rows(before);
  const b = rows(after);
  const cell = (r?: Breakdown) =>
    r ? `${String(r.bets).padStart(6)} ${units(r.profitUnits).padStart(8)} u ${`${r.roiPct == null ? "—" : num(r.roiPct)} %`.padStart(8)}` : "     –".padEnd(26);
  heading(title);
  const moved = [...new Set([...a.keys(), ...b.keys()])].filter(
    (k) => a.get(k)?.bets !== b.get(k)?.bets || a.get(k)?.profitUnits !== b.get(k)?.profitUnits
  );
  if (!moved.length) return console.log("  oförändrat");
  console.log(`${"".padEnd(18)}${"före: antal, vinst, ROI".padEnd(30)}efter: antal, vinst, ROI`);
  for (const key of moved) console.log(`${key.padEnd(18)}${cell(a.get(key))}    ${cell(b.get(key))}`);
}

/** Samma beräkningar som Analys, Insikter och formulärets råd, före och efter. */
function impact(rows: Row[], changes: TagChange[]) {
  const to = new Map(changes.map((c) => [c.id, c.to]));
  const before = rows.filter((b) => !b.notes?.includes(FABRICATED_TAG));
  const after = before.map((b) => ({ ...b, ...to.get(b.id) }));
  const year = (bets: Row[]) => bets.filter((b) => +(b.eventAt ?? b.placedAt) >= Date.now() - 365 * 864e5);

  table("Speltyp (Analys)", before, after, (b) => betTypeLabel(b.betType));
  table("Marknad (Analys), hela historiken", before, after, (b) => b.marketCategory);
  table("Marknad, senaste 12 månaderna", year(before), year(after), (b) => b.marketCategory);
  table("Spelare, lag eller match (Analys)", before, after, (b) => SCOPES[b.marketScope ?? ""] ?? null);
  const vm = (bets: Row[]) => bets.filter((b) => b.league === VM_2026_LEAGUE);
  table("Marknad (VM 2026-sidan)", vm(before), vm(after), (b) => b.marketCategory);

  const segments = (bets: Row[]) => {
    const s = computeEdgeSegments(bets.map(asBet));
    return [...s.leaks, ...s.edges].map((x) => `${x.dim}: ${x.key} ${units(x.profitUnits)} u`);
  };
  const rules = (bets: Row[]) =>
    deriveDisciplineRules(bets.map(asBet)).rules.map((r) => `${r.dim}: ${r.key} ${units(r.profitUnits)} u (${r.settled} spel)`);
  for (const [title, of] of [["Segment (Insikter), hela historiken", segments], ["Råd i Nytt spel", rules]] as const) {
    const [a, b] = [of(before), of(after)];
    heading(title);
    a.filter((x) => !b.includes(x)).forEach((x) => console.log(`  bort   ${x}`));
    b.filter((x) => !a.includes(x)).forEach((x) => console.log(`  nytt   ${x}`));
    console.log(`  ${a.filter((x) => b.includes(x)).length} oförändrade`);
  }

  heading("Totalt");
  for (const [name, bets] of [["före", rows], ["efter", rows.map((b) => ({ ...b, ...to.get(b.id) }))]] as const) {
    const m = computeMetrics(bets.map(asBet));
    console.log(`  ${name.padEnd(6)} ${bets.length} spel · ${m.settledBets} avgjorda · ${num(m.stakedUnits, 2)} u insatt · ${units(m.profitUnits)} u vinst`);
  }
}

function describe(rows: Row[], changes: TagChange[], title: string, otherMatches?: Row[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const picked = changes.map((c) => byId.get(c.id)!);
  const count = (list: Row[], keyOf: (b: Row) => string) => {
    const m = new Map<string, number>();
    for (const b of list) m.set(keyOf(b), (m.get(keyOf(b)) ?? 0) + 1);
    return [...m].sort(([a], [b]) => a.localeCompare(b, "sv"));
  };
  const year = (b: Row) => (b.eventAt ?? b.placedAt).getFullYear();
  heading(`${title}: ${changes.length} spel`);
  for (const [k, n] of count(picked, (b) => `${b.bookmaker ?? "Okänt bolag"} ${year(b)}`)) console.log(`  ${String(n).padStart(5)}  ${k}`);
  if (otherMatches) {
    heading(`Rörs inte, ben från olika matcher: ${otherMatches.length} spel`);
    for (const [k, n] of count(otherMatches, (b) => b.bookmaker ?? "Okänt bolag")) console.log(`  ${String(n).padStart(5)}  ${k}`);
  }

  heading("Tio exempel, jämnt fördelade");
  const step = Math.max(1, Math.floor(changes.length / 10));
  for (const c of changes.filter((_, i) => i % step === 0).slice(0, 10)) {
    const b = byId.get(c.id)!;
    const legs = parseLegs(b.legs);
    console.log(`  ${(b.eventAt ?? b.placedAt).toISOString().slice(0, 10)}  ${b.event}  odds ${num(b.odds, 2)}  ${b.outcome}`);
    console.log(`     ${c.from.marketCategory} (${c.from.marketScope}) → ${c.to.marketCategory} (${c.to.marketScope}), ${legs.length} ben: ${(legs.map((l) => l.selection).join(" + ") || b.selection).slice(0, 160)}`);
  }
}

async function main() {
  const username = arg("--user")?.trim().toLowerCase();
  const undo = arg("--undo");
  const combos = process.argv.includes("--combos");
  const confirm = process.argv.includes("--confirm");
  if (!username) throw new Error("--user <namn> krävs.");

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    if (!user) throw new Error(`Kontot ${username} finns inte.`);
    const rows = await loadBets(prisma, user.id);
    console.log(`${username}: ${rows.length} spel.`);

    let changes: TagChange[];
    if (undo) {
      const plan = planUndo(readUndoFile(readFileSync(undo, "utf8"), username), rows);
      changes = plan.changes;
      console.log(`Ångrar ${changes.length} spel. ${plan.skipped.length} rörs inte, de har ändrats eller tagits bort efteråt.`);
    } else if (combos) {
      changes = planComboBackfill(rows);
      describe(rows, changes, "Kombinationer som får marknaden Kombination");
    } else {
      const plan = planBackfill(rows);
      changes = plan.changes;
      describe(rows, changes, "Blir bet builder", plan.otherMatches);
    }
    if (!changes.length) return console.log("\nInget att ändra.");
    impact(rows, changes);

    if (!confirm) return console.log("\nTORRKÖRNING. Inget är skrivet. Lägg till --confirm för att skriva.");

    if (!undo) {
      const dir = backupDir();
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${combos ? "kombinationer" : "bet-builders"}-${username}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(file, undoFile(username, changes), { flag: "wx" });
      console.log(`\nGamla värden: ${file}\nÅngra: npx tsx scripts/backfillBetBuilders.ts --user ${username} --undo "${file}" --confirm`);
    }
    const n = await applyChanges(prisma, user.id, changes);
    console.log(`\n${n} spel ändrade. Odds, insatser, utfall och vinst är kontrollerat oförändrade.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(redact((e as Error).message));
  process.exit(1);
});
