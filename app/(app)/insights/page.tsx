"use client";

import { useMemo, useState } from "react";
import { Topbar } from "@/components/Shell";
import { Card, LoadFailed, Skeleton, SkeletonCard, SectionHead, Field, AnchorTabs } from "@/components/ui";
import { HBar, CompareChart, type TimePoint } from "@/components/charts";
import { KellyCard } from "@/components/KellyCard";
import { ReportCard } from "@/components/ReportCard";
import { EdgePanel } from "@/components/EdgePanel";
import { LuckCard } from "@/components/LuckCard";
import { MarketCostCard } from "@/components/MarketCostCard";
import { OwnPriceCard } from "@/components/OwnPriceCard";
import { StatTile, MiniStat } from "@/components/stats";
import { useTheme } from "@/components/ThemeProvider";
import { revalidateAll, useMetrics, useBets, useMarketCost } from "@/lib/useData";
import { uFmt, krShort, krFmt, pctFmt, dateShort } from "@/lib/format";
import { settledProfit, isSettled, countsForWinRate, isMultiBet, isWinLike } from "@/lib/betting";
import { betCategory } from "@/lib/discipline";
import { ANALYSIS_PERIODS, filterByPeriod, minSettledFor, periodByKey } from "@/lib/periods";
import type { BetListDTO } from "@/lib/types";
import type { ChartColors } from "@/lib/theme";
import { I, IC } from "@/components/icons";

const WEEKDAYS = ["Mån", "Tis", "Ons", "Tor", "Fre", "Lör", "Sön"];
const MONTH_NAMES = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
function monthLabel(ym?: string): string {
  if (!ym) return "—";
  const [y, m] = ym.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? m} ${y}`;
}

export default function InsightsPage() {
  const { cc } = useTheme();
  const { data, loading, error } = useMetrics();
  const { bets, loading: betsLoading, error: betsError } = useBets();
  const { data: marketCost } = useMarketCost();
  // Avsnittet finns bara för den som har spel med rättvist slutpris.
  const ownPrices = marketCost?.price.all.book.length ? marketCost.price : null;
  const unit = data?.settings.unitValue ?? 100;
  const ins = data?.insights;
  // Bankroll for the Kelly calculator: starting bankroll + realised P/L.
  const bankrollU = (data?.settings.startingBankrollUnits ?? 100) + (data?.metrics.profitUnits ?? 0);

  const streakValue = !ins || ins.streaks.currentType === "none"
    ? "—"
    : `${ins.streaks.current} ${
        ins.streaks.currentType === "win"
          ? ins.streaks.current === 1 ? "vinst" : "vinster"
          : ins.streaks.current === 1 ? "förlust" : "förluster"
      }`;
  const streakTone = ins?.streaks.currentType === "win" ? "pos" : ins?.streaks.currentType === "loss" ? "neg" : "";

  const mom = ins?.monthCurrent;
  const momPrev = ins?.monthPrevious;
  const momDelta = mom && momPrev ? mom.profitUnits - momPrev.profitUnits : null;

  const weekdays = ins?.byWeekday ?? [];
  const maxWd = Math.max(1, ...weekdays.map((w) => Math.abs(w.profitUnits)));

  // One window for the whole analysis block below. The journal covers several
  // seasons and they do not describe the same bettor, so it opens on the last year.
  const [periodKey, setPeriodKey] = useState("12m");
  const period = periodByKey(ANALYSIS_PERIODS, periodKey);
  const windowBets = useMemo(() => filterByPeriod(bets, period.days), [bets, period.days]);

  return (
    <div>
      <Topbar title="Insikter" sub="Din form, dina rekord och dina mönster" />

      {loading && !data && (
        <>
          <div className="ap-kpi-row">
            <SkeletonCard /><SkeletonCard /><SkeletonCard /><SkeletonCard />
          </div>
          <Card>
            <Skeleton w={120} h={12} />
            <Skeleton h={120} style={{ marginTop: 14 }} />
          </Card>
        </>
      )}

      {error && !loading && !data && (
        <Card><LoadFailed onRetry={revalidateAll} what="Statistiken" /></Card>
      )}

      {data && (
        <>
          <AnchorTabs
            label="Avsnitt"
            items={[
              { id: "rapporter", label: "Rapporter" },
              { id: "tur", label: "Bra eller tur" },
              ...(ownPrices ? [{ id: "pris", label: "Ditt pris" }] : []),
              ...(marketCost ? [{ id: "kostnad", label: "Kostnad" }] : []),
              { id: "lackor", label: "Segment" },
              { id: "form", label: "Form" },
              { id: "verktyg", label: "Verktyg" },
            ]}
          />

          <SectionHead id="rapporter" title="Rapporter" sub="veckan och månaden mot föregående" />

          {(data.weekly || data.monthlyReport) && (
            <div className="ap-grid ap-two" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 12 }}>
              {data.weekly && (
                <ReportCard
                  title="Veckorapport"
                  periodLabel={`v.${data.weekly.current.weekNo} · ${dateShort(data.weekly.current.start)}–${dateShort(data.weekly.current.end)}`}
                  currentTitle={`Denna vecka (v.${data.weekly.current.weekNo})`}
                  previousTitle={`Förra veckan (v.${data.weekly.previous.weekNo})`}
                  compareLabel="vs förra veckan"
                  bestLabel="Veckans bästa"
                  worstLabel="Veckans sämsta"
                  current={data.weekly.current}
                  previous={data.weekly.previous}
                  unit={unit}
                />
              )}
              {data.monthlyReport && (
                <ReportCard
                  title="Månadsrapport"
                  periodLabel={`${dateShort(data.monthlyReport.current.start)}–${dateShort(data.monthlyReport.current.end)}`}
                  currentTitle={monthLabel(data.monthlyReport.current.month)}
                  previousTitle={monthLabel(data.monthlyReport.previous.month)}
                  compareLabel={`vs ${monthLabel(data.monthlyReport.previous.month)}`}
                  bestLabel="Månadens bästa"
                  worstLabel="Månadens sämsta"
                  current={data.monthlyReport.current}
                  previous={data.monthlyReport.previous}
                  unit={unit}
                />
              )}
            </div>
          )}

          <SectionHead id="tur" title="Bra eller tur" sub="hur mycket av resultatet slumpen kan förklara" />

          {!betsLoading && bets.length === 0 && (
            betsError ? <Card><LoadFailed onRetry={revalidateAll} /></Card> : <p className="ap-note">Inga spel än.</p>
          )}

          {!betsLoading && bets.length > 0 && (
            <>
              <div className="ap-period-bar">
                <span className="ap-label">Analysperiod</span>
                <div className="ap-seg">
                  {ANALYSIS_PERIODS.map((p) => (
                    <button
                      key={p.key}
                      className={periodKey === p.key ? "is-active" : ""}
                      onClick={() => setPeriodKey(p.key)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <span style={{ color: "var(--dim2)", fontSize: "var(--fs-sm)" }}>
                  {windowBets.length.toLocaleString("sv-SE")} spel · styr även {ownPrices ? "ditt pris, " : ""}{marketCost ? "kostnaden, " : ""}segmenten och simulatorn
                </span>
              </div>
              <LuckCard bets={windowBets} unit={unit} minSportBets={minSettledFor(period.days)} wholeHistory={!period.days} />
            </>
          )}

          {ownPrices && (
            <>
              <SectionHead id="pris" title="Ditt pris mot marknaden" sub="dina odds mot rättvist slutpris" />
              <OwnPriceCard prices={ownPrices[periodKey]} />
            </>
          )}

          {marketCost && (
            <>
              <SectionHead id="kostnad" title="Vad marknaden kostar" sub={`räknad ${dateShort(marketCost.table.at)}`} />
              <MarketCostCard table={marketCost.table} own={marketCost.own[periodKey] ?? []} />
            </>
          )}

          <SectionHead id="lackor" title="Segment" sub="vad som har kostat och gett · historik, inte prognos" />

          {!betsLoading && bets.length > 0 && (
            <EdgePanel bets={bets} unit={unit} days={period.days} periodLabel={period.label} />
          )}

          <SectionHead id="form" title="Form" sub="sviter, bästa och sämsta dag, veckodagar" />

          <div className="ap-kpi-grid">
            <StatTile label="Nuvarande svit" value={streakValue} tone={streakTone} sub={ins?.streaks.currentType === "none" ? "ingen data" : "i rad"} />
            <StatTile label="Längsta vinstsvit" value={ins ? `${ins.streaks.longestWin}` : "—"} tone="pos" sub="i rad" />
            <StatTile label="Längsta förlustsvit" value={ins ? `${ins.streaks.longestLoss}` : "—"} tone="neg" sub="i rad" />
            <StatTile
              label={mom ? `Månaden · ${monthLabel(mom.month)}` : "Den här månaden"}
              value={mom ? krShort(mom.profitUnits * unit, true) : "—"}
              tone={mom ? (mom.profitUnits >= 0 ? "pos" : "neg") : ""}
              sub={mom ? `${mom.bets} bets${momDelta != null ? ` · ${momDelta >= 0 ? "▲" : "▼"} ${uFmt(Math.abs(momDelta))} vs ${monthLabel(momPrev?.month)}` : ""}` : "ingen data"}
            />
            <StatTile
              label="Bästa dag"
              value={ins?.best ? krShort(ins.best.profitUnits * unit, true) : "—"}
              tone={ins?.best ? "pos" : ""}
              sub={ins?.best ? `${dateShort(ins.best.date)} · ${ins.best.bets} bets · ${uFmt(ins.best.profitUnits, true)}` : "ingen data"}
            />
            <StatTile
              label="Sämsta dag"
              value={ins?.worst ? krShort(ins.worst.profitUnits * unit, true) : "—"}
              tone={ins?.worst ? "neg" : ""}
              sub={ins?.worst ? `${dateShort(ins.worst.date)} · ${ins.worst.bets} bets · ${uFmt(ins.worst.profitUnits, true)}` : "ingen data"}
            />
          </div>

          <Card style={{ marginBottom: 12 }}>
            <div className="ap-panel-head">
              <h3 className="ap-card-title">P/L per veckodag</h3>
            </div>
            <div className="ap-bd">
              {weekdays.every((w) => w.bets === 0) && <span className="ap-note">Ingen data</span>}
              {weekdays.map((w) => (
                w.bets > 0 && (
                  <div key={w.weekday} className="ap-bd-row">
                    <div className="ap-bd-line">
                      <span className="ap-bd-name">
                        <span>{WEEKDAYS[w.weekday]}</span>
                        <small>{w.bets} bets</small>
                      </span>
                      <span className="ap-num ap-bd-val">
                        <em className={w.profitUnits >= 0 ? "pos" : "neg"}>{krShort(w.profitUnits * unit, true)}</em>
                        <small>{pctFmt(w.roiPct, true)}</small>
                      </span>
                    </div>
                    <HBar pct={Math.max((Math.abs(w.profitUnits) / maxWd) * 100, 2)} color={w.profitUnits >= 0 ? cc.pos : cc.red} track={cc.grid} h={3} />
                  </div>
                )
              ))}
            </div>
          </Card>

          <SectionHead id="verktyg" title="Verktyg" sub="Kelly och simulatorn" />

          <KellyCard defaultBankrollUnits={bankrollU} unit={unit} />

          {!betsLoading && bets.length > 0 && <Simulator bets={windowBets} unit={unit} cc={cc} periodLabel={period.label} />}
        </>
      )}
    </div>
  );
}

/* ----------------------------- Tänk om-simulatorn -------------------------- */

const EDGE_PRESET = new Set(["Skott", "Returer", "Hörnor", "Halvlek"]);

interface SimResult {
  actual: TimePoint[];
  filtered: TimePoint[];
  nBets: number;
  profitUnits: number;
  stakedUnits: number;
  winRatePct: number | null;
  actualProfitUnits: number;
}

function Simulator({ bets, unit, cc, periodLabel }: { bets: BetListDTO[]; unit: number; cc: ChartColors; periodLabel: string }) {
  const [cats, setCats] = useState<Set<string>>(new Set(EDGE_PRESET));
  const [oddsMin, setOddsMin] = useState("1.5");
  const [oddsMax, setOddsMax] = useState("3");
  const [maxStake, setMaxStake] = useState("");
  const [singlesOnly, setSinglesOnly] = useState(true);

  // Category chip list: every category seen in the history, biggest first.
  const allCats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of bets) {
      const c = betCategory({ selection: b.selection, market: b.market });
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  }, [bets]);

  const sim = useMemo<SimResult>(() => {
    const lo = parseFloat(oddsMin.replace(",", "."));
    const hi = parseFloat(oddsMax.replace(",", "."));
    const cap = parseFloat(maxStake.replace(",", "."));
    const hasLo = Number.isFinite(lo);
    const hasHi = Number.isFinite(hi);
    const hasCap = Number.isFinite(cap) && cap > 0;

    const settled = bets
      .filter((b) => isSettled(b.outcome))
      .map((b) => ({ b, t: Date.parse(b.eventAt ?? b.placedAt) }))
      .filter((x) => Number.isFinite(x.t))
      .sort((a, b) => a.t - b.t);

    const actual: TimePoint[] = [];
    const filtered: TimePoint[] = [];
    let cumA = 0;
    let cumF = 0;
    let nBets = 0;
    let staked = 0;
    let wins = 0;
    let losses = 0;

    for (const { b, t } of settled) {
      const p = settledProfit(b);
      cumA += p;
      actual.push({ t, v: cumA * unit });

      if (cats.size > 0 && !cats.has(betCategory({ selection: b.selection, market: b.market }))) continue;
      if (hasLo && b.odds < lo) continue;
      if (hasHi && b.odds > hi) continue;
      if (singlesOnly && isMultiBet(b.betType)) continue;

      const scale = hasCap && b.stakeUnits > cap ? cap / b.stakeUnits : 1;
      cumF += p * scale;
      nBets += 1;
      staked += b.stakeUnits * scale;
      if (countsForWinRate(b.outcome)) {
        if (isWinLike(b.outcome)) wins += 1;
        else losses += 1;
      }
      filtered.push({ t, v: cumF * unit });
    }

    return {
      actual,
      filtered,
      nBets,
      profitUnits: cumF,
      stakedUnits: staked,
      winRatePct: wins + losses > 0 ? (wins / (wins + losses)) * 100 : null,
      actualProfitUnits: cumA,
    };
  }, [bets, cats, oddsMin, oddsMax, maxStake, singlesOnly, unit]);

  const toggleCat = (c: string) => {
    setCats((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c);
      else next.add(c);
      return next;
    });
  };

  const applyEdgePreset = () => {
    setCats(new Set(EDGE_PRESET));
    setOddsMin("1.5");
    setOddsMax("3");
    setSinglesOnly(true);
    setMaxStake("");
  };
  const reset = () => {
    setCats(new Set());
    setOddsMin("");
    setOddsMax("");
    setSinglesOnly(false);
    setMaxStake("");
  };

  const diff = (sim.profitUnits - sim.actualProfitUnits) * unit;
  const roi = sim.stakedUnits > 0 ? (sim.profitUnits / sim.stakedUnits) * 100 : null;

  return (
    <Card>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <span className="ap-label">Tänk om-simulatorn</span>
        <span style={{ color: "var(--dim2)", fontSize: "var(--fs-sm)" }}>Spela om perioden med dina regler · {periodLabel.toLowerCase()}</span>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
        <button className="ap-btn ghost" onClick={applyEdgePreset}>⚡ Edge-paketet</button>
        <button className="ap-btn ghost" onClick={reset}>Nollställ filter</button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
        {allCats.map((c) => (
          <button key={c} className={"ap-chip" + (cats.has(c) ? " is-active" : "")} aria-pressed={cats.has(c)} onClick={() => toggleCat(c)}>
            {c}
          </button>
        ))}
      </div>
      <div style={{ fontSize: "var(--fs-xs)", color: "var(--dim2)", marginTop: 6 }}>
        {cats.size === 0 ? "Inga kategorichips valda = alla kategorier ingår." : `${cats.size} kategorier valda.`}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end", marginTop: 12 }}>
        <Field label="Odds från" style={{ width: 92 }}>
          <input className="ap-input ap-num" inputMode="decimal" placeholder="alla" value={oddsMin} onChange={(e) => setOddsMin(e.target.value)} />
        </Field>
        <Field label="Odds till" style={{ width: 92 }}>
          <input className="ap-input ap-num" inputMode="decimal" placeholder="alla" value={oddsMax} onChange={(e) => setOddsMax(e.target.value)} />
        </Field>
        <Field label="Max insats (U)" style={{ width: 110 }}>
          <input className="ap-input ap-num" inputMode="decimal" placeholder="ingen" value={maxStake} onChange={(e) => setMaxStake(e.target.value)} />
        </Field>
        <button className={"ap-chip" + (singlesOnly ? " is-active" : "")} aria-pressed={singlesOnly} style={{ marginBottom: 4 }} onClick={() => setSinglesOnly(!singlesOnly)}>
          Endast singlar
        </button>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10, marginTop: 16 }}>
        <MiniStat label="Bets" value={sim.nBets.toLocaleString("sv-SE")} />
        <MiniStat label="P/L" value={krFmt(sim.profitUnits * unit, true)} tone={sim.profitUnits >= 0 ? "pos" : "neg"} />
        <MiniStat label="ROI" value={roi != null ? pctFmt(roi, true) : "—"} tone={(roi ?? 0) >= 0 ? "pos" : "neg"} />
        <MiniStat label="Träff" value={sim.winRatePct != null ? pctFmt(sim.winRatePct) : "—"} />
      </div>

      <div style={{ fontSize: "var(--fs-md)", color: "var(--dim)", marginTop: 14, lineHeight: 1.5 }}>
        Med de här reglerna hade du legat på{" "}
        <span className={"ap-num " + (sim.profitUnits >= 0 ? "pos" : "neg")} style={{ fontWeight: 600 }}>{krFmt(sim.profitUnits * unit, true)}</span>
        {" — "}
        <span className={"ap-num " + (diff >= 0 ? "pos" : "neg")} style={{ fontWeight: 600 }}>{krFmt(Math.abs(diff))}</span>{" "}
        {diff >= 0 ? "bättre" : "sämre"} än ditt verkliga resultat.
      </div>

      <div style={{ marginTop: 14 }}>
        <CompareChart a={sim.actual} b={sim.filtered} h={210} formatValue={(v) => krShort(v)} />
        <div style={{ display: "flex", gap: 16, marginTop: 10 }}>
          <span className="ap-leg" style={{ color: "var(--dim)", fontSize: "var(--fs-sm)" }}>
            <span className="ap-dot" style={{ background: "var(--dim2)" }} /> Verklig P/L
          </span>
          <span className="ap-leg" style={{ color: "var(--dim)", fontSize: "var(--fs-sm)" }}>
            <span className="ap-dot" style={{ background: "var(--chart)" }} /> Scenario
          </span>
        </div>
      </div>
    </Card>
  );
}
