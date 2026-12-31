import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import { prisma } from "@/lib/db";
import { parseSlipsFromBuffer, importSlips } from "@/lib/bet365";
import { getSessionUserId, apiUnauthorized } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Where the bet365 account-statement PDF is read from. Override with BET365_PDF.
const PDF_PATH = process.env.BET365_PDF || "./statement.pdf";

// GET /api/import/bet365 — report the configured path + freshness for the UI.
export async function GET() {
  if (!(await getSessionUserId())) return apiUnauthorized();
  try {
    const stat = await fs.stat(PDF_PATH);
    return NextResponse.json({
      path: PDF_PATH,
      exists: true,
      modified: stat.mtime.toISOString(),
      sizeKb: Math.round(stat.size / 1024),
    });
  } catch {
    return NextResponse.json({ path: PDF_PATH, exists: false });
  }
}

// POST /api/import/bet365 — parse the PDF and import. Always incremental (settle
// pending + add new). A full reset deletes every bet and is only available from
// the CLI (npm run import:bet365 -- --confirm --wipe).
export async function POST(req: Request) {
  const userId = await getSessionUserId();
  if (!userId) return apiUnauthorized();
  if (new URL(req.url).searchParams.has("wipe")) {
    return NextResponse.json(
      { ok: false, error: "Full återställning finns inte i appen. Ingenting har ändrats." },
      { status: 400 }
    );
  }

  let data: Uint8Array;
  try {
    data = new Uint8Array(await fs.readFile(PDF_PATH));
  } catch {
    return NextResponse.json(
      { ok: false, error: `Hittade ingen PDF på ${PDF_PATH}. Lägg kontoutdraget där, eller sätt BET365_PDF i .env.local.` },
      { status: 400 }
    );
  }

  try {
    const slips = await parseSlipsFromBuffer(data);
    const summary = await importSlips(prisma, slips, { userId });
    return NextResponse.json({ ok: true, ...summary });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}
