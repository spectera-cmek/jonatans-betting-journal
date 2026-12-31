import { NextResponse } from "next/server";
import { prisma, getSettings } from "@/lib/db";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { ValidationError } from "@/lib/betInput";
import { addCash, isTableMissing, loadCash, type CashDb } from "@/lib/cashStore";

export const dynamic = "force-dynamic";

const db = prisma as unknown as CashDb;

// GET /api/cash — what each bookmaker should hold, and every row behind it.
export async function GET() {
  const userId = await getSessionUserId();
  if (!userId) return apiUnauthorized();
  try {
    const { unitValue } = await getSettings(userId);
    return NextResponse.json(await loadCash(db, userId, unitValue, new Date()));
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Kassaboken kunde inte läsas." }, { status: 500 });
  }
}

// POST /api/cash — { kind, bookmaker, amountKr, at?, saveId? }
export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) return apiUnauthorized();
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Uppgifterna gick inte att läsa." }, { status: 400 });
  }
  try {
    return NextResponse.json(await addCash(db, userId, body as Record<string, unknown>, new Date()), { status: 201 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (isTableMissing(db, e)) {
      return NextResponse.json({ error: "Kassabokens tabell är inte skapad i databasen än." }, { status: 503 });
    }
    console.error(e);
    return NextResponse.json({ error: "Raden kunde inte sparas." }, { status: 500 });
  }
}
