import { NextResponse } from "next/server";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MARKET_COST_KIND, parseCostTable } from "@/lib/marketCost";

export const dynamic = "force-dynamic";

// GET /api/market-cost — kostnadstabellen ur SyncLog, null när den inte finns.
export async function GET() {
  if (!getSessionUserId()) return apiUnauthorized();
  const row = await prisma.syncLog.findFirst({ where: { kind: MARKET_COST_KIND }, select: { summary: true } });
  return NextResponse.json(parseCostTable(row?.summary), { headers: { "Cache-Control": "no-store" } });
}
