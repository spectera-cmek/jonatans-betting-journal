// Per-bet CLV orchestration via OddsPortal scrape.

import type { PrismaClient } from "@prisma/client";
import { prisma as defaultPrisma } from "./db";
import { clvPct } from "./betting";
import { protectsPrice } from "./closingKind";
import { parseHomeAway } from "./eventLink";
import { scrapeClosingForBet } from "./oddsPortal";

export interface ClvScrapeResult {
  ok: boolean;
  closingOdds: number | null;
  clvPct: number | null;
  bookmakerUsed: string | null;
  matchUrl: string | null;
  provisional: boolean;
  code?: string;
  detail: string;
}

/** Inget skrevs: spelet har ett skyddat pris eller ändrades under hämtningen. */
function unwritten(code: "has_fair" | "changed", detail: string): ClvScrapeResult {
  return {
    ok: false,
    closingOdds: null,
    clvPct: null,
    bookmakerUsed: null,
    matchUrl: null,
    provisional: false,
    code,
    detail,
  };
}

export async function fetchClvForBet(
  betId: string,
  opts?: { userId?: string; prisma?: PrismaClient }
): Promise<ClvScrapeResult> {
  const prisma = opts?.prisma ?? defaultPrisma;
  const bet = await prisma.bet.findFirst({
    where: {
      id: betId,
      ...(opts?.userId ? { userId: opts.userId } : {}),
    },
  });

  if (!bet) {
    return {
      ok: false,
      closingOdds: null,
      clvPct: null,
      bookmakerUsed: null,
      matchUrl: null,
      provisional: false,
      code: "missing_fields",
      detail: "Betet hittades inte.",
    };
  }

  if (!(bet.odds > 1)) {
    return {
      ok: false,
      closingOdds: null,
      clvPct: null,
      bookmakerUsed: null,
      matchUrl: null,
      provisional: false,
      code: "missing_fields",
      detail: "Betet saknar giltiga odds.",
    };
  }

  if (bet.boosted) {
    return {
      ok: false,
      closingOdds: null,
      clvPct: null,
      bookmakerUsed: null,
      matchUrl: null,
      provisional: false,
      code: "boosted",
      detail: "Boostade odds har ingen CLV.",
    };
  }

  if (protectsPrice(bet.closingOdds, bet.closingSource)) {
    return unwritten("has_fair", "Spelet har redan ett rättvist eller uppskattat pris, som inte skrivs över. Ladda om sidan.");
  }

  const parsed = parseHomeAway(bet.event);
  const homeTeam = bet.homeTeam || parsed?.home || null;
  const awayTeam = bet.awayTeam || parsed?.away || null;

  if (!homeTeam && !awayTeam && !bet.event?.trim()) {
    return {
      ok: false,
      closingOdds: null,
      clvPct: null,
      bookmakerUsed: null,
      matchUrl: null,
      provisional: false,
      code: "missing_fields",
      detail: "Saknar event/lag — kan inte söka på OddsPortal.",
    };
  }

  const scraped = await scrapeClosingForBet({
    sport: bet.sport,
    league: bet.league,
    event: bet.event,
    homeTeam,
    awayTeam,
    eventAt: bet.eventAt,
    placedAt: bet.placedAt,
    market: bet.market,
    marketCategory: bet.marketCategory,
    marketScope: bet.marketScope,
    selection: bet.selection,
    selectionSide: bet.selectionSide,
    line: bet.line,
    bookmaker: bet.bookmaker,
  });

  if (!scraped.ok || scraped.closingOdds == null || !(scraped.closingOdds > 1)) {
    return {
      ok: false,
      closingOdds: null,
      clvPct: null,
      bookmakerUsed: scraped.bookmakerUsed,
      matchUrl: scraped.matchUrl,
      provisional: scraped.provisional,
      code: scraped.code,
      detail: scraped.detail,
    };
  }

  // Källan i villkoret: hann price-bets skriva under hämtningen så står det kvar.
  const { count } = await prisma.bet.updateMany({
    where: { id: bet.id, closingSource: bet.closingSource },
    data: { closingOdds: scraped.closingOdds, closingSource: "oddsportal" },
  });
  if (count === 0) return unwritten("changed", "Spelet ändrades under hämtningen. Ladda om sidan.");

  const pct = clvPct(bet.odds, scraped.closingOdds);
  return {
    ok: true,
    closingOdds: scraped.closingOdds,
    clvPct: pct,
    bookmakerUsed: scraped.bookmakerUsed,
    matchUrl: scraped.matchUrl,
    provisional: scraped.provisional,
    detail: scraped.detail,
  };
}
