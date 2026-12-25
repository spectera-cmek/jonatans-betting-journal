import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { notFabricatedWhere, serializeBet, serializeBetList } from "@/lib/types";
import { buildBetData, swedishIso, ValidationError } from "@/lib/betInput";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import type { Prisma } from "@prisma/client";
import { settleBet } from "@/lib/settlement";
import { createOnce, parseSaveId } from "@/lib/createOnce";
import type { Outcome } from "@/lib/betting";

export const dynamic = "force-dynamic";

// Columns for the compact list shape (fields=list). Keep in sync with BetListDTO.
const LIST_SELECT = {
  id: true,
  placedAt: true,
  eventAt: true,
  sport: true,
  league: true,
  event: true,
  homeTeam: true,
  awayTeam: true,
  market: true,
  marketCategory: true,
  marketScope: true,
  eventKind: true,
  tournamentStage: true,
  selection: true,
  selectionSide: true,
  line: true,
  betType: true,
  odds: true,
  closingOdds: true,
  closingSource: true,
  boosted: true,
  stakeUnits: true,
  outcome: true,
  profitUnits: true,
  bookmaker: true,
  resultProvider: true,
  resultEventRef: true,
} as const;

// GET /api/bets — list the current user's bets, newest event first.
//   ?limit=N       cap the number of rows (e.g. the dashboard's recent list)
//   ?fields=list   compact rows without notes/legs/teams (much smaller payload)
export async function GET(req: Request) {
  const userId = getSessionUserId();
  if (!userId) return apiUnauthorized();
  const { searchParams } = new URL(req.url);
  const rawLimit = parseInt(searchParams.get("limit") ?? "", 10);
  const take = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
  // Fiktiva spel räknas inte på någon sida (samma regel som /api/metrics).
  const where: Prisma.BetWhereInput = { userId, ...notFabricatedWhere() };
  const exactFilters = [
    ["league", "league"],
    ["marketCategory", "marketCategory"],
    ["marketScope", "marketScope"],
    ["eventKind", "eventKind"],
    ["tournamentStage", "tournamentStage"],
    ["outcome", "outcome"],
  ] as const;
  for (const [query, field] of exactFilters) {
    const value = searchParams.get(query)?.trim();
    if (value) (where as Record<string, unknown>)[field] = value;
  }
  // A capped list means "the latest bets" (dashboard, add-bet pick-lists), so
  // it goes by when the bet was placed: by eventAt it would open on next
  // season's futures. The full list keeps event order, with undated rows last —
  // Postgres sorts NULL first under DESC, which put 242 undated bets on top and
  // left every dated bet out of the dashboard's "Senaste bets".
  const orderBy = (
    take
      ? [{ placedAt: "desc" }, { createdAt: "desc" }]
      : [{ eventAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }]
  ) as never;

  if (searchParams.get("fields") === "list") {
    // Vilka "singlar" som har flera ben: en egen fråga, så att legs (2,7 MB) inte skickas.
    const [bets, multi] = await Promise.all([
      prisma.bet.findMany({ where, orderBy, take, select: LIST_SELECT }),
      prisma.bet.findMany({ where: { userId, betType: "single", legs: { contains: "},{" } }, select: { id: true } }),
    ]);
    const multiIds = new Set(multi.map((b) => b.id));
    return NextResponse.json(bets.map((b) => serializeBetList(b, multiIds.has(b.id))));
  }
  const bets = await prisma.bet.findMany({ where, orderBy, take });
  return NextResponse.json(bets.map(serializeBet));
}

// POST /api/bets — create a bet.
export async function POST(req: Request) {
  const userId = getSessionUserId();
  if (!userId) return apiUnauthorized();
  try {
    const body = await req.json();
    const data = buildBetData(body, { partial: false });
    // Kvitto-import (parse-screenshot-flödet) skickar med referens + speltid;
    // samma semantik som scripts/agent/logBet.ts.
    if (typeof body.importRef === "string" && body.importRef.trim() !== "") {
      data.importRef = body.importRef.trim();
    }
    if (typeof body.placedAt === "string" && !Number.isNaN(new Date(swedishIso(body.placedAt)).getTime())) {
      data.placedAt = new Date(swedishIso(body.placedAt));
    }
    const requestedOutcome = (data.outcome ?? "pending") as Outcome;
    if (requestedOutcome !== "pending") {
      data.outcome = "pending";
      data.profitUnits = null;
      data.gradedAt = null;
    }
    const once = await createOnce(
      parseSaveId(body.saveId),
      (id) => prisma.bet.create({ data: { ...(data as object), ...(id ? { id } : {}), userId } as never }),
      (id) => prisma.bet.findFirst({ where: { id, userId } })
    );
    let bet = once.row;
    // Already saved by an earlier try whose answer was lost.
    if (once.replayed && bet.outcome === requestedOutcome) {
      return NextResponse.json({ ...serializeBet(bet), replayed: true });
    }
    if (requestedOutcome !== "pending") {
      const result = await settleBet(prisma, {
        betId: bet.id,
        userId,
        outcome: requestedOutcome,
        source: "manual",
        reason: "Betet skapades med ett avgjort resultat",
      });
      bet = result.bet;
    }
    return NextResponse.json(serializeBet(bet), { status: 201 });
  } catch (e) {
    if (e instanceof ValidationError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    console.error(e);
    return NextResponse.json({ error: "Failed to create bet" }, { status: 500 });
  }
}
