// Dagsläget — which bets belong to today, what has happened and what is left.
//
// The betting day runs 06:00 to 06:00 Swedish time: the night's NBA and MLB
// games belong to the evening before. Pure and dependency-light, so the server
// (which picks the rows) and the page (which re-sorts them as the clock moves)
// share one definition of "today".

import { isMultiBet, isSettled, settledProfit, type Outcome } from "./betting";
import { addDays, clockTime, dayIso, lacksClockTime } from "./time";

const DAY_STARTS_AT = "06:00";
/** A game that started longer ago than this is assumed played. */
const GRADE_AFTER_MS = 3 * 60 * 60 * 1000;
/** A "midnight" bet placed this long afterwards was logged with a date only. */
const DATE_ONLY_AFTER_MS = 4 * 60 * 60 * 1000;
/** A multi bet tagged as an outright is long-term only beyond this. */
const LONG_TERM_AFTER_DAYS = 7;

export interface DayBet {
  id: string;
  event: string;
  selection: string;
  sport: string | null;
  league: string | null;
  bookmaker: string | null;
  eventKind: string;
  betType: string;
  odds: number;
  stakeUnits: number;
  outcome: Outcome;
  profitUnits: number | null;
  eventAt: string | null;
  placedAt: string;
}

export interface DayView {
  day: string;
  /** Settled today, by start time. */
  done: DayBet[];
  /** Open today, date known but not the clock time. */
  untimed: DayBet[];
  /** Kicked off and still open, by start time. */
  started: DayBet[];
  upcoming: DayBet[];
  /** Played, still ungraded: from today and from any earlier day. */
  overdue: DayBet[];
  /** Open bets after today, soonest first. */
  later: DayBet[];
  /** Open outrights, whatever date they carry. */
  longTerm: DayBet[];
  resultUnits: number;
  /** Where the day ends if every open bet of today loses / wins. */
  floorUnits: number;
  ceilUnits: number;
  openStakeUnits: number;
  /** No bets today, neither settled nor open. */
  isEmpty: boolean;
}

export interface LastDay {
  day: string;
  bets: number;
  profitUnits: number;
}

type Timed = { eventAt: Date | string | null; placedAt: Date | string; sport: string | null };

const startOf = (b: Timed): Date => new Date(b.eventAt ?? b.placedAt);

/** Midnight (UTC or Swedish) is ambiguous: a date without a time, or a tip-off
 *  at 00:00 or 01:00. In basketball and hockey it is a real start, unless the
 *  bet was placed long after it: then it came from the form's date field. */
export function hasClock(b: Timed): boolean {
  if (!b.eventAt) return false;
  const d = new Date(b.eventAt);
  if (!lacksClockTime(d)) return true;
  return (
    /basket|hockey/i.test(b.sport ?? "") &&
    new Date(b.placedAt).getTime() - d.getTime() < DATE_ONLY_AFTER_MS
  );
}

/** The betting day (YYYY-MM-DD) a moment falls on. */
export function bettingDayOf(t: Date | number): string {
  const day = dayIso(t);
  return clockTime(t) < DAY_STARTS_AT ? addDays(day, -1) : day;
}

/** The betting day a bet belongs to. Without a clock time: its own date. */
export function bettingDay(b: Timed): string {
  const d = startOf(b);
  return hasClock(b) ? bettingDayOf(d) : dayIso(d);
}

/** The receipt import tags a multi bet without a "vs" title as an outright, so
 *  for those the date decides: a treble on tonight's games is today's bet. */
function isLongTerm(b: DayBet, betDay: string, day: string): boolean {
  if (b.eventKind !== "outright") return false;
  return !isMultiBet(b.betType) || betDay > addDays(day, LONG_TERM_AFTER_DAYS);
}

const byStart = (a: Timed, b: Timed) => startOf(a).getTime() - startOf(b).getTime();

export function buildDay(bets: DayBet[], now: number): DayView {
  const day = bettingDayOf(now);
  const v: DayView = {
    day, done: [], untimed: [], started: [], upcoming: [], overdue: [], later: [], longTerm: [],
    resultUnits: 0, floorUnits: 0, ceilUnits: 0, openStakeUnits: 0, isEmpty: true,
  };
  let openWin = 0;

  for (const b of [...bets].sort(byStart)) {
    const betDay = bettingDay(b);
    if (isSettled(b.outcome)) {
      if (betDay !== day) continue;
      v.done.push(b);
      v.resultUnits += settledProfit(b);
      continue;
    }
    if (isLongTerm(b, betDay, day)) {
      v.longTerm.push(b);
      continue;
    }
    if (betDay > day) {
      v.later.push(b);
      continue;
    }

    const clock = hasClock(b);
    const since = now - startOf(b).getTime();
    const overdue = clock ? since > GRADE_AFTER_MS : betDay < day;
    if (overdue) v.overdue.push(b);

    if (betDay === day) {
      v.openStakeUnits += b.stakeUnits;
      openWin += b.stakeUnits * (b.odds - 1);
      if (!clock) v.untimed.push(b);
      else if (since >= 0) v.started.push(b);
      else v.upcoming.push(b);
    } else if (!overdue) {
      // Kicked off just before 06:00: still running, so it must stay in sight,
      // but the money belongs to yesterday.
      v.started.push(b);
    }
  }

  v.floorUnits = v.resultUnits - v.openStakeUnits;
  v.ceilUnits = v.resultUnits + openWin;
  v.isEmpty = !(v.done.length || v.untimed.length || v.started.length || v.upcoming.length);
  return v;
}

/** Bets on the same match, in the order the match first appears. Multi bets
 *  carry titles like "Trippel" that say nothing about the match. */
export function groupByMatch(bets: DayBet[]): DayBet[][] {
  const groups = new Map<string, DayBet[]>();
  for (const b of bets) {
    const key = isMultiBet(b.betType) ? b.id : `${bettingDay(b)} ${b.event.trim().toLowerCase()}`;
    const g = groups.get(key);
    if (g) g.push(b);
    else groups.set(key, [b]);
  }
  return [...groups.values()];
}

type Row = Omit<DayBet, "eventAt" | "placedAt" | "outcome"> & {
  outcome: string;
  eventAt: Date | null;
  placedAt: Date;
};

/** The rows the page needs: every open bet, and what was settled today. */
export function selectDayBets(rows: Row[], now: number): DayBet[] {
  const today = bettingDayOf(now);
  const out: DayBet[] = [];
  for (const b of rows) {
    if (b.outcome !== "pending") {
      // Cheap window first: this runs over the whole journal.
      if (Math.abs(startOf(b).getTime() - now) > 2 * 864e5) continue;
      if (bettingDay(b) !== today) continue;
    }
    out.push({
      id: b.id, event: b.event, selection: b.selection, sport: b.sport, league: b.league,
      bookmaker: b.bookmaker, eventKind: b.eventKind, betType: b.betType, odds: b.odds,
      stakeUnits: b.stakeUnits, outcome: b.outcome as Outcome, profitUnits: b.profitUnits,
      eventAt: b.eventAt ? b.eventAt.toISOString() : null, placedAt: b.placedAt.toISOString(),
    });
  }
  return out;
}

/** The most recent betting day before today with settled bets. */
export function lastBettingDay(rows: Row[], now: number): LastDay | null {
  const today = bettingDayOf(now);
  const settled = rows
    .filter((b) => b.outcome !== "pending")
    .map((b) => ({ b, t: startOf(b).getTime() }))
    .filter(({ t }) => t <= now)
    .sort((x, y) => y.t - x.t);

  let best: LastDay | null = null;
  let newest = 0;
  for (const { b, t } of settled) {
    // A betting day spans at most 31 hours of start times (untimed bets sit at
    // midnight, and one autumn night has an extra hour), so nothing older can belong to the day already found.
    if (best && newest - t > 31 * 36e5) break;
    const day = bettingDay(b);
    if (day >= today || (best && day < best.day)) continue;
    const profit = settledProfit({ ...b, outcome: b.outcome as Outcome });
    if (!best || day > best.day) {
      newest = Math.max(newest, t);
      best = { day, bets: 1, profitUnits: profit };
    } else {
      best.bets++;
      best.profitUnits += profit;
    }
  }
  return best;
}
