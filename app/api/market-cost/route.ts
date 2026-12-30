import { NextResponse } from "next/server";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { BET_SPORTS } from "@/lib/betScope";
import { prisma } from "@/lib/db";
import { MARKET_COST_KIND, ownRows, parseCostTable, type MarketCost } from "@/lib/marketCost";
import { ownPrices, type OwnPriceBet } from "@/lib/ownPrice";
import { notFabricatedWhere } from "@/lib/types";

export const dynamic = "force-dynamic";

// Det betMarket, rubriken och summeringen läser. legs stannar på servern.
const OWN_SELECT = {
  sport: true,
  league: true,
  event: true,
  homeTeam: true,
  awayTeam: true,
  market: true,
  marketCategory: true,
  marketScope: true,
  eventKind: true,
  selection: true,
  selectionSide: true,
  line: true,
  legs: true,
  betType: true,
  odds: true,
  closingOdds: true,
  closingSource: true,
  boosted: true,
  bookmaker: true,
  stakeUnits: true,
  outcome: true,
  profitUnits: true,
  eventAt: true,
  placedAt: true,
} as const;

// GET /api/market-cost — kostnadstabellen ur SyncLog, egna spel per marknad och egna priser mot slutpriset.
// null när tabellen inte finns.
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) return apiUnauthorized();
  const row = await prisma.syncLog.findFirst({ where: { kind: MARKET_COST_KIND }, select: { summary: true } });
  const table = parseCostTable(row?.summary);
  let body: MarketCost | null = null;
  if (table) {
    const bets = (await prisma.bet.findMany({
      where: {
        userId,
        betType: "single",
        sport: { in: Object.keys(BET_SPORTS) },
        outcome: { not: "pending" },
        ...notFabricatedWhere(),
      },
      select: OWN_SELECT,
    })) as OwnPriceBet[];
    body = { table, own: ownRows(bets), price: ownPrices(bets) };
  }
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
