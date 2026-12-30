"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Topbar } from "@/components/Shell";
import { Empty, LoadFailed, SportMark } from "@/components/ui";
import { ResultBadge } from "@/components/ResultBadge";
import { ScreenshotImportButton } from "@/components/ScreenshotImportButton";
import { BetTags } from "@/components/BetTags";
// Both dialogs open from a row action, so they are fetched on first use rather
// than shipped in this route's chunk (AddBetModal alone is ~34 kB). The `*Used`
// flags keep them mounted afterwards, preserving the previous behaviour where
// the components stayed alive between opens.
const AddBetModal = dynamic(() => import("@/components/AddBetModal").then((m) => m.AddBetModal), {
  ssr: false,
});
const SettlementDialog = dynamic(
  () => import("@/components/SettlementDialog").then((m) => m.SettlementDialog),
  { ssr: false }
);
import { ClvCell, type ClvSaved } from "@/components/ClvCell";
import { useReceiptBatch } from "@/components/bets/useReceiptBatch";
import { ReceiptBatch } from "@/components/bets/ReceiptBatch";
import { StatTile } from "@/components/stats";
import { BetLine, startTime } from "@/components/bets/BetLine";
import { DayHeading } from "@/components/bets/DayHeading";
import { betDay, dayTotals, groupByDay } from "@/lib/betDays";
import { revalidateAll, useBets } from "@/lib/useData";
import { api } from "@/lib/fetcher";
import { toast, outcomeLabel, outcomeTone } from "@/lib/toast";
import { uFmt, pctFmt, krFmt, krShort } from "@/lib/format";
import { computeMetrics, type BetLike, type Outcome } from "@/lib/betting";
import {
  QUALITY_FLAG_LABELS,
  findSuspectedDuplicates,
  flagsFor,
  missingClosing,
  type QualityFlag,
} from "@/lib/dataQuality";
import { I, IC } from "@/components/icons";
import {
  BOOKMAKERS,
  SCOPES,
  SCOPE_LABELS,
  EVENT_KINDS,
  TOURNAMENT_STAGES,
  VM_2026_LEAGUE,
} from "@/lib/constants";
import type { BetDTO, BetListDTO } from "@/lib/types";

const GRID = "58px 44px minmax(0,1.3fr) minmax(0,1.6fr) 92px 50px 78px 60px 64px 92px 150px";
const PAGE = 100;
const RES_CHIPS: [string, string][] = [
  ["alla", "Alla"],
  ["pending", "Öppna"],
  ["win", "Vunna"],
  ["loss", "Förlorade"],
  ["push", "Push"],
];
const EMPTY_IDS: Set<string> = new Set();
const MONTHS_SV = ["Januari", "Februari", "Mars", "April", "Maj", "Juni", "Juli", "Augusti", "September", "Oktober", "November", "December"];

export default function BetsPage() {
  const { bets, settings, loading, error: betsError, reload } = useBets();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BetDTO | null>(null);
  const [settling, setSettling] = useState<BetListDTO | null>(null);
  // Sticky flags: once a dialog has been opened it stays mounted, so its lazy
  // chunk is fetched on first use and its state survives close/reopen.
  const [modalUsed, setModalUsed] = useState(false);
  const [settleUsed, setSettleUsed] = useState(false);
  const [q, setQ] = useState("");
  const [sport, setSport] = useState("Alla sporter");
  const [league, setLeague] = useState("");
  const [book, setBook] = useState("Alla bookmakers");
  const [market, setMarket] = useState(""); // detaljerad marknad (marketCategory)
  const [scope, setScope] = useState(""); // player | team | match
  const [eventKind, setEventKind] = useState("");
  const [stage, setStage] = useState("");
  const [res, setRes] = useState("alla");
  // Data-quality entry points, linked from Inställningar and the CLV card.
  const [flag, setFlag] = useState("");
  const [clv, setClv] = useState("");
  const [day, setDay] = useState(""); // YYYY-MM-DD, specific day
  const [year, setYear] = useState("Alla år");
  const [month, setMonth] = useState("Alla månader");
  const [shown, setShown] = useState(PAGE);
  // The one bet folded out in the phone list.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Local CLV overrides so the list/metrics update without waiting for a full reload.
  const [clvById, setClvById] = useState<Record<string, ClvSaved>>({});

  const applyClv = (b: BetListDTO): BetListDTO => {
    const o = clvById[b.id];
    return o ? { ...b, closingOdds: o.closingOdds, closingSource: o.closingSource, clvPct: o.clvPct } : b;
  };

  // Ny lista från servern gäller före lokala värden. Samma objekt tillbaka när
  // det är tomt: useBets ger en ny [] varje rendering medan listan laddas.
  useEffect(() => {
    setClvById((prev) => (Object.keys(prev).length ? {} : prev));
  }, [bets]);

  const onClvSaved = (id: string, next: ClvSaved) => {
    setClvById((prev) => ({ ...prev, [id]: next }));
  };

  // Mirror filters in the URL query so a filtered view is shareable and survives
  // reload. Read once on mount; the first write is skipped so it can't clobber.
  const urlSynced = useRef(false);
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.has("q")) setQ(sp.get("q") || "");
    if (sp.has("sport")) setSport(sp.get("sport") || "Alla sporter");
    if (sp.has("league")) setLeague(sp.get("league") || "");
    if (sp.has("book")) setBook(sp.get("book") || "Alla bookmakers");
    if (sp.has("market")) setMarket(sp.get("market") || "");
    if (sp.has("scope")) setScope(sp.get("scope") || "");
    if (sp.has("eventKind")) setEventKind(sp.get("eventKind") || "");
    if (sp.has("stage")) setStage(sp.get("stage") || "");
    if (sp.has("res")) setRes(sp.get("res") || "alla");
    if (sp.has("flag")) setFlag(sp.get("flag") || "");
    if (sp.has("clv")) setClv(sp.get("clv") || "");
    if (sp.has("day")) setDay(sp.get("day") || "");
    if (sp.has("year")) setYear(sp.get("year") || "Alla år");
    if (sp.has("month")) setMonth(sp.get("month") || "Alla månader");
    if (sp.has("sort")) setSortOrder((sp.get("sort") as "desc" | "asc") || "desc");
  }, []);
  useEffect(() => {
    if (!urlSynced.current) {
      urlSynced.current = true;
      return;
    }
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (sport !== "Alla sporter") sp.set("sport", sport);
    if (league) sp.set("league", league);
    if (book !== "Alla bookmakers") sp.set("book", book);
    if (market) sp.set("market", market);
    if (scope) sp.set("scope", scope);
    if (eventKind) sp.set("eventKind", eventKind);
    if (stage) sp.set("stage", stage);
    if (res !== "alla") sp.set("res", res);
    if (flag) sp.set("flag", flag);
    if (clv) sp.set("clv", clv);
    if (day) sp.set("day", day);
    if (year !== "Alla år") sp.set("year", year);
    if (month !== "Alla månader") sp.set("month", month);
    if (sortOrder !== "desc") sp.set("sort", sortOrder);
    const qs = sp.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [q, sport, league, book, market, scope, eventKind, stage, res, flag, clv, day, year, month, sortOrder]);

  const unit = settings?.unitValue ?? 100;

  const receipts = useReceiptBatch({ bets, unitValue: unit, onSaved: revalidateAll });
  const prefill = receipts.form?.prefill ?? null;

  const modalOpen = adding || !!editing || !!prefill;
  useEffect(() => {
    if (modalOpen) setModalUsed(true);
  }, [modalOpen]);
  useEffect(() => {
    if (settling) setSettleUsed(true);
  }, [settling]);

  const closeModal = () => {
    // A receipt read while another bet was being edited comes up after it.
    if (adding || editing) {
      setAdding(false);
      setEditing(null);
    } else if (receipts.form) receipts.closeForm();
  };

  const sports = useMemo(() => Array.from(new Set(bets.map((b) => b.sport).filter(Boolean))) as string[], [bets]);
  const leagues = useMemo(
    () => (Array.from(new Set(bets.map((b) => b.league).filter(Boolean))) as string[]).sort((a, b) => a.localeCompare(b, "sv")),
    [bets]
  );
  const books = useMemo(() => Array.from(new Set(bets.map((b) => b.bookmaker).filter(Boolean))) as string[], [bets]);
  // What a receipt can be answered with: the known books plus the ones in the log.
  const bookChoices = useMemo(
    () =>
      Array.from(new Set([...BOOKMAKERS, ...books]))
        .filter((v) => v !== "Other" && v !== "Okänd")
        .sort((a, b) => a.localeCompare(b, "sv")),
    [books]
  );
  const markets = useMemo(
    () =>
      (Array.from(new Set(bets.map((b) => b.marketCategory).filter(Boolean))) as string[])
        .sort((a, b) => a.localeCompare(b, "sv")),
    [bets]
  );
  // Only offer scopes that actually occur in the data.
  const scopes = useMemo(
    () => SCOPES.filter((sc) => bets.some((b) => b.marketScope === sc.value)),
    [bets]
  );
  const years = useMemo(
    () => Array.from(new Set(bets.map((b) => betDay(b).slice(0, 4)))).sort().reverse(),
    [bets]
  );
  const rangeLabel = years.length ? (years[0] === years[years.length - 1] ? years[0] : `${years[years.length - 1]}–${years[0]}`) : "";

  // Data-quality flags are computed over the whole list once, since a duplicate
  // is only recognisable relative to its neighbours.
  const dupes = useMemo(() => (flag === "dupe" ? findSuspectedDuplicates(bets) : EMPTY_IDS), [bets, flag]);

  const filtered = useMemo(() => {
    return bets.map(applyClv).filter((b) => {
      if (clv === "missing" && !missingClosing(b)) return false;
      if (flag && !flagsFor(b, dupes).includes(flag as QualityFlag)) return false;
      if (sport !== "Alla sporter" && b.sport !== sport) return false;
      if (league && b.league !== league) return false;
      if (book !== "Alla bookmakers" && b.bookmaker !== book) return false;
      if (market && b.marketCategory !== market) return false;
      if (scope && b.marketScope !== scope) return false;
      if (eventKind && b.eventKind !== eventKind) return false;
      if (stage && b.tournamentStage !== stage) return false;
      if (res === "win" && !(b.outcome === "win" || b.outcome === "half_win")) return false;
      if (res === "loss" && !(b.outcome === "loss" || b.outcome === "half_loss")) return false;
      if (res === "pending" && b.outcome !== "pending") return false;
      if (res === "push" && !(b.outcome === "push" || b.outcome === "void")) return false;
      if (day) {
        if (betDay(b) !== day) return false;
      } else if (year !== "Alla år" || month !== "Alla månader") {
        const [y, m] = betDay(b).split("-");
        if (year !== "Alla år" && y !== year) return false;
        if (month !== "Alla månader" && String(Number(m)) !== month) return false;
      }
      if (q) {
        const s = `${b.event} ${b.league ?? ""} ${b.selection} ${b.bookmaker ?? ""} ${b.marketCategory ?? ""} ${b.marketScope ? SCOPE_LABELS[b.marketScope] ?? "" : ""} ${b.eventKind} ${b.tournamentStage ?? ""}`.toLowerCase();
        if (!s.includes(q.toLowerCase())) return false;
      }
      return true;
    });
  }, [bets, clvById, sport, league, book, market, scope, eventKind, stage, res, flag, clv, dupes, q, day, year, month]); // eslint-disable-line react-hooks/exhaustive-deps

  // Render at most `shown` rows; reset when any filter or sort order changes.
  useEffect(() => {
    setShown(PAGE);
  }, [sport, league, book, market, scope, eventKind, stage, res, flag, clv, q, day, year, month, sortOrder]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      const da = new Date(a.eventAt ?? a.placedAt).getTime();
      const db = new Date(b.eventAt ?? b.placedAt).getTime();
      return sortOrder === "desc" ? db - da : da - db;
    });
    return list;
  }, [filtered, sortOrder]);

  const visible = useMemo(() => sorted.slice(0, shown), [sorted, shown]);
  const remaining = sorted.length - visible.length;
  const days = useMemo(() => groupByDay(visible), [visible]);
  const totals = useMemo(() => dayTotals(sorted), [sorted]);
  const advancedCount = [
    sport !== "Alla sporter",
    !!league,
    book !== "Alla bookmakers",
    !!market,
    !!scope,
    !!eventKind,
    !!stage,
    !!day,
    year !== "Alla år",
    month !== "Alla månader",
  ].filter(Boolean).length;

  const clearAdvanced = () => {
    setSport("Alla sporter");
    setLeague("");
    setBook("Alla bookmakers");
    setMarket("");
    setScope("");
    setEventKind("");
    setStage("");
    setDay("");
    setYear("Alla år");
    setMonth("Alla månader");
  };

  const metrics = useMemo(() => {
    const likes: BetLike[] = filtered.map((b) => ({
      odds: b.odds,
      stakeUnits: b.stakeUnits,
      outcome: b.outcome as Outcome,
      closingOdds: b.closingOdds,
      closingSource: b.closingSource,
      boosted: b.boosted,
      profitUnits: b.profitUnits,
    }));
    return computeMetrics(likes);
  }, [filtered]);

  const sel = (name: string, val: string, set: (v: string) => void, opts: string[]) => (
    <div className="ap-select">
      <select aria-label={name} value={val} onChange={(e) => set(e.target.value)}>
        {opts.map((o) => <option key={o}>{o}</option>)}
      </select>
    </div>
  );

  const settle = async (id: string, outcome: string) => {
    try {
      await api.post(`/api/bets/${id}/settle`, {
        outcome,
        reason: "Snabbrättning i betlistan",
      });
      const b = bets.find((x) => x.id === id);
      toast({
        title: `Rättad · ${outcomeLabel(outcome)}`,
        detail: b ? (b.selection ? `${b.selection} — ${b.event}` : b.event) : undefined,
        tone: outcomeTone(outcome),
        action: {
          label: "Ångra",
          run: async () => {
            try {
              await api.del(`/api/bets/${id}/settle`);
              toast({ title: "Rättning ångrad", detail: b?.event });
              revalidateAll();
            } catch (err) {
              toast({ title: "Kunde inte ångra", detail: (err as Error).message, tone: "neg" });
            }
          },
        },
      });
      revalidateAll();
    } catch (error) {
      toast({ title: "Kunde inte rätta", detail: (error as Error).message, tone: "neg" });
    }
  };
  const del = async (b: BetListDTO) => {
    if (!confirm(`Ta bort betet "${b.event}"?`)) return;
    await api.del(`/api/bets/${b.id}`);
    toast({ title: "Spel borttaget", detail: b.event });
    revalidateAll();
  };
  // One-click VM 2026 tag toggle (stored in the league field; drives the VM 2026 page).
  const toggleVM = async (b: BetListDTO) => {
    const isVM = (b.league ?? "").trim() === VM_2026_LEAGUE;
    await api.patch(`/api/bets/${b.id}`, { league: isVM ? null : VM_2026_LEAGUE });
    revalidateAll();
  };
  const openEdit = async (b: BetListDTO) => {
    try {
      const full = await api.get<BetDTO>(`/api/bets/${b.id}`);
      setEditing(full);
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const rowActions = (b: BetListDTO) => (
    <>
      {b.outcome === "pending" && (
        <>
          <button className="ap-iconbtn w" title="Markera som vunnen" aria-label="Markera som vunnen" onClick={() => settle(b.id, "win")}>
            <I p={IC.check} size={14} />
          </button>
          <button className="ap-iconbtn l" title="Markera som förlorad" aria-label="Markera som förlorad" onClick={() => settle(b.id, "loss")}>
            <I p={IC.closeCircle} size={14} />
          </button>
        </>
      )}
      <button
        className="ap-iconbtn"
        title={b.outcome === "pending" ? "Fler rättningsalternativ" : "Historik, ångra eller korrigera"}
        aria-label={b.outcome === "pending" ? "Fler rättningsalternativ" : "Historik, ångra eller korrigera"}
        onClick={() => setSettling(b)}
      >
        <I p={IC.menu} size={14} />
      </button>
      <button
        className={"ap-iconbtn" + ((b.league ?? "").trim() === VM_2026_LEAGUE ? " is-on" : "")}
        title={(b.league ?? "").trim() === VM_2026_LEAGUE ? "Ta bort VM 2026-tagg" : "Tagga som VM 2026"}
        aria-label={(b.league ?? "").trim() === VM_2026_LEAGUE ? "Ta bort VM 2026-tagg" : "Tagga som VM 2026"}
        aria-pressed={(b.league ?? "").trim() === VM_2026_LEAGUE}
        onClick={() => toggleVM(b)}
      >
        <I p={IC.trophy} size={14} />
      </button>
      <button className="ap-iconbtn" title="Redigera" aria-label="Redigera" onClick={() => openEdit(b)}>
        <I p={IC.edit} size={14} />
      </button>
      <button className="ap-iconbtn x" title="Ta bort" aria-label="Ta bort" onClick={() => del(b)}>
        <I p={IC.trash} size={14} />
      </button>
    </>
  );

  // The same errands with words on them, where there is room to fold out.
  const lineActions = (b: BetListDTO) => {
    const isVM = (b.league ?? "").trim() === VM_2026_LEAGUE;
    return (
      <>
        <button className="ap-btn ghost" onClick={() => setSettling(b)}>
          {b.outcome === "pending" ? "Rätta" : "Rätta om"}
        </button>
        <button className="ap-btn ghost" onClick={() => openEdit(b)}>Redigera</button>
        <button className={"ap-btn ghost" + (isVM ? " is-active" : "")} aria-pressed={isVM} onClick={() => toggleVM(b)}>VM 2026</button>
        <button className="ap-btn ghost is-danger" onClick={() => del(b)}>Ta bort</button>
      </>
    );
  };

  // Hämtningen misslyckades: då är listan okänd, inte tom.
  const failed = !!betsError && !loading && bets.length === 0;
  const noRows = failed ? (
    <div className="ap-panel-empty"><LoadFailed onRetry={revalidateAll} /></div>
  ) : (
    <Empty
      icon={IC.search}
      title="Inga bets matchar filtren"
      hint="Justera sökningen eller rensa filtren för att se fler."
    />
  );
  const count = (
    <span className="ap-toolbar-count">
      <b className="ap-num">{Math.min(visible.length, filtered.length)}</b> av <span className="ap-num">{filtered.length}</span>
    </span>
  );

  return (
    <div className="ap-ledger">
      <Topbar
        title="Alla bets"
        sub={failed ? undefined : `${bets.length} bets loggade${rangeLabel ? ` · ${rangeLabel}` : ""}`}
        actions={
          <>
            <a className="ap-btn ghost" href="/api/bets/export"><I p={IC.download} size={15} /><span className="ap-hide-sm">CSV</span></a>
            <ScreenshotImportButton busy={!!receipts.parsing} onFiles={receipts.add} />
          </>
        }
      />

      {/* summary strip — follows the filters */}
      {!failed && (
        <div className="ap-grid ap-kpi-row">
          <StatTile label="Filtrerad P/L" value={uFmt(metrics.profitUnits, true)} tone={metrics.profitUnits >= 0 ? "pos" : "neg"} />
          <StatTile label="ROI" value={pctFmt(metrics.roiPct, true)} tone={(metrics.roiPct ?? 0) >= 0 ? "pos" : "neg"} />
          <StatTile label="Träffprocent" value={pctFmt(metrics.winRatePct)} />
          <StatTile label="Antal bets" value={String(filtered.length)} sub={`av ${bets.length} totalt`} />
        </div>
      )}

      {/* One panel: the toolbar sits on top of the list it filters. */}
      <div className="ap-ledger-panel">
        <div className="ap-toolbar">
          <div className="ap-search">
            <I p={IC.search} size={15} />
            <input type="search" aria-label="Sök bland bets" placeholder="Sök match, liga, spel eller bookmaker…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="ap-toolbar-chips" role="group" aria-label="Resultat">
            {RES_CHIPS.map(([v, l]) => (
              <button key={v} className={"ap-chip" + (res === v ? " is-active" : "")} aria-pressed={res === v} onClick={() => setRes(v)}>{l}</button>
            ))}
            {/* Arriving from Inställningar or the CLV card: show what was applied
                and make it one click to leave. */}
            {flag && (
              <button className="ap-chip is-active" onClick={() => setFlag("")}>
                {QUALITY_FLAG_LABELS[flag as QualityFlag] ?? flag} ✕
              </button>
            )}
            {clv === "missing" && (
              <button className="ap-chip is-active" onClick={() => setClv("")}>
                Saknar stängningsodds ✕
              </button>
            )}
          </div>
          <div className="ap-toolbar-end">
            {!failed && count}
            <button className={"ap-btn ghost ap-filter-toggle" + (advancedOpen ? " is-active" : "")} aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>
              <I p={IC.filter} size={14} />
              Filter{advancedCount > 0 ? ` (${advancedCount})` : ""}
            </button>
            <div className="ap-select">
              <select aria-label="Sortering" value={sortOrder} onChange={(e) => setSortOrder(e.target.value as "desc" | "asc")}>
                <option value="desc">Nyast först</option>
                <option value="asc">Äldst först</option>
              </select>
            </div>
          </div>
        </div>

        {advancedOpen && (
          <div className="ap-filter-panel">
            <div className="ap-filter-panel-head">
              <div>
                <div role="heading" aria-level={2} className="ap-card-title">Fler filter</div>
                <div className="ap-sub">Avgränsa sport, marknad, bookmaker eller datum.</div>
              </div>
              {advancedCount > 0 && <button className="ap-link" onClick={clearAdvanced}>Rensa {advancedCount} filter</button>}
            </div>
            <div className="ap-filter-grid">
              {sel("Sport", sport, setSport, ["Alla sporter", ...sports])}
              <div className="ap-select">
                <select aria-label="Liga eller turnering" value={league} onChange={(e) => setLeague(e.target.value)}>
                  <option value="">Alla ligor/turneringar</option>
                  {leagues.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </div>
              {sel("Bookmaker", book, setBook, ["Alla bookmakers", ...books])}
              <div className="ap-select">
                <select aria-label="Marknad" value={market} onChange={(e) => setMarket(e.target.value)}>
                  <option value="">Alla marknader</option>
                  {markets.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              {scopes.length > 0 && (
                <div className="ap-select">
                  <select aria-label="Avser" value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">Spelare / lag / match</option>
                    {scopes.map((sc) => <option key={sc.value} value={sc.value}>{sc.label}</option>)}
                  </select>
                </div>
              )}
              <div className="ap-select">
                <select aria-label="Eventtyp" value={eventKind} onChange={(e) => setEventKind(e.target.value)}>
                  <option value="">Match + turneringsspel</option>
                  {EVENT_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
                </select>
              </div>
              <div className="ap-select">
                <select aria-label="Turneringsfas" value={stage} onChange={(e) => setStage(e.target.value)}>
                  <option value="">Alla turneringsfaser</option>
                  {TOURNAMENT_STAGES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </div>
              <div className="ap-select ap-date-filter">
                <input
                  type="date"
                  aria-label="Datum"
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </div>
              {sel("År", year, setYear, ["Alla år", ...years])}
              <div className="ap-select">
                <select aria-label="Månad" value={month} onChange={(e) => setMonth(e.target.value)} disabled={!!day}>
                  <option value="Alla månader">Alla månader</option>
                  {MONTHS_SV.map((label, i) => <option key={label} value={String(i + 1)}>{label}</option>)}
                </select>
              </div>
            </div>
          </div>
        )}

        {/* table (desktop / tablet) */}
        <div className="ap-table-wrap">
          <div className="ap-table">
            <div className="ap-thead" style={{ gridTemplateColumns: GRID }}>
              <span>Tid</span><span>Sport</span><span>Match</span><span>Spel</span><span>Bookmaker</span><span className="ap-r">Odds</span><span className="ap-r">CLV</span><span className="ap-r">Insats</span><span className="ap-r">P/L</span><span className="ap-r">Resultat</span><span className="ap-sr">Åtgärder</span>
            </div>
            {loading && <div className="ap-panel-empty">Laddar…</div>}
            {!loading && filtered.length === 0 && noRows}
            {days.map((d) => (
              <Fragment key={d.day}>
                <DayHeading day={d.day} total={totals.get(d.day)} />
                {d.bets.map((b) => (
                  <div key={b.id} className={`ap-trow ap-bet-row ${betTone(b.outcome)}`} style={{ gridTemplateColumns: GRID }}>
                    <span className="ap-num ap-t-dim">{startTime(b) ?? "—"}</span>
                    <span style={{ minWidth: 0 }}><SportMark sport={b.sport} /></span>
                    <span className="ap-ell">{b.event}</span>
                    <span className="ap-selcell">
                      <span className="ap-ell">{b.selection || "—"}</span>
                      <BetTags bet={b} compact hideSport />
                    </span>
                    <span className="ap-ell ap-t-dim">{b.bookmaker || "—"}</span>
                    <span className="ap-r ap-num">{b.odds.toFixed(2)}</span>
                    <span className="ap-r">
                      <ClvCell
                        betId={b.id}
                        odds={b.odds}
                        closingOdds={b.closingOdds}
                        closingSource={b.closingSource}
                        clvPctValue={b.clvPct}
                        boosted={b.boosted}
                        onSaved={(next) => onClvSaved(b.id, next)}
                      />
                    </span>
                    <span className="ap-r ap-num">{b.stakeUnits.toFixed(2)}U</span>
                    <span className={"ap-r ap-num " + (b.outcome === "pending" ? "" : (b.profitUnits ?? 0) >= 0 ? "pos" : "neg")}>{b.outcome === "pending" ? "—" : krShort((b.profitUnits ?? 0) * unit, true)}</span>
                    <span className="ap-r"><ResultBadge outcome={b.outcome} profitUnits={b.profitUnits} /></span>
                    <span className="ap-rowacts">{rowActions(b)}</span>
                  </div>
                ))}
              </Fragment>
            ))}
          </div>
        </div>

        {/* two-line rows (mobile) */}
        <div className="ap-lines">
          {loading && <div className="ap-panel-empty">Laddar…</div>}
          {!loading && filtered.length === 0 && noRows}
          {!loading && days.map((d) => (
            <Fragment key={d.day}>
              <DayHeading day={d.day} total={totals.get(d.day)} />
              {d.bets.map((b) => (
                <BetLine
                  key={b.id}
                  bet={b}
                  tone={betTone(b.outcome)}
                  expanded={expandedId === b.id}
                  onToggle={() => setExpandedId((id) => (id === b.id ? null : b.id))}
                  onSettle={(outcome) => settle(b.id, outcome)}
                >
                  <div className="ap-line-facts">
                    <SportMark sport={b.sport} long />
                    <span>{b.bookmaker || "Bolag saknas"}</span>
                    <span className="ap-num">{krFmt(b.stakeUnits * unit)}</span>
                    {b.outcome !== "pending" && (
                      <span className="ap-num">{krFmt((b.profitUnits ?? 0) * unit, true)}</span>
                    )}
                    <span className="ap-line-clv">
                      CLV{" "}
                      <ClvCell
                        showInfo
                        betId={b.id}
                        odds={b.odds}
                        closingOdds={b.closingOdds}
                        closingSource={b.closingSource}
                        clvPctValue={b.clvPct}
                        boosted={b.boosted}
                        onSaved={(next) => onClvSaved(b.id, next)}
                      />
                    </span>
                  </div>
                  <BetTags bet={b} hideSport />
                  <div className="ap-line-acts">{lineActions(b)}</div>
                </BetLine>
              ))}
            </Fragment>
          ))}
        </div>

        {/* pagination */}
        {!loading && remaining > 0 && (
          <div className="ap-ledger-more">
            <button className="ap-btn ghost" onClick={() => setShown((n) => n + PAGE * 2)}>
              Visa fler ({remaining} kvar)
            </button>
          </div>
        )}
      </div>

      <ReceiptBatch
        batch={receipts}
        waiting={loading}
        logError={betsError && !bets.length ? { onRetry: reload } : null}
        covered={modalOpen}
        unit={unit} books={bookChoices} />
      {(modalOpen || modalUsed) && (
        <AddBetModal
          open={modalOpen}
          bet={editing}
          prefill={editing ? null : prefill}
          onClose={closeModal}
          onSaved={() => {
            if (receipts.form && !editing) receipts.formSaved();
            revalidateAll();
          }}
          unit={unit}
        />
      )}
      {(settling || settleUsed) && (
        <SettlementDialog
          bet={settling}
          onClose={() => setSettling(null)}
          onChanged={revalidateAll}
        />
      )}
    </div>
  );
}

function betTone(outcome: string) {
  if (outcome === "win" || outcome === "half_win") return "is-win";
  if (outcome === "loss" || outcome === "half_loss") return "is-loss";
  if (outcome === "pending") return "is-open";
  return "is-neutral";
}
