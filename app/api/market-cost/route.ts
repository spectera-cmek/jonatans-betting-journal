import { NextResponse } from "next/server";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { BET_SPORTS } from "@/lib/betScope";
import { prisma } from "@/lib/db";
import { MARKET_COST_KIND, ownRows, parseCostTable, type MarketCost, type OwnCostBet } from "@/lib/marketCost";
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
  stakeUnits: true,
  outcome: true,
  profitUnits: true,
  eventAt: true,
  placedAt: true,
} as const;

// GET /api/market-cost — kostnadstabellen ur SyncLog och egna spel per marknad.
// null när tabellen inte finns.
export async function GET() {
  const userId = getSessionUserId();
  if (!userId) return apiUnauthorized();
  const row = await prisma.syncLog.findFirst({ where: { kind: MARKET_COST_KIND }, select: { summary: true } });
  const table = parseCostTable(row?.summary);
  let body: MarketCost | null = null;
  if (table) {
    const bets = await prisma.bet.findMany({
      where: {
        userId,
        betType: "single",
        sport: { in: Object.keys(BET_SPORTS) },
        outcome: { not: "pending" },
        ...notFabricatedWhere(),
      },
      select: OWN_SELECT,
    });
    body = { table, own: ownRows(bets as OwnCostBet[]) };
  }
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
