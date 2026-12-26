// Egna odds mot det rättvista slutpriset, per speltyp och per bolag. Ren modul.

import { headerProblem } from "./betHeader";
import { betMarket, type BetMarket } from "./betMarket";
import { BET_SPORTS } from "./betScope";
import { clvPct, isSettled, settledProfit } from "./betting";
import { closingKind, type ClosingKind } from "./closingKind";
import type { DsSport } from "./dataset/config";
import { MIN_ROI_BETS, type OwnCostBet } from "./marketCost";
import { ANALYSIS_PERIODS, filterByPeriod } from "./periods";

/** Under så många spel hamnar gruppen i Övrigt. */
const MIN_BETS = 10;
const REST = "Övrigt";

const SPORT_NAMES: Record<DsSport, string> = { football: "Fotboll", nba: "NBA", cs2: "CS2" };

export type OwnPriceBet = OwnCostBet & { bookmaker: string | null };

/** Uppmätt och uppskattat pris blandas aldrig; äldre priser räknas inte. */
type PriceKind = Exclude<ClosingKind, "legacy">;

export interface PriceRow {
  label: string;
  kind: PriceKind;
  bets: number;
  stakeUnits: number;
  /** Snittet av odds / rättvist pris − 1, i procent. */
  pct: number;
  /** ±95 %, null för ett ensamt spel. */
  moe: number | null;
  /** Andelen spel med högre odds än det rättvista priset. */
  beatPct: number;
  /** Utfallet för samma spel, null när de är för få. */
  roiPct: number | null;
}

export type PriceView = "type" | "book";
export type OwnPrices = Record<PriceView, PriceRow[]>;

function groupName({ side, subject }: BetMarket): string | null {
  const overUnder = side === "over" ? "över" : side === "under" ? "under" : null;
  if (subject === "player") return overUnder && `spelare ${overUnder}`;
  if (overUnder) return `total ${overUnder}`;
  return side === "home" || side === "away" || side === "draw" ? "lag" : null;
}

/** "NBA, spelare under". null när spelet inte går att läsa till en marknad. */
function betType(b: OwnPriceBet): string | null {
  const sport = BET_SPORTS[b.sport ?? ""];
  const read = betMarket(b);
  if (!sport || !read.ok || headerProblem(b.legs ?? null, read.m.row, read.m.period)) return null;
  const group = groupName(read.m);
  return group && `${SPORT_NAMES[sport]}, ${group}`;
}

interface Priced extends OwnPriceBet {
  kind: PriceKind;
  pct: number;
  type: string | null;
  book: string | null;
}

function priced(b: OwnPriceBet): Priced[] {
  const kind = closingKind(b.closingSource);
  // "},{" = fler än ett ben, som i listrutten.
  if (b.betType !== "single" || b.legs?.includes("},{") || !isSettled(b.outcome)) return [];
  if (b.boosted || !b.closingOdds || b.closingOdds <= 1 || kind === "legacy") return [];
  return [{ ...b, kind, pct: clvPct(b.odds, b.closingOdds), type: betType(b), book: b.bookmaker }];
}

function summary(label: string, rows: Priced[]): PriceRow {
  const n = rows.length;
  const pct = rows.reduce((sum, r) => sum + r.pct, 0) / n;
  const squares = rows.reduce((sum, r) => sum + (r.pct - pct) ** 2, 0);
  const stakeUnits = rows.reduce((sum, r) => sum + r.stakeUnits, 0);
  const net = rows.reduce((sum, r) => sum + settledProfit(r), 0);
  return {
    label,
    kind: rows[0].kind,
    bets: n,
    stakeUnits,
    pct,
    moe: n > 1 ? 1.96 * Math.sqrt(squares / (n - 1) / n) : null,
    beatPct: (rows.filter((r) => r.pct > 0).length / n) * 100,
    roiPct: n >= MIN_ROI_BETS && stakeUnits > 0 ? (net / stakeUnits) * 100 : null,
  };
}

function groupBy(rows: Priced[], name: (r: Priced) => string): Map<string, Priced[]> {
  const groups = new Map<string, Priced[]>();
  for (const r of rows) {
    const group = groups.get(name(r));
    if (group) group.push(r);
    else groups.set(name(r), [r]);
  }
  return groups;
}

/** Bäst pris först. Små grupper och spel utan namn samlas sist i Övrigt. */
function rowsOf(rows: Priced[], view: PriceView): PriceRow[] {
  return (["measured", "estimated"] as const).flatMap((kind) => {
    const groups = [...groupBy(rows.filter((r) => r.kind === kind), (r) => r[view] ?? REST)];
    const own = groups.filter(([label, g]) => label !== REST && g.length >= MIN_BETS);
    const rest = groups.filter((g) => !own.includes(g)).flatMap(([, g]) => g);
    return [
      ...own.map(([label, g]) => summary(label, g)).sort((a, b) => b.pct - a.pct),
      ...(rest.length ? [summary(REST, rest)] : []),
    ];
  });
}

/** Per periodnyckel i ANALYSIS_PERIODS. Varje spel läses en gång. */
export function ownPrices(bets: OwnPriceBet[], now = Date.now()): Record<string, OwnPrices> {
  const read = bets.flatMap(priced);
  return Object.fromEntries(
    ANALYSIS_PERIODS.map((p) => {
      const rows = filterByPeriod(read, p.days, now);
      return [p.key, { type: rowsOf(rows, "type"), book: rowsOf(rows, "book") }];
    }),
  );
}
