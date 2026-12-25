// Kostnadstabellen: vad varje marknad kostar hos varje bolag. Ren modul, används även i webbläsaren.

export const MARKET_COST_KIND = "dataset:kostnad";

export interface MarketCostTable {
  v: 1;
  at: string;
  rows: { key: string; side: "over" | "under" | null; cost: Record<string, { pct: number; n: number }> }[];
}

/** Det av Prisma som publiceringen använder. */
export interface CostWriter {
  syncLog: {
    deleteMany(a: { where: { kind: string } }): unknown;
    create(a: { data: { kind: string; summary: string } }): unknown;
  };
  $transaction(ops: unknown[]): Promise<unknown>;
}

/** Ersätter tabellens rad i SyncLog, så att det alltid finns högst en. */
export async function publishCosts(db: CostWriter, table: MarketCostTable): Promise<void> {
  await db.$transaction([
    db.syncLog.deleteMany({ where: { kind: MARKET_COST_KIND } }),
    db.syncLog.create({ data: { kind: MARKET_COST_KIND, summary: JSON.stringify(table) } }),
  ]);
}
