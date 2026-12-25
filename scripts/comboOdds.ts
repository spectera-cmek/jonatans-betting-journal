// Rättar oddset på importerade Bet365-kombinationer där en bet builder räknades en
// gång per rad. Ändrar bara odds.
//
//   npx tsx scripts/comboOdds.ts --user <namn>                          # torrkörning
//   npx tsx scripts/comboOdds.ts --user <namn> --confirm <antal>        # skriver
//   npx tsx scripts/comboOdds.ts --user <namn> --undo <fil>             # torrkörning av ångra
//   npx tsx scripts/comboOdds.ts --user <namn> --undo <fil> --confirm <antal>
//
// <antal> är antalet rader torrkörningen visade; stämmer det inte skrivs inget.
// --before <tid> lämnar rader som ändrats från och med den tiden. Utdraget läses
// från BET365_PDF, annars ./statement.pdf. Före skrivning sparas de gamla oddsen i
// huvudmappens .claude/backups/. Allt skrivs i en transaktion.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { redact } from "../lib/backup";
import { combinedOdds, parseSlipsFromBuffer } from "../lib/bet365";
import { oldOdds } from "../lib/bet365Missing";
import { breakdownBy, computeMetrics, hasRealOdds, type BetLike, type Breakdown, type Outcome } from "../lib/betting";
import {
  applyOdds, oddsUndoFile, payoutCheck, planComboOdds, planOddsUndo, readOddsUndoFile, writableOdds, type OddsEdit, type PayoutCheck,
} from "../lib/comboOdds";
import { FABRICATED_TAG } from "../lib/dataQuality";
import { oddsBandKey } from "../lib/edge";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (i >= 0 && (!v || v.startsWith("--"))) throw new Error(`${name} kräver ett värde.`);
  return v;
};
const num = (n: number | null, d = 2) => (n == null ? "–" : n.toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const heading = (s: string) => console.log(`\n=== ${s} ===`);
const count = (n: number, text: string) => console.log(`  ${String(n).padStart(5)}  ${text}`);

function backupDir(): string {
  const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  return join(dirname(git), ".claude", "backups");
}

type Row = Awaited<ReturnType<typeof loadBets>>[number];
const loadBets = (prisma: PrismaClient, userId: string) => prisma.bet.findMany({ where: { userId }, orderBy: { placedAt: "asc" } });

async function planRepair(bets: Row[], before?: Date): Promise<OddsEdit[]> {
  const slips = await parseSlipsFromBuffer(new Uint8Array(readFileSync(process.env.BET365_PDF || "./statement.pdf")));
  const plan = planComboOdds(slips, bets);
  const edits = writableOdds(plan.changes, before);
  const kinds = (why: string) => plan.changes.filter((c) => c.why === why).length;

  heading("Facit: utbetalning mot odds i vunna kombinationer utan annullerade ben");
  const picked = new Set(edits.map((e) => e.id));
  const pickedSlips = plan.changes.filter((c) => picked.has(c.bet.id)).map((c) => c.slip);
  const check = (name: string, c: PayoutCheck) =>
    console.log(`  ${name.padEnd(28)} ${String(c.won).padStart(4)} vunna · träff ${c.hits} av ${c.known} · för lågt ${c.low} · för högt ${c.high} · okänt ${c.won - c.known}`);
  const before365 = (s: (typeof slips)[number]) => (s.legs.some((l) => l.odds) ? oldOdds(s) : null);
  check("alla, före", payoutCheck(slips, before365));
  check("alla, efter", payoutCheck(slips, combinedOdds));
  check("raderna som skrivs, före", payoutCheck(pickedSlips, before365));
  check("raderna som skrivs, efter", payoutCheck(pickedSlips, combinedOdds));
  console.log("  träff = 1 % under till 10 % över oddset; vinstboostar ger lite mer");

  heading("Rader");
  count(edits.length, "byggen får rätt odds");
  heading("Rörs inte");
  count(plan.unchanged, "har redan rätt odds");
  count(kinds("bygge") - edits.length, "byggen som ändrats efter --before");
  count(kinds("utbetalning") + kinds("okänt"), "saknar läsbart odds på minst ett ben");
  count(plan.glued.length, "har påklistrade ben från en annan kupong");
  count(plan.edited.length, "har ett annat odds än importen skrev");
  count(plan.open.length, "var öppna i utdraget och saknar läsbart odds");
  return edits;
}

/** Samma urval som appen: påhittade spel bort, platshållare utanför oddsmåtten. */
function impact(bets: Row[], edits: OddsEdit[]) {
  const to = new Map(edits.map((e) => [e.id, e.to]));
  const before = bets.filter((b) => !b.notes?.includes(FABRICATED_TAG)).map((b) => ({ ...b, outcome: b.outcome as Outcome }));
  const after = before.map((b) => ({ ...b, odds: to.get(b.id) ?? b.odds }));
  const year = (b: (typeof before)[number]) => +(b.eventAt ?? b.placedAt) >= Date.now() - 365 * 864e5;
  for (const [title, keep] of [["Alla spel", () => true], ["Senaste 12 månaderna", year]] as const) {
    heading(title);
    const bands = [before, after].map((list, i) => {
      const all = list.filter(keep);
      const real = all.filter(hasRealOdds);
      const m = computeMetrics(real);
      console.log(`  ${i ? "efter" : "före "}  snittodds ${num(m.avgOdds)} · median ${num(m.medianOdds)} · platshållare ${all.length - real.length} · vinst ${num(computeMetrics(all).profitUnits)} u`);
      return new Map(breakdownBy(real, (x: BetLike) => oddsBandKey(x.odds)).map((r) => [r.key, r]));
    });
    console.log(`  ${"".padEnd(16)}${"före: antal, vinst, ROI".padEnd(30)}efter: antal, vinst, ROI`);
    const cell = (r?: Breakdown) => `${String(r?.bets ?? 0).padStart(5)} ${num(r?.profitUnits ?? 0, 1).padStart(8)} u ${num(r?.roiPct ?? null, 1).padStart(6)} %`;
    for (const key of [...new Set(bands.flatMap((b) => [...b.keys()]))].sort()) {
      console.log(`  ${key.padEnd(16)}${bands.map((b) => cell(b.get(key)).padEnd(30)).join("").trimEnd()}`);
    }
  }
}

async function main() {
  const username = arg("--user")?.trim().toLowerCase();
  const undo = arg("--undo");
  const confirm = arg("--confirm");
  const before = arg("--before");
  if (!username) throw new Error("--user <namn> krävs.");
  if (before && Number.isNaN(Date.parse(before))) throw new Error("--before är ingen giltig tid.");

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    if (!user) throw new Error(`Kontot ${username} finns inte.`);
    const bets = await loadBets(prisma, user.id);
    console.log(`${username}: ${bets.length} spel.`);

    let edits: OddsEdit[];
    if (undo) {
      const plan = planOddsUndo(readOddsUndoFile(readFileSync(undo, "utf8"), username), bets);
      edits = plan.edits;
      console.log(`Ångrar ${edits.length} spel. ${plan.skipped.length} rörs inte, de har ändrats eller tagits bort efteråt.`);
    } else {
      edits = await planRepair(bets, before ? new Date(before) : undefined);
    }
    if (!edits.length) return console.log("\nInget att ändra.");
    impact(bets, edits);

    if (!confirm) return console.log(`\nTORRKÖRNING. Inget är skrivet. Lägg till --confirm ${edits.length} för att skriva.`);
    if (confirm !== String(edits.length)) throw new Error(`--confirm ${confirm} stämmer inte: ${edits.length} rader skulle ändras. Inget är skrivet.`);

    if (!undo) {
      const dir = backupDir();
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `kombinationsodds-${username}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(file, oddsUndoFile(username, edits), { flag: "wx" });
      console.log(`\nGamla odds: ${file}\nÅngra: npx tsx scripts/comboOdds.ts --user ${username} --undo "${file}" --confirm ${edits.length}`);
    }
    const n = await applyOdds(prisma, user.id, edits);
    console.log(`\n${n} spel har fått nytt odds. Alla andra odds, insatser, utfall och vinster är kontrollerat oförändrade.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(redact((e as Error).message));
  process.exit(1);
});
