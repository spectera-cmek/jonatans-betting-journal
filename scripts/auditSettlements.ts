/**
 * Avgjorda spel som autorättningen troligen rättade fel. LÄSER BARA — inget i
 * databasen ändras.
 *
 *   npx tsx scripts/auditSettlements.ts                        # lista
 *   npx tsx scripts/auditSettlements.ts --json granskning.json  # även till fil
 *
 * Tar med spel vars senaste (icke återställda) rättning kom från espn/cron och
 * där utfallet inte längre går att bekräfta: kvartslinje, marknad som numera är
 * manuell, annan match/annat resultat, eller en sida som texten motsäger.
 */
import { writeFileSync } from "node:fs";
import { profitUnits, type Outcome } from "../lib/betting";
import { autoGradeBlocker, gradeBet, inferSelection, type AutoGradeBet } from "../lib/grading";
import { espnPath, fetchFinalScore, type FinalScore, type ScoreboardCache } from "../lib/scores";
import { fetchWorldCupData, findWorldCupMatchForBet } from "../lib/worldCup";
import { VM_2026_LEAGUE } from "../lib/betTaxonomy";

export type AuditReason = "kvartslinje" | "marknad" | "match" | "sida";

export interface AuditInput {
  bet: AutoGradeBet & {
    id: string;
    event: string;
    odds: number;
    stakeUnits: number;
    outcome: string;
    profitUnits: number | null;
  };
  /** Latest settlement that has not been undone. */
  settlement: { source: string; toOutcome: string; reason: string | null };
  /** What today's match selection returns; null when no game can be singled out. */
  score: FinalScore | null;
}

export interface AuditRow {
  id: string;
  match: string;
  selection: string;
  line: number | null;
  current: Outcome;
  /** null = går inte att räkna säkert, rätta för hand. */
  expected: Outcome | null;
  diffUnits: number | null;
  reasons: AuditReason[];
}

const AUTO_SOURCES = ["espn", "cron"];
const round4 = (n: number) => Number(n.toFixed(4));

/** The bet as its own text describes it, where that differs from the columns. */
function asTextReads(bet: AuditInput["bet"]): AuditInput["bet"] | null {
  const read = inferSelection(bet.selection, bet.homeTeam, bet.awayTeam);
  if (!read.market || !read.side) return null;
  const differs =
    read.market !== bet.market ||
    read.side !== bet.selectionSide ||
    (read.line != null && read.line !== bet.line);
  if (!differs) return null;
  return {
    ...bet,
    market: read.market,
    selectionSide: read.side,
    line: read.line ?? null,
    marketCategory: read.market === bet.market ? bet.marketCategory : null,
  };
}

export function auditBet({ bet, settlement, score }: AuditInput): AuditRow | null {
  if (!AUTO_SOURCES.includes(settlement.source)) return null;
  // Changed since the automatic grade (imported payout, hand edit): leave it.
  if (bet.outcome !== settlement.toOutcome) return null;

  const reasons: AuditReason[] = [];
  const corrected = asTextReads(bet);
  const target = corrected ?? bet;

  if (target.market !== "h2h" && target.line != null && Math.abs(target.line * 4) % 2 === 1)
    reasons.push("kvartslinje");

  const home = (bet.homeTeam ?? "").trim().toLowerCase();
  const text = bet.selection.trim().toLowerCase();
  const sideContradicted =
    !!corrected ||
    (bet.market === "h2h" && bet.selectionSide === "home" && !!home && !text.includes(home) &&
      autoGradeBlocker(bet) !== null);
  if (sideContradicted) reasons.push("sida");

  const blocked = autoGradeBlocker(target);
  if (blocked && !corrected) reasons.push("marknad");

  const old = settlement.reason?.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (
    !score ||
    score.wentToExtraTime ||
    (old && (Number(old[1]) !== score.homeScore || Number(old[2]) !== score.awayScore))
  )
    reasons.push("match");

  if (!reasons.length) return null;

  const expected = blocked || !score || score.wentToExtraTime ? null : gradeBet(target, score);
  const current = bet.outcome as Outcome;
  if (expected === current) return null;

  const booked = bet.profitUnits ?? profitUnits(current, bet.odds, bet.stakeUnits);
  return {
    id: bet.id,
    match: bet.event,
    selection: bet.selection,
    line: bet.line ?? null,
    current,
    expected,
    diffUnits: expected ? round4(profitUnits(expected, bet.odds, bet.stakeUnits) - booked) : null,
    reasons,
  };
}

export function summarize(rows: AuditRow[]) {
  const byReason: Record<AuditReason, number> = { kvartslinje: 0, marknad: 0, match: 0, sida: 0 };
  for (const row of rows) for (const r of row.reasons) byReason[r] += 1;
  return {
    count: rows.length,
    unknown: rows.filter((r) => r.expected === null).length,
    /** Summan över rader med känt förväntat utfall. */
    diffUnits: round4(rows.reduce((sum, r) => sum + (r.diffUnits ?? 0), 0)),
    byReason,
  };
}

async function main() {
  const jsonAt = process.argv.indexOf("--json");
  const jsonFile = jsonAt === -1 ? null : process.argv[jsonAt + 1];
  if (jsonAt !== -1 && !jsonFile) throw new Error("--json kräver ett filnamn.");

  const { config } = await import("dotenv");
  config({ path: ".env.local" });
  config();
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();

  try {
    const bets = await prisma.bet.findMany({
      where: {
        outcome: { not: "pending" },
        settlements: { some: { source: { in: AUTO_SOURCES }, revertedAt: null } },
      },
      include: { settlements: { where: { revertedAt: null }, orderBy: { createdAt: "desc" }, take: 1 } },
      orderBy: { eventAt: "asc" },
    });
    const candidates = bets.filter((b) => AUTO_SOURCES.includes(b.settlements[0]?.source ?? ""));
    const worldCup = candidates.some((b) => b.league === VM_2026_LEAGUE) ? await fetchWorldCupData() : null;
    const scoreboards: ScoreboardCache = new Map();
    const rows: AuditRow[] = [];

    for (const bet of candidates) {
      let score: FinalScore | null = null;
      const ref = bet.resultProvider === "espn" ? bet.resultEventRef : null;
      if (bet.league === VM_2026_LEAGUE && worldCup) {
        const match = ref
          ? worldCup.matches.find((m) => m.id === ref)
          : findWorldCupMatchForBet(bet, worldCup.matches);
        if (match?.completed && match.homeScore !== null && match.awayScore !== null)
          score = { homeScore: match.homeScore, awayScore: match.awayScore, wentToExtraTime: match.wentToExtraTime };
      } else {
        const path = espnPath(bet.sport, bet.league);
        if (path && bet.eventAt && bet.homeTeam && bet.awayTeam)
          score = await fetchFinalScore(path, bet.eventAt, bet.homeTeam, bet.awayTeam, ref, scoreboards);
      }
      const row = auditBet({ bet, settlement: bet.settlements[0], score });
      if (row) rows.push(row);
    }

    const summary = summarize(rows);
    for (const r of rows) {
      const diff = r.diffUnits === null ? "?" : `${r.diffUnits > 0 ? "+" : ""}${r.diffUnits.toFixed(2)} u`;
      console.log(
        `${r.id} | ${r.match} | ${r.selection} | linje ${r.line ?? "-"} | ${r.current} -> ${r.expected ?? "manuell"} | ${diff} | ${r.reasons.join(", ")}`
      );
    }
    console.log(
      `\n${summary.count} av ${candidates.length} autorättade spel misstänkta (${summary.unknown} utan förväntat utfall). ` +
        `Skillnad ${summary.diffUnits.toFixed(2)} u.`
    );
    console.log(Object.entries(summary.byReason).map(([k, n]) => `${k}: ${n}`).join(" · "));
    if (jsonFile) {
      writeFileSync(jsonFile, JSON.stringify({ summary, rows }, null, 2));
      console.log(`Skrev ${jsonFile}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

// Only when run as a script — the tests import auditBet.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/auditSettlements.ts")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message.split("\n").filter(Boolean).slice(-1)[0] : err);
    process.exitCode = 1;
  });
}
