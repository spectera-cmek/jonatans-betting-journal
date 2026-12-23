// "Bra eller tur": how much of the result chance alone could explain.
//
// The unit of evidence is the match, not the bet. Ten bets on one match win and
// lose together, so counting them as ten independent results would make a lucky
// evening look like proof. Every figure here is a ratio (profit / stake) with a
// standard error taken over matches.
//
// ROI follows the same rule as computeMetrics (every settled bet's stake counts,
// void included), so the card can never disagree with the rest of the app. No
// odds are needed, which means losses imported at the 1.01 placeholder odds
// still count as the losses they were.
//
// Deliberately NOT done per market: markets that were ahead one half-year did no
// better the next than those that were behind (measured 2026-12-23), so a list
// of them reads as advice the data does not support.
//
// Pure; depends only on lib/betting and lib/variance.

import { isSettled, settledProfit, type BetLike } from "./betting";
import { dayIso } from "./time";
import { normalCdf } from "./variance";

export interface LuckBet extends BetLike {
  event?: string | null;
  sport?: string | null;
}

/**
 * Matches that must have ended ahead, and as many behind, before an interval is
 * drawn. The spread is estimated from the wins that happened to come in, so on
 * long odds a cold run gives a low ROI *and* a falsely narrow interval: 4 wins of
 * 100 at 10.00 looked like 1 in 860 when it is really 1 in 42.
 */
export const MIN_EACH_WAY = 20;
/** Leaving out the ten best matches says nothing about a sample of forty. */
const MIN_MATCHES_FOR_TOP10 = 100;

/**
 * "Sure" also takes a real sample: with a dozen sports in the list, one of the
 * small ones will clear 99 % by luck sooner or later.
 */
const MIN_MATCHES_FOR_SURE = 100;

const Z95 = 1.96;
const Z99 = 2.576;

export type LuckVerdict = "sure_plus" | "likely_plus" | "unclear" | "likely_minus" | "sure_minus";

export interface LuckInterval {
  /** 95 % interval for the ROI. */
  loPct: number;
  hiPct: number;
  z: number;
  verdict: LuckVerdict;
}

export interface LuckStat {
  bets: number;
  matches: number;
  stakedUnits: number;
  profitUnits: number;
  roiPct: number;
  /** Null when too few matches went either way to judge the spread. */
  interval: LuckInterval | null;
}

export interface LuckReport {
  overall: LuckStat & { interval: LuckInterval };
  /**
   * How rare a result at least this far from zero would be for someone who
   * breaks even: 1 in this many. Same direction as the result.
   */
  oneIn: number;
  roiWithoutBest: number | null;
  roiWithoutTop10: number | null;
  /** Most bets first — never best ROI first, that ranking is mostly noise. */
  sports: Array<LuckStat & { sport: string | null }>;
}

const SEPARATORS = new Set(["vs", "v", "mot"]);

/**
 * The same match on the same Swedish day, however the receipt wrote the teams.
 *
 * Combos carry texts like "Kombination (3 ben)", so those from one day land in
 * one group. That is on purpose: they are usually variations on the same legs
 * and win or lose together, and counting them apart would overstate the proof.
 */
export function matchKey(b: LuckBet): string {
  const raw = b.eventAt ?? b.placedAt ?? b.createdAt;
  const d = raw ? new Date(raw) : null;
  const day = d && !Number.isNaN(d.getTime()) ? dayIso(d) : "";
  const words = (b.event ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !SEPARATORS.has(w))
    .sort();
  return `${words.join(" ")}|${day}`;
}

interface MatchSum {
  bets: number;
  stake: number;
  net: number;
}

function byMatch(bets: LuckBet[]): MatchSum[] {
  const m = new Map<string, MatchSum>();
  for (const b of bets) {
    if (!isSettled(b.outcome)) continue;
    const k = matchKey(b);
    const s = m.get(k) ?? { bets: 0, stake: 0, net: 0 };
    s.bets += 1;
    s.stake += b.stakeUnits;
    s.net += settledProfit(b);
    m.set(k, s);
  }
  return [...m.values()];
}

function verdictOf(z: number, matches: number): LuckVerdict {
  const sure = matches >= MIN_MATCHES_FOR_SURE;
  if (sure && z >= Z99) return "sure_plus";
  if (z >= Z95) return "likely_plus";
  if (sure && z <= -Z99) return "sure_minus";
  if (z <= -Z95) return "likely_minus";
  return "unclear";
}

function statOf(matches: MatchSum[]): LuckStat | null {
  const n = matches.length;
  let bets = 0;
  let stake = 0;
  let net = 0;
  let ahead = 0;
  let behind = 0;
  for (const m of matches) {
    if (m.net > 0) ahead += 1;
    else if (m.net < 0) behind += 1;
    bets += m.bets;
    stake += m.stake;
    net += m.net;
  }
  if (!(stake > 0)) return null;
  const roi = net / stake;
  const stat = { bets, matches: n, stakedUnits: stake, profitUnits: net, roiPct: roi * 100 };
  if (ahead < MIN_EACH_WAY || behind < MIN_EACH_WAY) return { ...stat, interval: null };
  let sq = 0;
  for (const m of matches) sq += (m.net - roi * m.stake) ** 2;
  const se = Math.sqrt((sq * n) / (n - 1)) / stake;
  const z = roi / se;
  return {
    ...stat,
    interval: {
      // Nobody loses more than the stake.
      loPct: Math.max(-100, (roi - Z95 * se) * 100),
      hiPct: (roi + Z95 * se) * 100,
      z,
      verdict: verdictOf(z, n),
    },
  };
}

function roiWithout(sortedByNet: MatchSum[], drop: number): number | null {
  let stake = 0;
  let net = 0;
  for (const m of sortedByNet.slice(drop)) {
    stake += m.stake;
    net += m.net;
  }
  return stake > 0 ? (net / stake) * 100 : null;
}

/** Null when there are too few matches to judge the whole. */
export function luckReport(bets: LuckBet[], minSportBets: number): LuckReport | null {
  const all = byMatch(bets);
  const overall = statOf(all);
  if (!overall?.interval) return null;
  const { interval } = overall;

  const best = [...all].sort((a, b) => b.net - a.net);

  const groups = new Map<string | null, LuckBet[]>();
  for (const b of bets) {
    const k = b.sport || null;
    const g = groups.get(k);
    if (g) g.push(b);
    else groups.set(k, [b]);
  }
  const sports: LuckReport["sports"] = [];
  for (const [sport, group] of groups) {
    const s = statOf(byMatch(group));
    if (s && s.bets >= minSportBets) sports.push({ sport, ...s });
  }
  sports.sort((a, b) => b.bets - a.bets);

  return {
    overall: { ...overall, interval },
    oneIn: 1 / Math.max(normalCdf(-Math.abs(interval.z)), 1e-7),
    roiWithoutBest: roiWithout(best, 1),
    roiWithoutTop10: all.length >= MIN_MATCHES_FOR_TOP10 ? roiWithout(best, 10) : null,
    sports,
  };
}

/** 1 698 → 1 700: the odds of a fluke are an order of magnitude, not a count. */
export function roundOneIn(n: number): { value: number; capped: boolean } {
  if (n >= 10000) return { value: 10000, capped: true };
  if (n < 10) return { value: Math.round(n), capped: false };
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return { value: Math.round(n / step) * step, capped: false };
}
