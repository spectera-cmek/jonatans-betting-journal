// Vilka Bet365-kuponger tappade importen, och vilka rader fick deras ben? Skriptet
// kan bara läsa. Det finns ingen --confirm.
//
//   BET365_PDF=<utdrag.pdf> npx tsx scripts/bet365MissingSlips.ts --user <namn>

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { redact } from "../lib/backup";
import { combinedOdds, extractRows, parseSlips, slipOutcome, slipToRecord, unknownBetTypes, type Slip } from "../lib/bet365";
import { planMissing, statementTotals } from "../lib/bet365Missing";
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

async function main() {
  const i = process.argv.indexOf("--user");
  const username = i >= 0 ? process.argv[i + 1]?.trim().toLowerCase() : undefined;
  if (!username) throw new Error("--user <namn> krävs.");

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
      console.log(`  ${g.slip.date}  ${g.slip.ref}  ${g.slip.type.padEnd(10)} ben ${now} → ${g.slip.legs.length}  ${g.changes.map((c) => `${c.field}: ${c.from} → ${c.to}`).join(", ") || "bara ben och speltext"}${g.asImported ? "" : "  BENEN ÄR ÄNDRADE EFTER IMPORTEN"}`);
    }

    heading("Rörs inte");
    console.log(`  ${plan.otherMissing.length} kuponger av känd typ finns i utdraget men inte i databasen (netto ${signed(sum(plan.otherMissing, "payoutKr") - sum(plan.otherMissing, "stakeKr"))} kr), t.ex. borttagna dubbletter.`);

    heading("Total vinst");
    const asBet = (b: { outcome: string }) => ({ ...b, outcome: b.outcome as Outcome }) as BetLike;
    const added = missing.map((s) => asBet(slipToRecord(s).data as { outcome: string }));
    const after = bets.map((b) => {
      const g = plan.glued.find((x) => x.bet === b);
      return asBet({ ...b, ...Object.fromEntries((g?.changes ?? []).map((c) => [c.field, c.to])) });
    });
    const totals: [string, BetLike[]][] = [["före", bets.map(asBet)], ["efter", [...after, ...added]]];
    for (const [name, list] of totals) {
      const m = computeMetrics(list);
      console.log(`  ${name.padEnd(6)} ${list.length} spel · ${m.settledBets} avgjorda · ${kr(m.stakedUnits)} u insatt · ${signed(m.profitUnits)} u vinst · ROI ${m.roiPct == null ? "–" : kr(m.roiPct)} %`);
    }
    console.log("\nTORRKÖRNING. Inget är skrivet, skriptet kan inte skriva.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(redact((e as Error).message));
  process.exit(1);
});
