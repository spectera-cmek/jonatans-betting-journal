import { prisma } from "@/lib/db";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { betsCsv, notFabricatedWhere } from "@/lib/types";
import { dayIso } from "@/lib/time";

export const dynamic = "force-dynamic";

// GET /api/bets/export — download the current user's bet log as CSV.
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) return apiUnauthorized();
  const bets = await prisma.bet.findMany({
    where: { userId, ...notFabricatedWhere() },
    orderBy: [{ eventAt: "desc" }, { createdAt: "desc" }],
  });

  const csv = betsCsv(bets);

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="bets-${dayIso(new Date())}.csv"`,
    },
  });
}
