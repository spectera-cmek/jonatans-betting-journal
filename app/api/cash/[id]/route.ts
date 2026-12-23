import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";
import { removeCash, type CashDb } from "@/lib/cashStore";

export const dynamic = "force-dynamic";

// DELETE /api/cash/:id
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const userId = getSessionUserId();
  if (!userId) return apiUnauthorized();
  try {
    if (await removeCash(prisma as unknown as CashDb, userId, params.id)) return NextResponse.json({ ok: true });
    return NextResponse.json({ error: "Raden finns inte längre." }, { status: 404 });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "Raden kunde inte tas bort." }, { status: 500 });
  }
}
