// Lägger in Bet365-kuponger som importen tappade och tar bort deras ben från
// raderna som fick dem.
//
//   npx tsx scripts/bet365MissingSlips.ts --user <namn>                  # torrkörning
//   npx tsx scripts/bet365MissingSlips.ts --user <namn> --confirm        # skriver
//   npx tsx scripts/bet365MissingSlips.ts --user <namn> --undo <fil>     # torrkörning av ångra
//   npx tsx scripts/bet365MissingSlips.ts --user <namn> --undo <fil> --confirm
//
// Utdraget läses från BET365_PDF, annars ./statement.pdf. Före skrivning sparas
// ändringarna och de gamla värdena i huvudmappens .claude/backups/. Allt skrivs i
// en transaktion som kontrollerar att inga andra spel har fått andra pengar.

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { redact } from "../lib/backup";
import { combinedOdds, extractRows, parseSlips, slipOutcome, unknownBetTypes, type Slip } from "../lib/bet365";
import { applyRepair, buildRepair, planMissing, readRepairFile, repairFile, statementTotals, undoRepair } from "../lib/bet365Missing";
import { computeMetrics, type BetLike, type Outcome } from "../lib/betting";

const kr = (n: number) => n.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n: number) => (n > 0 ? "+" : "") + kr(n);
const heading = (s: string) => console.log(`\n=== ${s} ===`);
const sum = (slips: Slip[], key: "stakeKr" | "payoutKr") => slips.reduce((a, s) => a + s[key], 0);
const line = (slips: Slip[]) => {
  const [stake, payout] = [sum(slips, "stakeKr"), sum(slips, "payoutKr")];
  return `${String(slips.length).padStart(5)} st  insats ${kr(stake).padStart(11)}  utbetalt ${kr(payout).padStart(11)}  netto ${signed(payout - stake).padStart(10)} kr`;
};
function grouped(slips: Slip[], keyOf: (s: Slip) => string) {
  const groups = new Map<string, Slip[]>();
  for (const s of slips) groups.set(keyOf(s), [...(groups.get(keyOf(s)) ?? []), s]);
  for (const [k, list] of [...groups].sort(([a], [b]) => a.localeCompare(b, "sv", { numeric: true }))) console.log(`  ${k.padEnd(10)}${line(list)}`);
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (i >= 0 && (!v || v.startsWith("--"))) throw new Error(`${name} kräver ett värde.`);
  return v;
};
function backupDir(): string {
  const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  return join(dirname(git), ".claude", "backups");
}

async function undo(file: string, username: string, confirm: boolean) {
  const repair = readRepairFile(readFileSync(file, "utf8"), username);
  console.log(`Ångra: ${repair.inserts.length} inlagda kuponger tas bort, ${repair.updates.length} rader får tillbaka sina gamla värden.`);
  if (!confirm) return console.log("TORRKÖRNING. Inget är skrivet. Lägg till --confirm för att skriva.");
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    if (!user) throw new Error(`Kontot ${username} finns inte.`);
    const done = await undoRepair(prisma, user.id, repair);
    console.log(`Klart: ${done.removed} borttagna, ${done.restored} återställda.`);
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const username = arg("--user")?.trim().toLowerCase();
  const confirm = process.argv.includes("--confirm");
  if (!username) throw new Error("--user <namn> krävs.");
  const file = arg("--undo");
  if (file) return undo(file, username, confirm);

  const rows = await extractRows(new Uint8Array(readFileSync(process.env.BET365_PDF || "./statement.pdf")));
  const slips = parseSlips(rows);

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    if (!user) throw new Error(`Kontot ${username} finns inte.`);
    const bets = await prisma.bet.findMany({ where: { userId: user.id }, orderBy: { placedAt: "asc" } });
    const plan = planMissing(slips, bets);
    const missing = plan.missing.map((m) => m.slip);

    heading("Utdraget mot sina egna summor");
    const total = statementTotals(rows);
    console.log(`  i listan    ${line(slips)}`);
    console.log(`  utan de tappade ${line(slips.filter((s) => !missing.includes(s)))}`);
    if (total.stakeKr != null && total.payoutKr != null) {
      console.log(`  i huvudet   insatser ${kr(total.stakeKr)}  utbetalningar ${kr(total.payoutKr)}`);
      console.log(`  listan minus huvudet: ${signed(sum(slips, "stakeKr") - total.stakeKr)} och ${signed(sum(slips, "payoutKr") - total.payoutKr)} kr (bonusfinansierade spel står bara i listan)`);
    }
    const unknown = Object.entries(unknownBetTypes(slips));
    console.log(`  okända typer: ${unknown.map(([t, n]) => `${t} (${n})`).join(", ") || "inga"}`);

    heading("Tappade kuponger");
    grouped(missing, (s) => s.type);
    console.log(`  ${"Summa".padEnd(10)}${line(missing)}`);
    heading("Tappade per år");
    grouped(missing, (s) => s.date.slice(6, 10));
    heading("Varje tappad kupong");
    for (const { slip: s, lookalikes } of plan.missing) {
      const odds = combinedOdds(s);
      console.log(
        `  ${s.date}  ${s.ref}  ${s.type.padEnd(7)}${String(s.legs.length).padStart(3)} ben  insats ${kr(s.stakeKr).padStart(8)}  utbetalt ${kr(s.payoutKr).padStart(8)}  ${slipOutcome(s).padEnd(9)}  odds ${odds == null ? "okänt" : kr(odds)}${lookalikes.length ? `  MÖJLIG DUBBLETT: ${lookalikes.map((b) => b.id).join(", ")}` : ""}`
      );
    }

    heading(`Rader med påklistrade ben: ${plan.glued.length}`);
    for (const g of plan.glued) {
      const now = JSON.parse(g.bet.legs ?? "[]").length;
      console.log(`  ${g.slip.date}  ${g.slip.ref}  ${g.slip.type.padEnd(10)} ben ${now} → ${g.slip.legs.length}  ${g.changes.filter((c) => c.field !== "selection").map((c) => `${c.field}: ${c.from} → ${c.to}`).join(", ") || "bara ben och speltext"}${g.asImported ? "" : "  ÄNDRAD FÖR HAND EFTER IMPORTEN"}`);
    }

    heading("Rörs inte");
    console.log(`  ${plan.otherMissing.length} kuponger av känd typ finns i utdraget men inte i databasen (netto ${signed(sum(plan.otherMissing, "payoutKr") - sum(plan.otherMissing, "stakeKr"))} kr), t.ex. borttagna dubbletter.`);

    if (!missing.length && !plan.glued.length) return console.log("\nInget att rätta.");
    const repair = buildRepair(plan);

    heading("Total vinst");
    const asBet = (b: { outcome: string }) => ({ ...b, outcome: b.outcome as Outcome }) as BetLike;
    const added = repair.inserts.map((r) => asBet(r as { outcome: string }));
    const after = bets.map((b) => {
      const g = plan.glued.find((x) => x.bet === b);
      return asBet({ ...b, ...Object.fromEntries((g?.changes ?? []).map((c) => [c.field, c.to])) });
    });
    const totals: [string, BetLike[]][] = [["före", bets.map(asBet)], ["efter", [...after, ...added]]];
    for (const [name, list] of totals) {
      const m = computeMetrics(list);
      console.log(`  ${name.padEnd(6)} ${list.length} spel · ${m.settledBets} avgjorda · ${kr(m.stakedUnits)} u insatt · ${signed(m.profitUnits)} u vinst · ROI ${m.roiPct == null ? "–" : kr(m.roiPct)} %`);
    }
    if (!confirm) return console.log("\nTORRKÖRNING. Inget är skrivet. Lägg till --confirm för att skriva.");

    const dir = backupDir();
    mkdirSync(dir, { recursive: true });
    const saved = join(dir, `bet365-kuponger-${username}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(saved, repairFile(username, repair), { flag: "wx" });
    console.log(`\nGamla värden: ${saved}\nÅngra: npx tsx scripts/bet365MissingSlips.ts --user ${username} --undo "${saved}" --confirm`);
    const done = await applyRepair(prisma, user.id, repair);
    console.log(`\n${done.inserted} kuponger inlagda, ${done.updated} rader rättade. Pengarna på alla andra spel är kontrollerat oförändrade.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(redact((e as Error).message));
  process.exit(1);
});
