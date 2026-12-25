// Kostnadstabellen: vad varje marknad kostar hos varje bolag. Ren modul, används även i webbläsaren.

export const MARKET_COST_KIND = "dataset:kostnad";

export interface MarketCostTable {
  v: 1;
  at: string;
  rows: { key: string; side: "over" | "under" | null; cost: Record<string, { pct: number; n: number; /** ±95 %, när kostnaden är räknad på utfall. */ moe?: number }> }[];
}

/** Det av Prisma som publiceringen använder. */
export interface CostWriter {
  syncLog: {
    findFirst(a: { where: { kind: string } }): PromiseLike<{ summary: string | null } | null>;
    deleteMany(a: { where: { kind: string } }): unknown;
    create(a: { data: { kind: string; summary: string } }): unknown;
  };
  $transaction(ops: unknown[]): Promise<unknown>;
}

/** Stoppar när en körning skulle ersätta något med under hälften så många rader. */
export function refuseShrink(what: string, before: number, after: number, force = false): void {
  if (!force && after * 2 < before) throw new Error(`${what}: ${after} rader mot ${before} förut, skrivs inte över (--force tvingar lokalt)`);
}

function publishedRows(summary: string | null | undefined): number {
  try {
    return (JSON.parse(summary ?? "") as MarketCostTable).rows.length;
  } catch {
    return 0;
  }
}

/** Ersätter tabellens rad i SyncLog, så att det alltid finns högst en. Vägrar en tom eller stympad tabell. */
export async function publishCosts(db: CostWriter, table: MarketCostTable): Promise<void> {
  if (!table.rows.length) throw new Error("tabellen är tom: inget publiceras");
  const published = publishedRows((await db.syncLog.findFirst({ where: { kind: MARKET_COST_KIND } }))?.summary);
  if (table.rows.length * 2 < published) {
    throw new Error(`tabellen har ${table.rows.length} rader mot ${published} publicerade: inget publiceras`);
  }
  await db.$transaction([
    db.syncLog.deleteMany({ where: { kind: MARKET_COST_KIND } }),
    db.syncLog.create({ data: { kind: MARKET_COST_KIND, summary: JSON.stringify(table) } }),
  ]);
}
