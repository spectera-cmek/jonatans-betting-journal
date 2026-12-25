"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./fetcher";
import { createSharedGet } from "./sharedGet";
import type { Metrics, BankrollPoint, Breakdown, OpenRisk, DrawdownInfo } from "./betting";
import type { Insights } from "./insights";
import type { TiltStatus } from "./tilt";
import type { WeeklyReport, MonthlyReport } from "./weekly";
import type { DisciplineRuleSet, OpenEventCount } from "./disciplineRules";
import type { ClvCoverage, DataQualitySummary } from "./dataQuality";
import type { BetListDTO, SettingsDTO } from "./types";
import type { WorldCupData } from "./worldCup";
import type { PeriodMetrics } from "./periods";
import type { DayBet, LastDay } from "./today";
import type { CashResponse } from "./cash";
import type { MarketCost } from "./marketCost";

export interface MonthRow {
  month: string;
  bets: number;
  profitUnits: number;
  roiPct: number | null;
  stakedUnits: number;
  winRatePct?: number | null;
}

export interface LeaderboardEntry {
  id: string;
  event: string;
  selection: string;
  sport: string | null;
  league: string | null;
  marketCategory: string | null;
  marketScope: string | null;
  eventKind: string;
  tournamentStage: string | null;
  bookmaker: string | null;
  eventAt: string;
  odds: number;
  stakeUnits: number;
  profitUnits: number;
  roiPct: number | null;
}

export interface MetricsResponse {
  username: string;
  metrics: Metrics;
  insights: Insights;
  openRisk: OpenRisk;
  drawdown: DrawdownInfo;
  /** Overview KPIs per CHART_PERIODS key ("all" | "1y" | "90d" | "30d" | "7d"). */
  periodMetrics: Record<string, PeriodMetrics>;
  tilt: TiltStatus;
  weekly: WeeklyReport;
  monthlyReport: MonthlyReport;
  /** Leak/edge rules the add-bet guard quotes, derived from this journal. */
  disciplineRules: DisciplineRuleSet;
  /** Open bets per match — the guard's concentration check. */
  openEvents: OpenEventCount[];
  /** Counts per data-quality flag, plus the fabricated-bet tally. */
  dataQuality: DataQualitySummary & { fabricated: number };
  clvCoverage: ClvCoverage;
  /** The betting day (YYYY-MM-DD) dayBets and lastDay were picked for. */
  day: string;
  /** Every open bet plus what was settled today; see lib/today.ts. */
  dayBets: DayBet[];
  /** The latest betting day before today, for days without bets. */
  lastDay: LastDay | null;
  bankroll: BankrollPoint[];
  bySport: Breakdown[];
  byLeague: Breakdown[];
  byMarket: Breakdown[];
  byMarketDetail: Breakdown[];
  byScope: Breakdown[];
  byBookmaker: Breakdown[];
  byYear: Breakdown[];
  byBetType: Breakdown[];
  byMonth: MonthRow[];
  monthly: MonthRow[];
  oddsBands: { label: string; bets: number; profitUnits: number; roiPct: number | null; winRatePct: number | null }[];
  hallOfFame: LeaderboardEntry[];
  biggestL: LeaderboardEntry[];
  settings: { unitValue: number; currency: string; startingBankrollUnits: number };
}

// Stale-while-revalidate: last good response per URL, shared across pages for
// the lifetime of the tab. A page mount renders the cached data instantly and
// refreshes it in the background, so navigation never shows a spinner twice.
const cache = new Map<string, unknown>();

// In-flight requests keyed by URL. Several components legitimately read the same
// endpoint on one screen: the nav's BankrollStrip and the page body both call
// useMetrics, and useMetrics/useBets each pull settings. Without this every hook
// instance fired its own round trip (the dashboard cost 2x /api/metrics and
// 3x /api/settings per load). Joiners now share one response.
const shared = createSharedGet(api.get);

// Every mounted hook registers its reloader here so a global action (the top-nav
// "Logga bet" / "Synka", which live outside any data page) can refresh whatever
// the current page is showing.
const reloaders = new Set<() => void>();

/** Re-fetch every cached endpoint that a mounted hook is currently reading. */
export function revalidateAll() {
  // Drop anything in flight first so a refresh can never resolve to pre-save
  // data. The reloaders below run synchronously, so the first one re-creates the
  // request and the rest join it: one round trip per URL, not one per hook.
  shared.drop();
  reloaders.forEach((fn) => fn());
}

function useCachedGet<T>(url: string) {
  const [data, setData] = useState<T | null>(() => (cache.get(url) as T) ?? null);
  const [loading, setLoading] = useState(!cache.has(url));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!cache.has(url)) setLoading(true);
    try {
      await shared.get<T>(url); // The answer arrives through subscribe below.
      setError(null);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    // Also hears what other hooks fetch: the menu stays mounted between pages
    // and must show the same numbers as the page beside it.
    const stop = shared.subscribe<T>(url, (d) => {
      cache.set(url, d);
      setData(d);
      setError(null);
    });
    load();
    reloaders.add(load);
    return () => {
      stop();
      reloaders.delete(load);
    };
  }, [url, load]);

  // Called after a save, so a request already under way may be too old to join.
  const reload = useCallback(() => {
    shared.drop(url);
    return load();
  }, [url, load]);

  return { data, loading, error, reload };
}

/** Settings on their own — shares the cache entry with useMetrics/useBets. */
export function useSettings() {
  return useCachedGet<SettingsDTO>("/api/settings");
}

/** The cash book: what each bookmaker should hold. */
export function useCash() {
  return useCachedGet<CashResponse>("/api/cash");
}

/** Vad marknaden kostar, och egna spel per marknad. null tills tabellen är publicerad. */
export function useMarketCost() {
  return useCachedGet<MarketCost | null>("/api/market-cost");
}

export function useMetrics() {
  const m = useCachedGet<MetricsResponse>("/api/metrics");
  const s = useCachedGet<SettingsDTO>("/api/settings");
  const reload = useCallback(() => {
    m.reload();
    s.reload();
  }, [m.reload, s.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data: m.data, settings: s.data, loading: m.loading || s.loading, error: m.error || s.error, reload };
}

export interface UseBetsOptions {
  league?: string;
  marketCategory?: string;
  marketScope?: string;
  eventKind?: string;
  tournamentStage?: string;
  outcome?: string;
}

export function useBets(options: UseBetsOptions = {}) {
  const params = new URLSearchParams({ fields: "list" });
  for (const [key, value] of Object.entries(options)) {
    if (value) params.set(key, value);
  }
  const b = useCachedGet<BetListDTO[]>(`/api/bets?${params.toString()}`);
  const s = useCachedGet<SettingsDTO>("/api/settings");
  const reload = useCallback(() => {
    b.reload();
    s.reload();
  }, [b.reload, s.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return { bets: b.data ?? [], settings: s.data, loading: b.loading || s.loading, error: b.error || s.error, reload };
}

export function useWorldCup() {
  return useCachedGet<WorldCupData>("/api/vm2026");
}
