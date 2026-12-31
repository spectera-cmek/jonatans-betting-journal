// Reads and writes the cash book. Every query carries the user's id: a row that
// belongs to someone else does not exist here.

import { cashBookmaker, cashView, parseCashInput, RECENT_DAYS, type CashBet, type CashResponse, type CashRow } from "./cash";
import { ValidationError } from "./betInput";
import { createOnce, parseSaveId } from "./createOnce";
import { parseKr } from "./format";
import { notFabricatedWhere } from "./types";

type StoredRow = Omit<CashRow, "kind"> & { kind: string; userId: string };

/** The part of the Prisma client the cash book uses. */
export interface CashDb {
  cashEntry: {
    findMany(args: { where: { userId: string } }): Promise<StoredRow[]>;
    findFirst(args: {
      where: { userId: string; id?: string; bookmaker?: string };
      orderBy?: { at: "asc" };
    }): Promise<StoredRow | null>;
    create(args: { data: Omit<StoredRow, "id" | "createdAt"> & { id?: string } }): Promise<StoredRow>;
    deleteMany(args: { where: { id: string; userId: string } }): Promise<{ count: number }>;
  };
  bet: { findMany(args: object): Promise<CashBet[]> };
}

const BET_SELECT = {
  bookmaker: true,
  sport: true,
  betType: true,
  eventKind: true,
  stakeUnits: true,
  odds: true,
  outcome: true,
  profitUnits: true,
  placedAt: true,
  eventAt: true,
  gradedAt: true,
  createdAt: true,
  legs: true,
  settlements: {
    where: { revertedAt: null },
    orderBy: { createdAt: "asc" },
    take: 1,
    select: { toGradedAt: true },
  },
} as const;

/** The table is missing until the schema has been pushed. */
export function isTableMissing(db: CashDb, e: unknown): boolean {
  return !db.cashEntry || (e as { code?: string } | null)?.code === "P2021";
}

export async function loadCash(db: CashDb, userId: string, unitKr: number, now: Date): Promise<CashResponse> {
  let rows: CashRow[] = [];
  let ready = true;
  try {
    rows = (await db.cashEntry.findMany({ where: { userId } })) as CashRow[];
  } catch (e) {
    if (!isTableMissing(db, e)) throw e;
    ready = false;
  }
  // Older bets than this moved no money since the first row.
  const from = new Date(
    rows.reduce((t, r) => Math.min(t, r.at.getTime()), now.getTime() - RECENT_DAYS * 24 * 60 * 60 * 1000)
  );
  const bets = await db.bet.findMany({
    where: {
      userId,
      AND: [
        notFabricatedWhere(),
        { OR: [{ outcome: "pending" }, { placedAt: { gte: from } }, { createdAt: { gte: from } }, { gradedAt: { gte: from } }] },
      ],
    },
    select: BET_SELECT,
  });
  return { ready, ...cashView(rows, bets, unitKr, now) };
}

export async function addCash(db: CashDb, userId: string, body: Record<string, unknown>, now: Date): Promise<{ id: string }> {
  const bookmaker = cashBookmaker(body.bookmaker);
  const saveId = parseSaveId(body.saveId);
  const mine = (id: string) => db.cashEntry.findFirst({ where: { id, userId } });
  // A repeat of a save that went through must not be judged as a new row.
  const saved = saveId ? await mine(saveId) : null;
  if (saved) {
    // The first try went through and the form was changed before the second.
    if (saved.kind !== body.kind || saved.bookmaker !== bookmaker || saved.amountKr !== parseKr(body.amountKr)) {
      throw new ValidationError("En första version av raden är redan sparad. Stäng och kontrollera listan.");
    }
    return { id: saved.id };
  }

  const first = await db.cashEntry.findFirst({ where: { userId, bookmaker }, orderBy: { at: "asc" } });
  const data = { ...parseCashInput(body, now, first?.at ?? null), userId };
  const { row } = await createOnce(saveId, (id) => db.cashEntry.create({ data: { ...data, ...(id ? { id } : {}) } }), mine);
  return { id: row.id };
}

export async function removeCash(db: CashDb, userId: string, id: string): Promise<boolean> {
  return (await db.cashEntry.deleteMany({ where: { id, userId } })).count > 0;
}
