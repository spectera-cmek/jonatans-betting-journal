// Kostnadstabellen: vad varje marknad kostar hos varje bolag. Ren modul, används även i webbläsaren.

import { BOOSTED_BET, headerProblem } from "./betHeader";
import { betMarket, type BetText } from "./betMarket";
import { isSettled, settledProfit, type BetLike } from "./betting";
import type { DsSport } from "./dataset/config";
import { MARKET_ROWS } from "./marketKey";
import type { OwnPrices } from "./ownPrice";
import { ANALYSIS_PERIODS, filterByPeriod } from "./periods";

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
export const MIN_ROI_BETS = 20;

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

/** Det av ett eget spel som "Du" räknas på. */
export type OwnCostBet = BetText & BetLike & { betType: string };

export interface OwnRow {
  key: string;
  side: "over" | "under" | null;
  bets: number;
  roiPct: number | null;
}

/** Tabellen och egna spel per periodnyckel i ANALYSIS_PERIODS, alla sporter. */
export interface MarketCost {
  table: MarketCostTable;
  own: Record<string, OwnRow[]>;
  /** Egna odds mot det rättvista slutpriset, i samma svar så att spelen läses en gång. */
  price: Record<string, OwnPrices>;
}

/** Raden spelet hör till. Går det inte att läsa räknas det inte, hellre än att gissa. */
function ownRow(b: OwnCostBet): { key: string; side: "over" | "under" | null } | null {
  // "},{" = fler än ett ben, som i listrutten.
  if (b.betType !== "single" || b.legs?.includes("},{") || !isSettled(b.outcome)) return null;
  const read = betMarket(b);
  if (!read.ok) return null;
  const { row: key, period, side } = read.m;
  const problem = headerProblem(b.legs ?? null, key, period);
  if (problem && problem !== BOOSTED_BET) return null;
  const bySide = MARKET_ROWS.find((r) => r.key === key)?.bySide;
  return { key, side: bySide && (side === "over" || side === "under") ? side : null };
}

function sumRows(bets: (BetLike & { key: string; side: "over" | "under" | null })[]): OwnRow[] {
  const sums = new Map<string, { key: string; side: "over" | "under" | null; bets: number; stake: number; net: number }>();
  for (const b of bets) {
    const sum = sums.get(rowId(b.key, b.side)) ?? { key: b.key, side: b.side, bets: 0, stake: 0, net: 0 };
    sum.bets += 1;
    sum.stake += b.stakeUnits;
    sum.net += settledProfit(b);
    sums.set(rowId(b.key, b.side), sum);
  }
  return [...sums.values()].map(({ key, side, bets: n, stake, net }) => ({
    key,
    side,
    bets: n,
    roiPct: n >= MIN_ROI_BETS && stake > 0 ? (net / stake) * 100 : null,
  }));
}

/** Egna avgjorda singlar per period och rad. Varje spel läses en gång. */
export function ownRows(bets: OwnCostBet[], now = Date.now()): Record<string, OwnRow[]> {
  const read = bets.flatMap((b) => {
    const row = ownRow(b);
    return row ? [{ ...b, ...row }] : [];
  });
  return Object.fromEntries(ANALYSIS_PERIODS.map((p) => [p.key, sumRows(filterByPeriod(read, p.days, now))]));
}

/** Tabellens marknader för sporten plus egna spels marknader som saknas där. Flest egna spel först. */
export function costRows(t: MarketCostTable, own: OwnRow[], sport: DsSport): CostRow[] {
  const mine = new Map(own.filter((o) => o.key.startsWith(`${sport}.`)).map((o) => [rowId(o.key, o.side), o]));
  const published = t.rows.filter((r) => r.key.startsWith(`${sport}.`));
  const known = new Set(published.map((r) => rowId(r.key, r.side)));
  const missing = [...mine.values()].filter((o) => !known.has(rowId(o.key, o.side))).map((o) => ({ key: o.key, side: o.side, cost: {} }));

  return [...published, ...missing]
    .map(({ key, side, cost }: MarketCostTable["rows"][number]): CostRow => {
      const sum = mine.get(rowId(key, side));
      return {
        key,
        side,
        label: marketLabel(key, side),
        cost: Object.fromEntries(COST_BOOKS.map((book) => [book, cost[book]?.pct ?? null])),
        uncertain: COST_BOOKS.filter((book) => (cost[book]?.moe ?? -Infinity) > cost[book]?.pct),
        own: { bets: sum?.bets ?? 0, roiPct: sum?.roiPct ?? null },
      };
    })
    .sort((a, b) => b.own.bets - a.own.bets);
}
