// Kassaboken: what each bookmaker should hold right now.
//
// The first row of a bookmaker is where its book starts: usually the balance
// read off the site, or a deposit into a new account (counted from zero). Every
// later balance is a check: the difference against what was expected is kept,
// and the count goes on from the balance that was read.
//
// Pure and dependency-light; the API and the tests share it.

import { ValidationError, swedishIso } from "./betInput";
import { isMultiBet, isSettled, settledProfit, type Outcome } from "./betting";
import { normalizeBookmaker } from "./constants";
import { clockTime, dayIso, lacksClockTime } from "./time";
import { hasClock } from "./today";

export const CASH_KINDS = ["balance", "deposit", "withdrawal"] as const;
export type CashKind = (typeof CASH_KINDS)[number];

export interface CashRow {
  id: string;
  bookmaker: string;
  kind: CashKind;
  amountKr: number;
  at: Date;
  createdAt: Date;
}

export interface CashBet {
  bookmaker: string | null;
  sport: string | null;
  betType: string;
  eventKind: string;
  stakeUnits: number;
  odds: number;
  outcome: string;
  profitUnits: number | null;
  placedAt: Date;
  eventAt: Date | null;
  gradedAt: Date | null;
  createdAt: Date;
  /** JSON, as stored on the bet. */
  legs?: string | null;
  /** The first grading that still stands, if the log has one. */
  settlements?: { toGradedAt: Date | null }[];
}

export interface CashBook {
  bookmaker: string;
  startAt: string;
  depositedKr: number;
  withdrawnKr: number;
  /** Profit of the bets settled since the start. */
  resultKr: number;
  /** Stakes tied up in open bets, already gone from the balance. */
  openKr: number;
  expectedKr: number;
  /** The latest balance read off the site; diffKr is null for the first one. */
  lastBalance: { at: string; amountKr: number; diffKr: number | null } | null;
}

export interface CashEntryView {
  id: string;
  bookmaker: string;
  kind: CashKind;
  amountKr: number;
  at: string;
  diffKr: number | null;
}

export interface CashView {
  books: CashBook[];
  totals: Pick<CashBook, "expectedKr" | "depositedKr" | "withdrawnKr" | "resultKr" | "openKr">;
  /** Bookmakers in use that have no book yet, most bets first. */
  withoutStart: { bookmaker: string; bets: number }[];
  /** Every row, newest first. */
  entries: CashEntryView[];
}

/** /api/cash. `ready` is false until the table exists in the database. */
export type CashResponse = CashView & { ready: boolean };

export const RECENT_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_KR = 10_000_000;

const ore = (n: number) => Math.round(n * 100) / 100 + 0;

const bookKey = (raw: string | null): string | null => {
  const name = normalizeBookmaker(raw);
  return name === "Other" ? null : name;
};

/** When the stake left the balance. A date without a time says nothing about
 *  before or after, so then the moment it was logged decides. */
function stakedAt(b: CashBet): number {
  const placed = b.placedAt.getTime();
  return lacksClockTime(b.placedAt) && dayIso(b.createdAt) === dayIso(b.placedAt)
    ? Math.max(placed, b.createdAt.getTime())
    : placed;
}

/** A match is paid out by the bookmaker about this long after kick-off. */
const paidAfter = (sport: string | null) => (/^fotboll$/i.test(sport ?? "") ? 2 : 3) * HOUR_MS;

/** Kick-off of the last leg, when every leg carries its own time. */
function lastLegAt(b: CashBet): Date | null {
  try {
    const legs: unknown = JSON.parse(b.legs ?? "null");
    if (!Array.isArray(legs) || legs.length === 0) return null;
    const starts = legs.map((l) => new Date(typeof l?.eventAt === "string" ? swedishIso(l.eventAt) : NaN));
    if (!starts.every((eventAt) => hasClock({ eventAt, placedAt: b.placedAt, sport: b.sport }))) return null;
    const last = Math.max(...starts.map(Number));
    return Number.isNaN(last) ? null : new Date(last);
  } catch {
    return null;
  }
}

/** When the match behind the bet was over; Infinity when that is not known. A
 *  bet builder is one match, a combination ends with its last leg and a futures
 *  bet has no match to go by. */
function endedAt(b: CashBet): number {
  if (isMultiBet(b.betType) && b.betType.toLowerCase() !== "betbuilder") {
    const last = lastLegAt(b);
    return last ? last.getTime() + paidAfter(b.sport) : Infinity;
  }
  if (b.eventKind === "outright" || !b.eventAt || !hasClock(b)) return Infinity;
  return b.eventAt.getTime() + paidAfter(b.sport);
}

/** When the app learned the result. A correction moves gradedAt but not the
 *  money, so the first grading counts. The statement imports have no such time
 *  and copy another date into gradedAt. */
function gradedMs(b: CashBet): number {
  const at = (b.settlements?.[0]?.toGradedAt ?? b.gradedAt)?.getTime();
  if (at === undefined || at === b.eventAt?.getTime() || at === b.placedAt.getTime()) return Infinity;
  return at;
}

/** When the payout reached the balance: the bookmaker pays soon after the
 *  match, while the app may grade it the next morning. */
function paidAt(b: CashBet): number {
  const paid = Math.min(endedAt(b), gradedMs(b));
  return Math.max(stakedAt(b), Number.isFinite(paid) ? paid : (b.eventAt ?? b.placedAt).getTime());
}

interface Move {
  staked: number;
  stakeKr: number;
  /** Infinity while the bet is open. */
  paid: number;
  profitKr: number;
}

function toMove(b: CashBet, unitKr: number): Move {
  const settled = isSettled(b.outcome as Outcome);
  return {
    staked: stakedAt(b),
    stakeKr: b.stakeUnits * unitKr,
    paid: settled ? paidAt(b) : Infinity,
    profitKr: settled ? settledProfit(b as Parameters<typeof settledProfit>[0]) * unitKr : 0,
  };
}

/** How the bets moved the balance after `from`, up to and including `to`. */
function betChange(moves: Move[], from: number, to: number): number {
  let kr = 0;
  for (const m of moves) {
    if (m.staked > from && m.staked <= to) kr -= m.stakeKr;
    if (m.paid > from && m.paid <= to) kr += m.stakeKr + m.profitKr;
  }
  return kr;
}

function buildBook(rows: CashRow[], moves: Move[]): { book: CashBook; diffs: Map<string, number> } {
  const start = rows[0].at.getTime();
  const diffs = new Map<string, number>();
  let anchorKr = 0;
  let anchorAt = start;
  let flowKr = 0;
  let depositedKr = 0;
  let withdrawnKr = 0;
  let last: CashBook["lastBalance"] = null;

  rows.forEach((r, i) => {
    if (r.kind === "deposit") {
      depositedKr += r.amountKr;
      flowKr += r.amountKr;
    } else if (r.kind === "withdrawal") {
      withdrawnKr += r.amountKr;
      flowKr -= r.amountKr;
    } else {
      const at = r.at.getTime();
      let diffKr: number | null = null;
      if (i > 0) {
        diffKr = ore(r.amountKr - (anchorKr + flowKr + betChange(moves, anchorAt, at)));
        diffs.set(r.id, diffKr);
      }
      last = { at: r.at.toISOString(), amountKr: r.amountKr, diffKr };
      anchorKr = r.amountKr;
      anchorAt = at;
      flowKr = 0;
    }
  });

  const settled = moves.filter((m) => m.paid > start && m.paid !== Infinity);
  return {
    diffs,
    book: {
      bookmaker: rows[0].bookmaker,
      startAt: rows[0].at.toISOString(),
      depositedKr: ore(depositedKr),
      withdrawnKr: ore(withdrawnKr),
      resultKr: ore(settled.reduce((s, m) => s + m.profitKr, 0)),
      openKr: ore(moves.reduce((s, m) => s + (m.paid === Infinity ? m.stakeKr : 0), 0)),
      expectedKr: ore(anchorKr + flowKr + betChange(moves, anchorAt, Number.MAX_VALUE)),
      lastBalance: last,
    },
  };
}

export function cashView(rows: CashRow[], bets: CashBet[], unitKr: number, now: Date): CashView {
  const sorted = [...rows].sort((a, b) => +a.at - +b.at || +a.createdAt - +b.createdAt);
  const rowsBy = new Map<string, CashRow[]>();
  for (const r of sorted) rowsBy.set(r.bookmaker, [...(rowsBy.get(r.bookmaker) ?? []), r]);

  const betsBy = new Map<string, CashBet[]>();
  for (const b of bets) {
    const name = bookKey(b.bookmaker);
    if (!name) continue;
    const list = betsBy.get(name);
    if (list) list.push(b);
    else betsBy.set(name, [b]);
  }

  const diffs = new Map<string, number>();
  const books = [...rowsBy].map(([name, own]) => {
    const built = buildBook(own, (betsBy.get(name) ?? []).map((b) => toMove(b, unitKr)));
    built.diffs.forEach((v, k) => diffs.set(k, v));
    return built.book;
  });
  books.sort((a, b) => b.expectedKr - a.expectedKr || a.bookmaker.localeCompare(b.bookmaker, "sv"));

  const since = now.getTime() - RECENT_DAYS * DAY_MS;
  const withoutStart = [...betsBy]
    .filter(([name]) => !rowsBy.has(name))
    .map(([bookmaker, own]) => ({
      bookmaker,
      bets: own.filter((b) => !isSettled(b.outcome as Outcome) || b.placedAt.getTime() >= since).length,
    }))
    .filter((b) => b.bets > 0)
    .sort((a, b) => b.bets - a.bets || a.bookmaker.localeCompare(b.bookmaker, "sv"));

  const sum = (key: keyof CashView["totals"]) => ore(books.reduce((s, b) => s + b[key], 0));
  return {
    books,
    totals: {
      expectedKr: sum("expectedKr"),
      depositedKr: sum("depositedKr"),
      withdrawnKr: sum("withdrawnKr"),
      resultKr: sum("resultKr"),
      openKr: sum("openKr"),
    },
    withoutStart,
    entries: sorted.reverse().map((r) => ({
      id: r.id,
      bookmaker: r.bookmaker,
      kind: r.kind,
      amountKr: r.amountKr,
      at: r.at.toISOString(),
      diffKr: diffs.get(r.id) ?? null,
    })),
  };
}

/** "1 250,50" → 1250.5. A dot is a decimal point only with one or two digits
 *  after it: "1.250" could mean either, so it is refused. */
export function parseKr(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? ore(value) : null;
  if (typeof value !== "string") return null;
  const s = value.replace(/\s/g, "").replace(/kr$/i, "");
  return /^\d+([.,]\d{1,2})?$/.test(s) ? Number(s.replace(",", ".")) : null;
}

/** The bookmaker a row belongs to, in the spelling the bets use. */
export function cashBookmaker(value: unknown): string {
  const name = typeof value === "string" ? bookKey(value) : null;
  if (!name || name.length > 40) throw new ValidationError("Välj ett bolag.");
  return name;
}

export function parseCashInput(
  body: Record<string, unknown>,
  now: Date,
  /** When this bookmaker's book starts, or null if it has none. */
  startAt: Date | null
): Pick<CashRow, "bookmaker" | "kind" | "amountKr" | "at"> {
  const kind = CASH_KINDS.find((k) => k === body.kind);
  if (!kind) throw new ValidationError("Välj saldo, insättning eller uttag.");
  const bookmaker = cashBookmaker(body.bookmaker);

  const amountKr = parseKr(body.amountKr);
  if (amountKr === null || amountKr < 0 || amountKr > MAX_KR) {
    throw new ValidationError("Beloppet går inte att läsa. Skriv till exempel 1250 eller 1250,50.");
  }
  if (kind !== "balance" && amountKr === 0) throw new ValidationError("Beloppet måste vara större än 0.");

  let at = now;
  if (body.at !== undefined && body.at !== null && body.at !== "") {
    at = new Date(typeof body.at === "string" ? swedishIso(body.at) : NaN);
    if (Number.isNaN(at.getTime())) throw new ValidationError("Ange en giltig tid.");
    if (at.getTime() > now.getTime() + 60_000) throw new ValidationError("Tiden ligger i framtiden.");
    // The time field has no seconds: a minute means its end, so that the row
    // lands after what was saved earlier in the same minute.
    if (/T\d{2}:\d{2}$/.test(String(body.at).trim())) at = new Date(at.getTime() + 59_999);
    if (at > now) at = now;
  }
  // An earlier balance becomes the new start; money moved before the start is
  // already in the balance that was read.
  if (kind !== "balance" && startAt && at < startAt) {
    throw new ValidationError(
      `Kassaboken för ${bookmaker} börjar ${dayIso(startAt)} kl. ${clockTime(startAt)}. Välj en senare tid.`
    );
  }
  return { kind, bookmaker, amountKr, at };
}
