// Vilka Bet365-kombinationer får nytt odds när byggen och avklippta odds räknas
// rätt, och vad händer med snittodds och oddsspann? Skriptet kan bara läsa. Det
// finns ingen --confirm.
//
//   BET365_PDF=<utdrag.pdf> npx tsx scripts/comboOdds.ts --user <namn>

import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { redact } from "../lib/backup";
import { combinedOdds, parseSlipsFromBuffer } from "../lib/bet365";
import { oldOdds } from "../lib/bet365Missing";
import { breakdownBy, computeMetrics, hasRealOdds, PLACEHOLDER_ODDS, type BetLike, type Breakdown, type Outcome } from "../lib/betting";
import { payoutCheck, planComboOdds, type PayoutCheck } from "../lib/comboOdds";
import { FABRICATED_TAG } from "../lib/dataQuality";
import { oddsBandKey } from "../lib/edge";

const num = (n: number | null, d = 2) => (n == null ? "–" : n.toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = (a: number, b: number) => `${num(b ? (a / b) * 100 : null, 1)} %`;
const heading = (s: string) => console.log(`\n=== ${s} ===`);

async function main() {
  const i = process.argv.indexOf("--user");
  const username = i >= 0 ? process.argv[i + 1]?.trim().toLowerCase() : undefined;
  if (!username) throw new Error("--user <namn> krävs.");

  const prisma = new PrismaClient();
  try {
    const load = async () => {
      const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
      if (!user) throw new Error(`Kontot ${username} finns inte.`);
      return prisma.bet.findMany({ where: { userId: user.id }, orderBy: { placedAt: "asc" } });
    };
    const [slips, bets] = await Promise.all([
      parseSlipsFromBuffer(new Uint8Array(readFileSync(process.env.BET365_PDF || "./statement.pdf"))),
      load(),
    ]);
    const plan = planComboOdds(slips, bets);

    heading("Facit: utbetalning mot odds i vunna kombinationer utan annullerade ben");
    const check = (name: string, c: PayoutCheck) =>
      console.log(`  ${name.padEnd(6)} ${c.won} vunna · odds på ${c.known} · träff ${c.hits} (${pct(c.hits, c.known)}) · för lågt ${c.low} · för högt ${c.high} · okänt ${c.won - c.known}`);
    check("före", payoutCheck(slips, (s) => (s.legs.some((l) => l.odds) ? oldOdds(s) : null)));
    check("efter", payoutCheck(slips, combinedOdds));
    console.log("  träff = 1 % under till 10 % över oddset; vinstboostar ger lite mer");

    heading(`Rader som får nytt odds: ${plan.changes.length}`);
    const kinds = [
      ["bygge", "ett bygge räknas en gång"],
      ["utbetalning", "vunna utan läsbart odds: utbetalning delat med insats"],
      ["okänt", `förlorade eller återbetalda utan läsbart odds: platshållaren ${num(PLACEHOLDER_ODDS)}`],
    ] as const;
    for (const [why, text] of kinds) {
      const list = plan.changes.filter((c) => c.why === why);
      console.log(`  ${String(list.length).padStart(4)}  ${text} (lägre ${list.filter((c) => c.to < c.from).length}, högre ${list.filter((c) => c.to > c.from).length})`);
    }
    heading("Rörs inte");
    console.log(`  ${String(plan.unchanged).padStart(4)}  har redan rätt odds`);
    console.log(`  ${String(plan.glued.length).padStart(4)}  har påklistrade ben från en annan kupong`);
    console.log(`  ${String(plan.edited.length).padStart(4)}  har ett annat odds än importen skrev`);
    console.log(`  ${String(plan.open.length).padStart(4)}  var öppna i utdraget och saknar läsbart odds`);

    // Samma urval som appen: påhittade spel bort, platshållare utanför oddsmåtten.
    const to = new Map(plan.changes.map((c) => [c.bet.id, c.to]));
    const before = bets.filter((b) => !b.notes?.includes(FABRICATED_TAG)).map((b) => ({ ...b, outcome: b.outcome as Outcome }));
    const after = before.map((b) => ({ ...b, odds: to.get(b.id) ?? b.odds }));
    const combos = new Set(slips.filter((s) => s.type !== "Singlar").map((s) => s.ref));
    const isCombo = (b: (typeof before)[number]) => combos.has(b.importRef ?? b.notes ?? "");
    const year = (b: (typeof before)[number]) => +(b.eventAt ?? b.placedAt) >= Date.now() - 365 * 864e5;
    // Utan läsbart odds lämnar förlusterna spannen men vinsterna stannar. "Rättvist"
    // tar bort båda, så att skillnaden mot "efter" visar hur mycket ROI förskönas.
    const unread = new Set(plan.changes.filter((c) => c.why !== "bygge").map((c) => c.bet.id));
    const profitOf = (why: string) => plan.changes.filter((c) => c.why === why).reduce((a, c) => a + (c.bet.profitUnits ?? 0), 0);
    heading("Snedhet i oddsspannen");
    console.log(`  utan läsbart odds: ${num(profitOf("okänt"), 1)} u lämnar spannen, ${num(profitOf("utbetalning"), 1)} u stannar`);

    const names = ["före", "efter", "rättvist"];
    const groups = [["Alla spel", () => true], ["Senaste 12 månaderna", year], ["Kombinationerna i utdraget", isCombo]] as const;
    for (const [title, keep] of groups) {
      const sides = [before, after, after.filter((b) => !unread.has(b.id))].map((l) => l.filter(keep)).map((all) => ({ all, real: all.filter(hasRealOdds) }));
      heading(title);
      sides.forEach(({ all, real }, k) => {
        const m = computeMetrics(real);
        console.log(`  ${names[k].padEnd(9)} snittodds ${num(m.avgOdds).padStart(6)} · median ${num(m.medianOdds)} · platshållare ${all.length - real.length} · vinst ${num(computeMetrics(all).profitUnits)} u`);
      });
      const bands = sides.map(({ real }) => new Map(breakdownBy(real, (x: BetLike) => oddsBandKey(x.odds)).map((r) => [r.key, r])));
      console.log(`  ${"".padEnd(16)}${names.map((n) => `${n}: antal, vinst, ROI`.padEnd(30)).join("")}`);
      for (const key of [...new Set(bands.flatMap((b) => [...b.keys()]))].sort()) {
        const cell = (r?: Breakdown) => `${String(r?.bets ?? 0).padStart(5)} ${num(r?.profitUnits ?? 0, 1).padStart(8)} u ${num(r?.roiPct ?? null, 1).padStart(6)} %`;
        console.log(`  ${key.padEnd(16)}${bands.map((b) => cell(b.get(key)).padEnd(30)).join("")}`);
      }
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
