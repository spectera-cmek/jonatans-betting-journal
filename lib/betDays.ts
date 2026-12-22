// Day headings for the bets list. The day is the Swedish calendar day, the same
// one the date filter and the calendar use — not the 06:00 betting day of the
// start page, or a heading would disagree with the filter that produced it.

import { isSettled, settledProfit, type Outcome } from "./betting";
import { dayIso } from "./time";

export interface DayListBet {
  eventAt: string | null;
  placedAt: string;
  outcome: Outcome;
  odds: number;
  stakeUnits: number;
  profitUnits: number | null;
}

export interface DayTotal {
  bets: number;
  open: number;
  profitUnits: number;
}

export function betDay(b: Pick<DayListBet, "eventAt" | "placedAt">): string {
  return dayIso(b.eventAt ?? b.placedAt);
}

/** Totals per day. Give it every bet the filter matches, not just the ones on
 *  screen, so a day cut in half by "Visa fler" still shows its real result. */
export function dayTotals(bets: DayListBet[]): Map<string, DayTotal> {
  const out = new Map<string, DayTotal>();
  for (const b of bets) {
    const day = betDay(b);
    let t = out.get(day);
    if (!t) out.set(day, (t = { bets: 0, open: 0, profitUnits: 0 }));
    t.bets++;
    if (isSettled(b.outcome)) t.profitUnits += settledProfit(b);
    else t.open++;
  }
  return out;
}

/** Splits a date-sorted list where the day changes. */
export function groupByDay<T extends DayListBet>(sorted: T[]): { day: string; bets: T[] }[] {
  const out: { day: string; bets: T[] }[] = [];
  for (const b of sorted) {
    const day = betDay(b);
    const last = out[out.length - 1];
    if (last?.day === day) last.bets.push(b);
    else out.push({ day, bets: [b] });
  }
  return out;
}
