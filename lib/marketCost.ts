// Kostnadstabellen: vad varje marknad kostar hos varje bolag. Ren modul, används även i webbläsaren.

import { betMarket } from "./betMarket";
import { BET_SPORTS } from "./betScope";
import { isSettled, settledProfit } from "./betting";
import type { DsSport } from "./dataset/config";
import { MARKET_ROWS } from "./marketKey";
import type { BetListDTO } from "./types";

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

/* ------------------------------- på Insikter ------------------------------ */

/** Kolumnerna, Pinnacle sist som måttstock. unibet.se finns i tabellen men visas aldrig. */
export const COST_BOOKS = ["svenskaspel", "coolbet", "expekt.se", "mrgreen", "nordicbet", "pinnacle"];
/** Under så många avgjorda spel säger ROI ingenting. */
const MIN_ROI_BETS = 20;

export interface CostRow {
  key: string;
  side: "over" | "under" | null;
  label: string;
  cost: Record<string, number | null>;
  /** Bolag vars felmarginal är större än kostnaden: talet går inte att skilja från noll. */
  uncertain: string[];
  own: { bets: number; roiPct: number | null };
}

/** Tabellen ur SyncLog-raden, eller null när den inte går att tolka. */
export function parseCostTable(summary: string | null | undefined): MarketCostTable | null {
  try {
    const t = JSON.parse(summary ?? "") as MarketCostTable;
    const ok = t.v === 1 && typeof t.at === "string" && t.rows.every((r) => typeof r.key === "string" && typeof r.cost === "object" && r.cost !== null);
    return ok ? t : null;
  } catch {
    return null;
  }
}

/** "Poäng, under". En okänd nyckel visas som den är. */
export function marketLabel(key: string, side: "over" | "under" | null): string {
  const label = MARKET_ROWS.find((r) => r.key === key)?.label ?? key;
  return side ? `${label}, ${side === "over" ? "över" : "under"}` : label;
}

/** Billigaste bolaget att spela hos. Pinnacle och osäkra tal räknas inte. */
export function cheapestBook(row: CostRow): string | null {
  let best: string | null = null;
  for (const book of COST_BOOKS) {
    const pct = row.cost[book];
    if (book === "pinnacle" || pct == null || row.uncertain.includes(book)) continue;
    if (best === null || pct < row.cost[best]!) best = book;
  }
  return best;
}

const rowId = (key: string, side: "over" | "under" | null) => `${key}|${side ?? ""}`;

/** Egna avgjorda singlar per rad. Spel som inte går att läsa räknas inte, hellre än att gissa. */
function ownByRow(bets: BetListDTO[], sport: DsSport) {
  const own = new Map<string, { key: string; side: "over" | "under" | null; bets: number; stake: number; net: number }>();
  for (const b of bets) {
    if (b.betType !== "single" || b.multiLeg || !isSettled(b.outcome) || BET_SPORTS[b.sport ?? ""] !== sport) continue;
    const read = betMarket(b);
    if (!read.ok) continue;
    const { row: key, side: played } = read.m;
    const bySide = MARKET_ROWS.find((r) => r.key === key)?.bySide;
    const side = bySide && (played === "over" || played === "under") ? played : null;
    const sum = own.get(rowId(key, side)) ?? { key, side, bets: 0, stake: 0, net: 0 };
    sum.bets += 1;
    sum.stake += b.stakeUnits;
    sum.net += settledProfit(b);
    own.set(rowId(key, side), sum);
  }
  return own;
}

/** Tabellens marknader för sporten plus egna spels marknader som saknas där. Flest egna spel först. */
export function costRows(t: MarketCostTable, bets: BetListDTO[], sport: DsSport): CostRow[] {
  const own = ownByRow(bets, sport);
  const published = t.rows.filter((r) => r.key.startsWith(`${sport}.`));
  const known = new Set(published.map((r) => rowId(r.key, r.side)));
  const missing = [...own.values()].filter((o) => !known.has(rowId(o.key, o.side))).map((o) => ({ key: o.key, side: o.side, cost: {} }));

  return [...published, ...missing]
    .map(({ key, side, cost }: MarketCostTable["rows"][number]): CostRow => {
      const sum = own.get(rowId(key, side));
      return {
        key,
        side,
        label: marketLabel(key, side),
        cost: Object.fromEntries(COST_BOOKS.map((book) => [book, cost[book]?.pct ?? null])),
        uncertain: COST_BOOKS.filter((book) => (cost[book]?.moe ?? -Infinity) > cost[book]?.pct),
        own: {
          bets: sum?.bets ?? 0,
          roiPct: sum && sum.bets >= MIN_ROI_BETS && sum.stake > 0 ? (sum.net / sum.stake) * 100 : null,
        },
      };
    })
    .sort((a, b) => b.own.bets - a.own.bets);
}
