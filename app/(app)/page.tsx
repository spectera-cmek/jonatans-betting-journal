"use client";

import { useMemo, useState } from "react";
import { Card, Skeleton, SkeletonCard, CountUp, Kpi, PanelHead, SportMark } from "@/components/ui";
import { Topbar } from "@/components/Shell";
import { InteractiveLineChart, PLBars, type TimePoint } from "@/components/charts";
import { TiltBanner } from "@/components/TiltBanner";
import { GoalCard } from "@/components/GoalCard";
import { DayPanel } from "@/components/today/DayPanel";
import { revalidateAll, useMetrics } from "@/lib/useData";
import { krFmt, krShort, uFmt, pctFmt } from "@/lib/format";
import type { StreakInfo } from "@/lib/insights";
import { CHART_PERIODS } from "@/lib/periods";

const PERIODS = CHART_PERIODS;
type PeriodKey = string;

export default function OverviewPage() {
  const { data, loading, error } = useMetrics();
  const [period, setPeriod] = useState<PeriodKey>("all");

  const unit = data?.settings.unitValue ?? 100;
  // Every KPI card reads the selected period. Falls back to the all-time
  // figures only while an older cached payload without periodMetrics is shown.
  const m = data?.periodMetrics?.[period] ?? data?.metrics;
  const periodLabel = PERIODS.find((p) => p.key === period)?.label ?? "Allt";
  const periodTrend = period === "all" ? "Hela historiken" : periodLabel;
  const headlineKr = (m?.profitUnits ?? 0) * unit;
  const ddU = (data?.periodMetrics?.[period]?.drawdown ?? data?.drawdown)?.maxUnits ?? 0;
  const avgStakeU = m?.settledBets ? m.stakedUnits / m.settledBets : null;

  // Chart points cut to the chosen period. The point just before the cutoff
  // is kept so the curve enters at its real level.
  const allPts = useMemo<TimePoint[]>(
    () => (data?.bankroll ?? []).map((p) => ({ t: Date.parse(p.date), v: p.profitUnits * unit })),
    [data, unit]
  );
  const pts = useMemo(() => {
    const days = PERIODS.find((p) => p.key === period)?.days;
    if (!days) return allPts;
    const cutoff = Date.now() - days * 864e5;
    const idx = allPts.findIndex((p) => p.t >= cutoff);
    if (idx === -1) return [];
    return allPts.slice(Math.max(0, idx - 1));
  }, [allPts, period]);

  // ~40 evenly spaced samples of the visible curve for the KPI sparkline.
  const sparkPts = useMemo(() => {
    if (pts.length < 2) return undefined;
    const step = Math.max(1, Math.floor(pts.length / 40));
    const out: number[] = [];
    for (let i = 0; i < pts.length; i += step) out.push(pts[i].v);
    if (out.length && out[out.length - 1] !== pts[pts.length - 1].v) out.push(pts[pts.length - 1].v);
    return out.length > 1 ? out : undefined;
  }, [pts]);

  // sport distribution with pct. Memoised because both of these feed straight
  // into <Donut> / <PLBars>: a fresh array identity on every render made the
  // charts rebuild their geometry even when the underlying data hadn't moved.
  const sportsWithPct = useMemo(() => {
    const sports = data?.bySport ?? [];
    const totalSportBets = sports.reduce((a, s) => a + s.bets, 0) || 1;
    // Largest share first: the bar shows share, so the list reads as a ranking.
    return sports
      .map((s) => ({ ...s, pct: Math.round((s.bets / totalSportBets) * 100) }))
      .sort((a, b) => b.bets - a.bets);
  }, [data?.bySport]);

  const months = useMemo(
    () => (data?.monthly ?? []).map((mo) => ({ m: monthLabel(mo.month), units: mo.profitUnits })),
    [data?.monthly]
  );
  // First year present in the data -> "sedan 2023" copy in the header.
  const allMonths = data?.byMonth ?? [];
  const rangeLabel = allMonths.length ? allMonths[0].month.slice(0, 4) : "";
  const ins = data?.insights;
  const risk = data?.openRisk;

  // Current month/year realised P/L (units) for the goal-pace card.
  const now = new Date();
  const curYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthProfitU = (data?.byMonth ?? []).find((mo) => mo.month === curYM)?.profitUnits ?? 0;
  const yearProfitU = (data?.byYear ?? []).find((y) => y.key === String(now.getFullYear()))?.profitUnits ?? 0;

  // Per-user header: "Jonatans Betting Översikt" for jonatan, etc.
  const username = data?.username;
  const title = username
    ? `${username[0].toUpperCase() + username.slice(1)}s Betting Översikt`
    : "Betting Översikt";

  const settled = (m?.settledBets ?? 0).toLocaleString("sv-SE");

  return (
    <div className="ap-dashboard">
      <Topbar
        title={title}
        docTitle="Betting Översikt"
        sub={
          <>
            {(data?.metrics.totalBets ?? 0).toLocaleString("sv-SE")} spel{rangeLabel ? ` sedan ${rangeLabel}` : " · ingen historik"}
            {risk ? ` · ${krFmt(risk.stakeUnits * unit)} exponerat` : ""}
          </>
        }
      />

      {data ? (
        <DayPanel day={data.day} bets={data.dayBets} lastDay={data.lastDay} unit={unit} onChanged={revalidateAll} />
      ) : error && !loading ? (
        <Card className="ap-day-failed">
          <span role="alert">Spelen kunde inte hämtas.</span>
          <button type="button" className="ap-btn" onClick={revalidateAll}>Försök igen</button>
        </Card>
      ) : (
        <SkeletonCard chartH={220} />
      )}

      {/* Tilt guard — only visible when budgets/chasing trip */}
      {data?.tilt && <TiltBanner tilt={data.tilt} unit={unit} />}

      {/* One period for everything below: every figure and the curve follow it. */}
      <div className="ap-sec-head">
        <h2 className="ap-sec-title">Utveckling</h2>
        <div className="ap-seg" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.key} className={period === p.key ? "is-active" : ""} aria-pressed={period === p.key} onClick={() => setPeriod(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Six figures in one ruled strip. Colour only where the sign means something. */}
      <section className="ap-kpi-grid" aria-label="Nyckeltal">
        {loading && !data
          ? Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} />)
          : (
            <>
              <Kpi
                label="Nettoresultat"
                tone={headlineKr >= 0 ? "pos" : "neg"}
                value={<CountUp value={headlineKr} format={(n) => krFmt(n, true)} />}
                spark={sparkPts}
                trend={periodTrend}
                meta={`${uFmt(m?.profitUnits ?? 0, true)}`}
              />
              <Kpi
                label="ROI"
                tone={m?.roiPct == null ? undefined : m.roiPct >= 0 ? "pos" : "neg"}
                hint="Avkastning på insatt kapital: nettoresultat delat med totalt insatt belopp på avgjorda spel."
                value={pctFmt(m?.roiPct ?? null, true)}
                trend={`${krShort((m?.stakedUnits ?? 0) * unit, false)} insatt`}
              />
              <Kpi
                label="Träffprocent"
                value={pctFmt(m?.winRatePct ?? null)}
                trend={streakText(ins?.streaks)}
                trendTone={streakTone(ins?.streaks) ?? "flat"}
                meta={`${m?.wins ?? 0}V · ${m?.losses ?? 0}F`}
              />
              <Kpi
                label="CLV"
                tone={m?.clvPct == null ? undefined : m.clvPct >= 0 ? "pos" : "neg"}
                hint="Closing line value: hur mycket bättre ditt odds var än det rättvisa priset vid stängning. Bara uppmätta priser räknas. Att slå stängningen över tid är den bästa indikatorn på edge."
                value={pctFmt(m?.clvPct ?? null, true)}
                trend={
                  m?.clvSampleSize
                    ? `${Math.round(((m.clvBeatCount ?? 0) / m.clvSampleSize) * 100)} % slår stängning`
                    : "Ingen uppmätt stängning"
                }
                meta={m?.clvSampleSize ? `${m.clvSampleSize} spel` : undefined}
              />
              <Kpi
                label="Medianodds"
                hint="Medianodds på avgjorda spel — inte snittet, som ett fåtal kombispel över 100x drar upp så att det slutar beskriva vad du faktiskt spelar. Placeholder-odds 1,01 räknas inte."
                value={m?.medianOdds != null ? m.medianOdds.toFixed(2) : "—"}
                trend={avgStakeU != null ? `${avgStakeU.toFixed(2)}U snittinsats` : "—"}
              />
              <Kpi
                label="Max drawdown"
                tone={ddU > 0 ? "neg" : undefined}
                hint="Största fall från en topp till efterföljande botten inom vald period."
                value={ddU > 0 ? krShort(-ddU * unit, false) : "—"}
                trend={periodTrend}
                meta={`${settled} avgjorda`}
              />
            </>
          )}
      </section>

      <div className="ap-board">
        <Card className="ap-chartcard" style={{ padding: 0 }}>
          <div className="ap-card-head">
            <h2 className="ap-card-title">Resultatutveckling</h2>
            <span className="ap-t-sm ap-t-dim2">
              {settled} avgjorda · {period === "all" ? "hela perioden" : periodLabel}
            </span>
          </div>
          <div className="ap-chart-body">
            {loading && !data ? (
              <Skeleton h={300} />
            ) : (
              <InteractiveLineChart points={pts} w={900} h={300} formatValue={(v) => krFmt(v)} formatAxis={(v) => krShort(v)} />
            )}
          </div>
        </Card>
      </div>

      {/* Where the result came from: by month, by sport, against the goal. */}
      <div className="ap-board c3">
        <Card>
          <PanelHead title="P/L per månad" sub="Units, senaste månaderna" />
          <PLBars data={months} h={150} />
        </Card>
        <Card>
          <PanelHead title="Per sport" sub="Andel av spelen · resultat" />
          <div className="ap-rank">
            {sportsWithPct.length === 0 && <span className="ap-note">Ingen data än</span>}
            {sportsWithPct.slice(0, 6).map((s) => (
              <div key={s.key} className="ap-rank-row">
                <SportMark sport={s.key} long />
                <span className="ap-rank-bar" aria-hidden="true">
                  <i style={{ width: `${s.pct}%`, background: "var(--dim2)" }} />
                </span>
                <span className="ap-num ap-r ap-t-dim">{s.pct}%</span>
                <span className={"ap-num ap-r " + (s.profitUnits >= 0 ? "pos" : "neg")}>{krShort(s.profitUnits * unit, true)}</span>
              </div>
            ))}
          </div>
        </Card>
        {!loading && data ? (
          <GoalCard monthProfitUnits={monthProfitU} yearProfitUnits={yearProfitU} unit={unit} />
        ) : (
          <SkeletonCard />
        )}
      </div>
    </div>
  );
}

function monthLabel(ym: string): string {
  // ym = "2026-05" -> "Maj"
  const months = ["Jan", "Feb", "Mar", "Apr", "Maj", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"];
  const mi = parseInt(ym.slice(5, 7), 10) - 1;
  return months[mi] ?? ym;
}


function streakText(s?: StreakInfo): string {
  if (!s || s.currentType === "none" || s.current === 0) return "—";
  const noun = s.currentType === "win" ? (s.current === 1 ? "vinst" : "vinster") : (s.current === 1 ? "förlust" : "förluster");
  return `${s.current} ${noun} i rad`;
}

function streakTone(s?: StreakInfo): "pos" | "neg" | undefined {
  if (!s || s.currentType === "none") return undefined;
  return s.currentType === "win" ? "pos" : "neg";
}
