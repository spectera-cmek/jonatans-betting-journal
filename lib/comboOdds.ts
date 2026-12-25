// Vilka importerade Bet365-kombinationer får nytt odds när byggen och avklippta
// odds räknas rätt (combinedOdds)? Bara läsning; används av scripts/comboOdds.ts.

import { combinedOdds, effectiveOdds, slipOutcome, type Slip } from "./bet365";
import { oldOdds, planMissing, type StoredBet } from "./bet365Missing";

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

export interface OddsChange<T> {
  bet: T;
  slip: Slip;
  from: number;
  to: number;
  why: "bygge" | "utbetalning" | "okänt"; // varifrån det nya oddset kommer
}
export interface ComboOddsPlan<T> {
  changes: OddsChange<T>[];
  unchanged: number;
  edited: T[]; // oddset är inte det importen skrev: rörs inte
  glued: T[]; // ben från en annan kupong är påklistrade: rättas för sig
  open: T[]; // öppen i utdraget och okänt odds: utbetalningen står inte där
}

/** Kupongerna måste ligga i utdragets ordning, se planMissing. */
export function planComboOdds<T extends StoredBet>(slips: Slip[], bets: T[]): ComboOddsPlan<T> {
  const byRef = new Map(bets.map((b) => [b.importRef ?? b.notes, b]));
  const glued = new Set(planMissing(slips, bets).glued.map((g) => g.bet));
  const plan: ComboOddsPlan<T> = { changes: [], unchanged: 0, edited: [], glued: [], open: [] };
  for (const slip of slips) {
    const bet = byRef.get(slip.ref);
    if (!bet || slip.type === "Singlar") continue;
    const to = effectiveOdds(slip);
    const known = combinedOdds(slip) != null;
    if (glued.has(bet)) plan.glued.push(bet);
    else if (same(bet.odds, to)) plan.unchanged++;
    else if (!same(bet.odds, oldOdds(slip))) plan.edited.push(bet);
    else if (!known && slipOutcome(slip) === "pending") plan.open.push(bet);
    else {
      const why = known ? "bygge" : slip.payoutKr > slip.stakeKr ? "utbetalning" : "okänt";
      plan.changes.push({ bet, slip, from: bet.odds, to, why });
    }
  }
  return plan;
}

export interface PayoutCheck {
  won: number;
  known: number;
  hits: number; // utbetalning/insats är 1 % under till 10 % över oddset (vinstboost)
  low: number; // oddset är för lågt
  high: number; // oddset är för högt, eller spelet såldes i förtid
}

/** Facit: en vunnen kombination utan annullerade ben betalar insatsen gånger oddset. */
export function payoutCheck(slips: Slip[], oddsOf: (s: Slip) => number | null): PayoutCheck {
  const out: PayoutCheck = { won: 0, known: 0, hits: 0, low: 0, high: 0 };
  for (const s of slips) {
    if (s.type === "Singlar" || s.type === "Trixie") continue;
    if (!(s.payoutKr > s.stakeKr) || !s.legs.every((l) => l.outcome === "Vinnande")) continue;
    out.won++;
    const odds = oddsOf(s);
    if (odds == null) continue;
    out.known++;
    const ratio = s.payoutKr / s.stakeKr / odds;
    out[ratio < 0.99 ? "high" : ratio > 1.1 ? "low" : "hits"]++;
  }
  return out;
}
