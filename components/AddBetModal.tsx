"use client";

import { useDialog } from "@/lib/useDialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/fetcher";
import { toast } from "@/lib/toast";
import {
  RECEIPT_SPORTS,
  SPORTS,
  MARKETS,
  SIDES,
  BOOKMAKERS,
  MARKET_CATEGORIES_BY_SPORT,
  GENERIC_MARKET_CATEGORIES,
  SCOPES,
  EVENT_KINDS,
  TOURNAMENT_STAGES,
  BET_TYPES,
  VM_2026_LEAGUE,
} from "@/lib/constants";
import {
  comboTags,
  formDay,
  gradesManually,
  resolveGrading,
  selectionPatch,
} from "@/lib/betInput";
import { createPayload } from "@/lib/betslipPrefill";
import { categorizeDetail } from "@/lib/categorize";
import { inferEventKind } from "@/lib/betTaxonomy";
import { evaluateBet } from "@/lib/discipline";
import { useMetrics } from "@/lib/useData";
import { accaOdds } from "@/lib/betting";
import { krFmt } from "@/lib/format";
import { dayIso } from "@/lib/time";
import { I, IC } from "./icons";
import type { BetDTO, BetListDTO } from "@/lib/types";
import { closingKind, closingLine, closingPayload, closingTitle, clvText, clvTone, previewSource } from "@/lib/closingKind";
import { Field } from "./ui";

// One parsed accumulator leg (bet365 import shape). outcome is the raw Swedish
// token from the statement ("Vinst", "Förlust", "Pågående", "Annullerat"…).
interface LegView {
  selection?: string;
  event?: string;
  market?: string | null;
  odds?: number | null;
  outcome?: string;
}

function legOutcome(token?: string): { label: string; badge: string } {
  const t = (token || "").toLowerCase();
  if (/pågå/.test(t)) return { label: "Öppen", badge: "open" };
  if (/halv/.test(t)) return { label: "Halv", badge: "push" };
  if (/annul|återbet|cancel/.test(t)) return { label: "Void", badge: "open" };
  if (/vinst|vunn|won/.test(t)) return { label: "Vunnen", badge: "won" };
  if (/förlus|förlor|lost/.test(t)) return { label: "Förlorad", badge: "lost" };
  return { label: token || "—", badge: "open" };
}

// Förifyllning från kvitto-tolkningen (parse-screenshot) eller VM-centret. `form`
// är formulärfält; importRef/placedAt/eventAtIso/legs följer med skapande-POST:en
// utan synliga fält.
export interface BetPrefill {
  form: Partial<Form>;
  /** Samma id vid varje försök att spara. */
  saveId?: string;
  importRef?: string | null;
  placedAt?: string | null;
  /** Avspark med klockslag — datumfältet nedan rymmer bara dagen. */
  eventAtIso?: string | null;
  legs?: unknown;
  duplicate?: { betId: string; event: string; selection: string } | null;
  /** Från ett kvitto: stängs bara med knapparna. */
  fromReceipt?: boolean;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** When set, the modal edits this bet (PATCH with only the changed fields). */
  bet?: BetDTO | null;
  /** When set (and not editing), the create form is prefilled from a parsed betslip. */
  prefill?: BetPrefill | null;
  /** kr per unit, for the live payout preview. Falls back to the app default. */
  unit?: number;
}

/** One-click stake sizes, so the common cases never need the keyboard. */
const STAKE_PRESETS = [0.5, 1, 1.5, 2, 3];

// Svensk kalenderdag — mellan 00 och 02 ligger UTC fortfarande på gårdagen.
const today = () => dayIso(new Date());

const empty = {
  eventAt: today(),
  sport: "Football",
  sportKey: "",
  league: "",
  event: "",
  homeTeam: "",
  awayTeam: "",
  market: "h2h",
  marketCategory: "",
  marketScope: "",
  eventKind: "match",
  tournamentStage: "",
  selection: "",
  // Ingen förvald sida: ett otolkat spel ska rättas manuellt, inte som hemma.
  selectionSide: "",
  line: "",
  odds: "1.95",
  closingOdds: "",
  boosted: false,
  stakeUnits: "1",
  outcome: "pending",
  betType: "single",
  bookmaker: "Bet365",
  externalRef: "",
  resultProvider: "",
  resultEventRef: "",
  notes: "",
};
type Form = typeof empty;

function formFromBet(b: BetDTO): Form {
  return {
    eventAt: formDay(b.eventAt, b.placedAt),
    sport: b.sport ?? "Football",
    sportKey: b.sportKey ?? "",
    league: b.league ?? "",
    event: b.event,
    homeTeam: b.homeTeam ?? "",
    awayTeam: b.awayTeam ?? "",
    market: b.market,
    marketCategory: b.marketCategory ?? "",
    marketScope: b.marketScope ?? "",
    eventKind: b.eventKind ?? "match",
    tournamentStage: b.tournamentStage ?? "",
    selection: b.selection,
    selectionSide: b.selectionSide ?? "",
    line: b.line != null ? String(b.line) : "",
    odds: String(b.odds),
    closingOdds: b.closingOdds != null ? String(b.closingOdds) : "",
    boosted: b.boosted,
    stakeUnits: String(b.stakeUnits),
    outcome: b.outcome,
    betType: b.betType ?? "single",
    // Saknad bookmaker visas som tom — annars ser en bet utan bookmaker ut att
    // ligga på Bet365 i redigeringsvyn.
    bookmaker: b.bookmaker ?? "",
    externalRef: b.externalRef ?? "",
    resultProvider: b.resultProvider ?? "",
    resultEventRef: b.resultEventRef ?? "",
    notes: b.notes ?? "",
  };
}

const RESULT_SEG: [string, string][] = [
  ["pending", "Öppen"],
  ["win", "Vunnen"],
  ["loss", "Förlorad"],
  ["push", "Push"],
];

export function AddBetModal({ open, onClose, onSaved, bet, prefill, unit = 100 }: Props) {
  const editing = !!bet;
  const [form, setForm] = useState<Form>(empty);
  const initial = useRef<Form>(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);
  // Ett tolkat kvitto stängs varken av Escape eller av klick utanför: spelet
  // skulle försvinna tyst.
  const fromReceipt = !editing && !!prefill?.fromReceipt;
  const dismiss = fromReceipt ? () => {} : onClose;
  const dialogRef = useDialog<HTMLDivElement>(open, dismiss);
  // Har användaren själv valt avräkning, sida eller linje får tolkningen av
  // speltexten inte skriva över det.
  const manualGrading = useRef(false);

  const [showAdvanced, setShowAdvanced] = useState(false);
  // type=number ger tom text för skräp. Utan flaggan skulle det sparade priset tömmas.
  const [closingBad, setClosingBad] = useState(false);

  useEffect(() => {
    if (open) {
      const f = bet
        ? formFromBet(bet)
        : prefill
          ? { ...empty, eventAt: today(), ...prefill.form }
          : { ...empty, eventAt: today() };
      initial.current = f;
      manualGrading.current = false;
      setForm(f);
      setError(null);
      setShowAdvanced(false);
      setClosingBad(false);
      setTimeout(() => firstField.current?.focus(), 50);
    }
  }, [open, bet, prefill]);

  /**
   * Recent history, fetched once per opened modal, used to turn the three
   * free-text fields (liga / match / spel) into pick-lists. Everything is
   * derived client-side so this costs a single cached request.
   */
  const [history, setHistory] = useState<BetListDTO[]>([]);
  useEffect(() => {
    if (!open || editing) return;
    let alive = true;
    api
      .get<BetListDTO[]>("/api/bets?limit=400&fields=list")
      .then((rows) => alive && setHistory(rows))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, editing]);

  /** Distinct values ordered by how often they appear (most-used first). */
  const byFrequency = (values: (string | null | undefined)[], limit = 40) => {
    const counts = new Map<string, number>();
    for (const v of values) {
      const t = v?.trim();
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([v]) => v);
  };

  // Leagues he actually bets, narrowed to the chosen sport when possible.
  const leagueOpts = useMemo(() => {
    const forSport = history.filter((b) => !form.sport || b.sport === form.sport);
    const list = byFrequency((forSport.length ? forSport : history).map((b) => b.league));
    return list;
  }, [history, form.sport]);

  // Upcoming/recent fixtures, newest first — usually the one being logged.
  const eventOpts = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const b of history) {
      if (form.sport && b.sport !== form.sport) continue;
      const e = b.event?.trim();
      if (e && !seen.has(e)) {
        seen.add(e);
        out.push(e);
      }
      if (out.length >= 40) break;
    }
    return out;
  }, [history, form.sport]);

  // Ett nytt spel med flera ben sparas alltid som Kombination/match, så det är
  // också det som visas. Formulärets egna värden står kvar under ytan och
  // kommer fram igen om typen ändras till singel.
  const lockedTags = editing ? null : comboTags(form.betType);
  const { marketCategory, marketScope } = lockedTags ?? form;

  // The selections he reaches for most, for the current sport + market.
  const selectionChips = useMemo(() => {
    const pool = history.filter(
      (b) =>
        (!form.sport || b.sport === form.sport) &&
        (!marketCategory || b.marketCategory === marketCategory)
    );
    return byFrequency(pool.map((b) => b.selection), 6);
  }, [history, form.sport, marketCategory]);

  // Live leak/edge check against rules derived from this journal (see
  // lib/disciplineRules). The metrics payload is already cached by the nav's
  // bankroll strip, so reading it here costs no extra request.
  const { data: metrics } = useMetrics();
  const verdict = useMemo(
    () =>
      evaluateBet(
        {
          sport: form.sport,
          selection: form.selection,
          market: form.market,
          marketCategory,
          event: form.event,
          odds: parseFloat(form.odds) || null,
          stakeUnits: parseFloat(form.stakeUnits) || null,
          // Read the live form value, not the edited row — otherwise picking
          // "Kombination" in the form never triggers the accumulator warning.
          betType: form.betType,
        },
        metrics?.disciplineRules,
        // While editing an existing bet it is already in the open tally, so
        // don't count it against itself.
        bet ? undefined : metrics?.openEvents
      ),
    [
      form.sport,
      form.selection,
      form.market,
      marketCategory,
      form.event,
      form.odds,
      form.stakeUnits,
      form.betType,
      metrics?.disciplineRules,
      metrics?.openEvents,
      bet,
    ]
  );

  // Accumulator-ben: från den redigerade betet (JSON-sträng) eller, vid kvitto-
  // import, direkt från prefillens legs-array så användaren kan bekräfta dem.
  const legs = useMemo<LegView[]>(() => {
    if (bet?.legs) {
      try {
        const arr = JSON.parse(bet.legs);
        return Array.isArray(arr) ? (arr as LegView[]) : [];
      } catch {
        return [];
      }
    }
    if (!bet && Array.isArray(prefill?.legs)) return prefill!.legs as LegView[];
    return [];
  }, [bet, prefill]);
  const comboOdds = useMemo(
    () => accaOdds(legs.map((l) => Number(l.odds)).filter((o) => Number.isFinite(o) && o > 1)),
    [legs]
  );

  if (!open) return null;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  const o = parseFloat(form.odds) || 0;
  const close = parseFloat(form.closingOdds) || 0;
  const s = parseFloat(form.stakeUnits) || 0;
  const potential = s * o;
  const profit = s * (o - 1);
  const liveClvPct = !form.boosted && o > 1 && close > 1 ? (o / close - 1) * 100 : null;
  // Orört pris behåller sin källa; ett ändrat sparas som "manual".
  const closeSource = previewSource(form.closingOdds, bet ? initial.current.closingOdds : "", bet?.closingSource);
  const closeKind = closingKind(closeSource);
  const clvInfo = liveClvPct == null ? undefined : closingTitle(close, closeSource);

  /** Matchtexten ändrad = de gamla lagen gäller inte längre; servern delar
   *  den nya texten. */
  const teams =
    form.event === initial.current.event
      ? { homeTeam: form.homeTeam, awayTeam: form.awayTeam }
      : { homeTeam: "", awayTeam: "" };

  /** Sida, avräkning och linje ur speltexten, när match- eller spelfältet lämnas. */
  const applySelection = () => {
    const patch = selectionPatch(form, initial.current, { manual: manualGrading.current, editing });
    setForm((f) => ({ ...f, ...patch }));
  };

  const onSelectionBlur = () => {
    applySelection();
    // Orört spelfält taggas inte om — ett gammalt spel ska inte ändras i smyg.
    if (form.selection === initial.current.selection) return;
    // Auto-tagga detaljerad marknad + scope — bara om fälten är tomma (skriv inte över ett val).
    // Ett sparat spel med flera ben får aldrig första benets marknad.
    const det =
      (editing && comboTags(form.betType)) ||
      categorizeDetail(form.selection, form.event, [], teams.homeTeam, teams.awayTeam);
    if (!form.marketCategory && det.marketCategory && det.marketCategory !== "Övrigt") set("marketCategory", det.marketCategory);
    if (!form.marketScope && det.marketScope) set("marketScope", det.marketScope);
    const kind = inferEventKind(form.event, form.selection);
    if (kind === "outright" && form.eventKind !== kind) set("eventKind", kind);
  };

  const chooseMarket = (market: string) => {
    manualGrading.current = true;
    setForm((f) => ({
      ...f,
      market,
      selectionSide: (SIDES[market] ?? []).some((sd) => sd.value === f.selectionSide) ? f.selectionSide : "",
    }));
  };
  const chooseGrading = (k: "selectionSide" | "line", v: string) => {
    manualGrading.current = true;
    set(k, v);
  };

  // Nya spel tolkas som servern gör det; gamla visas som de är sparade.
  const grading = editing
    ? { ...form, ...teams }
    : { ...form, ...teams, ...resolveGrading({ ...form, ...teams }) };
  const manualSettle =
    form.outcome === "pending" && form.selection.trim() !== "" && gradesManually(grading);

  const toggleAdvanced = () => {
    // Rutan försvinner med sitt skräp. Sparat värde tillbaka, annars töms priset.
    if (showAdvanced && closingBad) {
      set("closingOdds", initial.current.closingOdds);
      setClosingBad(false);
    }
    setShowAdvanced((v) => !v);
  };

  const submit = async () => {
    // Samma krav som i kvittolistan: det kvittot inte visade ska väljas.
    const lacking = fromReceipt && (!form.bookmaker ? "Välj bookmaker" : !form.sport ? "Välj sport" : !form.eventAt ? "Välj datum" : null);
    if (lacking) {
      setError(lacking);
      return;
    }
    let replayed = false;
    setSaving(true);
    setError(null);
    try {
      if (editing && bet) {
        // PATCH only what changed — keeps imported payouts (profitUnits)
        // intact unless outcome/odds/stake actually moved.
        const payload: Record<string, unknown> = {};
        for (const k of Object.keys(form) as (keyof Form)[]) {
          if (k === "outcome") continue; // settlement has its own audited endpoint
          if (form[k] !== initial.current[k]) payload[k] = form[k] === "" ? null : form[k];
        }
        const sent = closingPayload(payload, closingBad);
        if (Object.keys(sent).length > 0) {
          await api.patch(`/api/bets/${bet.id}`, sent);
        }
      } else {
        const res = await api.post<{ replayed?: boolean }>(
          "/api/bets",
          closingPayload(createPayload({ ...form, ...teams }, prefill), closingBad),
        );
        replayed = !!res.replayed;
      }
      toast({
        // Förra försöket gick fram trots allt; ändringar sedan dess är inte med.
        title: editing ? "Spel uppdaterat" : replayed ? "Spelet var redan sparat — kontrollera det" : "Spel loggat",
        detail: [form.selection, form.event].filter(Boolean).join(" — ") || undefined,
        tone: editing ? "info" : "pos",
      });
      onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const sides = SIDES[form.market] || [];
  // Imported bets carry values outside the standard option lists (Swedish
  // market categories, other bookmakers/sports) — keep them selectable.
  const known = fromReceipt ? RECEIPT_SPORTS : SPORTS;
  const sportOpts = !form.sport || known.includes(form.sport) ? known : [form.sport, ...known];
  const marketOpts = MARKETS.some((m) => m.value === form.market)
    ? MARKETS
    : [{ value: form.market, label: form.market }, ...MARKETS];
  // Tom bookmaker = kvittots varumärke gick inte att läsa. Då ska fältet stå
  // tomt och synas, inte tyst ärva "Bet365" och landa fel i logg och CLV.
  const bookOpts = !form.bookmaker || BOOKMAKERS.includes(form.bookmaker)
    ? BOOKMAKERS
    : [form.bookmaker, ...BOOKMAKERS];
  const bookEmpty = !form.bookmaker;
  const bookWarn = bookEmpty && !editing; // gamla importer utan bookmaker ska inte skrika
  // Detalj-marknad: curated lista per sport (fallback generisk); behåll ett
  // importerat/avvikande värde valbart.
  const catBase = MARKET_CATEGORIES_BY_SPORT[form.sport] ?? GENERIC_MARKET_CATEGORIES;
  const catOpts = marketCategory && !catBase.includes(marketCategory)
    ? [marketCategory, ...catBase]
    : catBase;

  // The trigger lives inside the sticky status bar. Portal out to the theme root
  // (.ap) so the overlay is never positioned or stacked relative to that bar:
  // .ap is a direct child of <body>, so the overlay is measured against the
  // viewport, and it still carries the --card/--txt/--acc custom properties the
  // modal needs.
  const portalTarget = typeof document === "undefined" ? null : document.querySelector(".ap") ?? document.body;
  if (!portalTarget) return null;

  return createPortal(
    <div className="ap-overlay" onClick={dismiss}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="addbet-title"
        className="ap-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ap-modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <span className="ap-chip-icon is-emerald" aria-hidden="true">
              <I p={editing ? IC.edit : IC.plus} size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
            <h2 id="addbet-title" className="ap-card-title" style={{ fontSize: "var(--fs-xl)" }}>{editing ? "Redigera bet" : "Logga ny bet"}</h2>
            <div style={{ fontSize: "var(--fs-md)", color: "var(--dim)", marginTop: 3 }}>
              {editing
                ? "Bara ändrade fält sparas"
                : prefill
                  ? "Tolkad från kvitto — kontrollera fälten"
                  : "Fyll i detaljerna nedan"}
            </div>
            </div>
          </div>
          {!fromReceipt && (
            <button className="ap-close" onClick={onClose} aria-label="Stäng"><I p={IC.x} size={15} /></button>
          )}
        </div>

        <div className="ap-modal-body">
          <div className="ap-x3">
            <Field label="Datum">
              <input ref={firstField} className="ap-input" type="date" value={form.eventAt} onChange={(e) => set("eventAt", e.target.value)} />
            </Field>
            <Field label="Sport">
              <select
                className="ap-input"
                value={form.sport}
                onChange={(e) => set("sport", e.target.value)}
                style={fromReceipt && !form.sport ? { borderColor: "var(--red)" } : undefined}
              >
                {!form.sport && <option value="">— välj —</option>}
                {sportOpts.map((x) => <option key={x}>{x}</option>)}
              </select>
            </Field>
            <Field label="Bookmaker">
              <select
                className="ap-input"
                value={form.bookmaker}
                onChange={(e) => set("bookmaker", e.target.value)}
                style={bookWarn ? { borderColor: "var(--red)" } : undefined}
              >
                {bookEmpty && <option value="">— välj —</option>}
                {bookOpts.map((x) => <option key={x}>{x}</option>)}
              </select>
              {bookWarn && (
                <div style={{ fontSize: "var(--fs-sm)", color: "var(--red)", marginTop: 4 }}>
                  {prefill ? "Kunde inte läsas från kvittot — välj bookmaker" : "Välj bookmaker"}
                </div>
              )}
            </Field>
          </div>

          <div className="ap-x2">
            <Field label="Match">
              <input
                className="ap-input"
                list="ap-event-opts"
                placeholder="t.ex. Arsenal – Chelsea"
                value={form.event}
                onChange={(e) => set("event", e.target.value)}
                onBlur={applySelection}
              />
              <datalist id="ap-event-opts">
                {eventOpts.map((e) => <option key={e} value={e} />)}
              </datalist>
            </Field>
            <div className="ap-field">
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Liga</span>
                <button
                  type="button"
                  onClick={() => set("league", form.league.trim() === VM_2026_LEAGUE ? "" : VM_2026_LEAGUE)}
                  style={{ background: "none", border: "none", cursor: "pointer", fontSize: "var(--fs-xs)", fontWeight: 600, padding: 0, color: form.league.trim() === VM_2026_LEAGUE ? "var(--pos)" : "var(--dim2)" }}
                >VM 2026</button>
              </label>
              <input
                className="ap-input"
                aria-label="Liga"
                list="ap-league-opts"
                placeholder="t.ex. Premier League"
                value={form.league}
                onChange={(e) => set("league", e.target.value)}
              />
              <datalist id="ap-league-opts">
                {leagueOpts.map((l) => <option key={l} value={l} />)}
              </datalist>
            </div>
          </div>

          <Field label="Spel / marknad">
            <input
              className="ap-input"
              list="ap-selection-opts"
              placeholder="t.ex. Över 2.5 mål"
              value={form.selection}
              onChange={(e) => set("selection", e.target.value)}
              onBlur={onSelectionBlur}
            />
            <datalist id="ap-selection-opts">
              {selectionChips.map((sc) => <option key={sc} value={sc} />)}
            </datalist>
            {manualSettle && (
              <div style={{ fontSize: "var(--fs-sm)", color: "var(--dim)", marginTop: 4 }}>Rättas manuellt</div>
            )}
          </Field>

          <Field label="Typ av spel">
            <div className="ap-seg2">
              {BET_TYPES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  className={form.betType === t.value ? "is-active" : ""}
                  onClick={() => set("betType", t.value)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </Field>

          <div className="ap-x2">
            <Field label="Marknad (detalj)">
              <select className="ap-input" value={marketCategory} disabled={!!lockedTags} onChange={(e) => set("marketCategory", e.target.value)}>
                <option value="">— välj —</option>
                {catOpts.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Avser">
              <select className="ap-input" value={marketScope} disabled={!!lockedTags} onChange={(e) => set("marketScope", e.target.value)}>
                <option value="">—</option>
                {SCOPES.map((sc) => <option key={sc.value} value={sc.value}>{sc.label}</option>)}
              </select>
            </Field>
          </div>

          {legs.length > 1 && (
            <Field label={<>
                Ben i kombinationen ({legs.length}){comboOdds > 1 ? ` · kombinerat odds ${comboOdds.toFixed(2)}` : ""}
              </>}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {legs.map((l, i) => {
                  const oc = legOutcome(l.outcome);
                  return (
                    <div key={i} className="ap-legline">
                      <div style={{ minWidth: 0 }}>
                        <div className="ap-ell" style={{ fontSize: "var(--fs-md)", fontWeight: 600 }}>{l.selection || "—"}</div>
                        {l.event && <div className="ap-ell" style={{ fontSize: "var(--fs-xs)", color: "var(--dim2)" }}>{l.event}</div>}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                        <span className="ap-num" style={{ fontSize: "var(--fs-md)", color: "var(--dim)" }}>
                          {Number(l.odds) > 1 ? Number(l.odds).toFixed(2) : "—"}
                        </span>
                        <span className={"ap-badge " + oc.badge}>{oc.label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Field>
          )}

          <div className="ap-moneygroup">
          <div className="ap-x2">
            <div className="ap-field">
              <label htmlFor="addbet-odds">Odds (decimal)</label>
              <input id="addbet-odds" className="ap-input ap-num" type="number" step="0.01" min="1.01" value={form.odds} onChange={(e) => set("odds", e.target.value)} />
              <label className="ap-check">
                <input type="checkbox" checked={form.boosted} onChange={(e) => set("boosted", e.target.checked)} />
                Oddsboost
              </label>
            </div>
            <div className="ap-field">
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Insats (U)</span>
                {s > 0 && <span className="ap-num" style={{ color: "var(--dim2)", fontWeight: 600 }}>{krFmt(s * unit)}</span>}
              </label>
              <input className="ap-input ap-num" aria-label="Insats (U)" type="number" step="0.25" min="0" value={form.stakeUnits} onChange={(e) => set("stakeUnits", e.target.value)} />
              {/* One click instead of typing — covers almost every stake used. */}
              <div className="ap-quickchips">
                {STAKE_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={"ap-chip" + (s === p ? " is-active" : "")}
                    aria-pressed={s === p}
                    onClick={() => set("stakeUnits", String(p))}
                  >
                    {p}U
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Live preview: what this bet pays and what it is worth. */}
          <div className="ap-calcstrip">
            <div>
              <span>Implicerad sannolikhet</span>
              <b className="ap-num">{o > 1 ? `${(100 / o).toFixed(1)} %` : "—"}</b>
            </div>
            <div>
              <span>Möjlig utbetalning</span>
              <b className="ap-num">{o > 1 && s > 0 ? krFmt(potential * unit) : "—"}</b>
              {o > 1 && s > 0 && <em className="ap-num">{potential.toFixed(2)}U</em>}
            </div>
            <div>
              <span>Nettovinst</span>
              <b className="ap-num pos">{o > 1 && s > 0 ? krFmt(profit * unit, true) : "—"}</b>
              {o > 1 && s > 0 && <em className="ap-num">+{profit.toFixed(2)}U</em>}
            </div>
          </div>
          </div>

          {!editing && (
            <Field label="Resultat">
              <div className="ap-seg2">
                {RESULT_SEG.map(([v, l]) => (
                  <button key={v} className={form.outcome === v ? "is-active" : ""} aria-pressed={form.outcome === v} onClick={() => set("outcome", v)}>{l}</button>
                ))}
              </div>
            </Field>
          )}

          {/* Sällan ändrade fält — dolda så formuläret ryms på en skärm. */}
          <button type="button" className="ap-more-fields" onClick={toggleAdvanced}>
            <I p={showAdvanced ? IC.minus : IC.plus} size={14} />
            {showAdvanced ? "Dölj fler fält" : "Fler fält"}
            <span>eventtyp · avräkning · closing odds · anteckningar</span>
          </button>

          {showAdvanced && (
            <div className="ap-advanced">
          <div className="ap-x2">
            <Field label="Eventtyp">
              <select className="ap-input" value={form.eventKind} onChange={(e) => set("eventKind", e.target.value)}>
                {EVENT_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
              </select>
            </Field>
            <Field label="Turneringsfas">
              <select className="ap-input" value={form.tournamentStage} onChange={(e) => set("tournamentStage", e.target.value)}>
                <option value="">— ej angiven —</option>
                {TOURNAMENT_STAGES.map((stage) => <option key={stage.value} value={stage.value}>{stage.label}</option>)}
              </select>
            </Field>
          </div>

          <div className="ap-x2">
            <Field label="Avräkning (auto-rättning)">
              <select className="ap-input" value={form.market} onChange={(e) => chooseMarket(e.target.value)}>
                {marketOpts.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            {sides.length > 0 ? (
              <Field label="Sida">
                {/* Tomt val: sidan härleds ur speltexten, annars rättas spelet
                    manuellt. */}
                <select className="ap-input" value={form.selectionSide} onChange={(e) => chooseGrading("selectionSide", e.target.value)}>
                  {!form.selectionSide && <option value="">— välj —</option>}
                  {sides.map((sd) => <option key={sd.value} value={sd.value}>{sd.label}</option>)}
                </select>
              </Field>
            ) : (
              <Field label="Linje">
                <input className="ap-input ap-num" type="number" step="0.25" value={form.line} onChange={(e) => chooseGrading("line", e.target.value)} placeholder="t.ex. 2.5" />
              </Field>
            )}
          </div>

          {sides.length > 0 && (form.market === "totals" || form.market === "spreads") && (
            <Field label="Linje">
              <input className="ap-input ap-num" type="number" step="0.25" value={form.line} onChange={(e) => chooseGrading("line", e.target.value)} placeholder="2.5 / -1.5" />
            </Field>
          )}

          <div className="ap-x2">
            <Field label="Closing odds (valfritt)">
              <input
                className="ap-input ap-num"
                type="number"
                step="0.01"
                min="1.01"
                placeholder={form.boosted ? "Boost — ingen CLV" : "t.ex. Pinnacle close"}
                disabled={form.boosted}
                value={form.closingOdds}
                onChange={(e) => set("closingOdds", e.target.value)}
                // onChange uteblir när rutan var tom och förblir tom med skräp i.
                onInput={(e) => setClosingBad(e.currentTarget.validity.badInput)}
              />
            </Field>
            <Field label="CLV">
              <div
                className="ap-input ap-num"
                title={clvInfo}
                style={{
                  display: "flex",
                  alignItems: "center",
                  color: liveClvPct == null || closeKind === "legacy" ? "var(--dim2)" : clvTone(liveClvPct, closeKind) === "pos" ? "var(--pos)" : "var(--red)",
                  fontWeight: 600,
                }}
              >
                {liveClvPct == null ? "—" : clvText(liveClvPct, closeKind)}
              </div>
              {liveClvPct != null && <span className="ap-clv-info">{closingLine(close, closeSource)}</span>}
            </Field>
          </div>

          <Field label="Anteckningar (valfritt)">
            <textarea
              className="ap-input"
              rows={2}
              style={{ resize: "vertical", minHeight: 38 }}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
            />
          </Field>

            </div>
          )}

          {verdict.notes.length > 0 && (
            <div className={"ap-notice" + (verdict.level === "edge" ? " is-pos" : verdict.level === "warn" ? " is-neg" : "")}>
              <span className="ap-label">
                Disciplinvakt
                {metrics?.disciplineRules && (
                  <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>
                    {" "}· ur din data, {metrics.disciplineRules.windowLabel}
                  </span>
                )}
              </span>
              {verdict.notes.map((n, i) => (
                <div key={i} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: "var(--fs-md)", lineHeight: 1.45 }}>
                  <span className={n.tone === "info" ? "" : n.tone} style={{ fontWeight: 600, color: n.tone === "info" ? "var(--dim2)" : undefined }}>
                    {n.tone === "pos" ? "✓" : n.tone === "info" ? "•" : "⚠"}
                  </span>
                  <span style={{ color: n.tone === "pos" ? "var(--pos)" : n.tone === "info" ? "var(--dim)" : "var(--red)" }}>{n.text}</span>
                </div>
              ))}
            </div>
          )}

          {!editing && prefill?.duplicate && (
            <div className="ap-notice is-neg">
              <span style={{ color: "var(--red)", fontWeight: 600 }}>⚠ Redan loggad:</span>{" "}
              {prefill.duplicate.event} — {prefill.duplicate.selection}
              {prefill.importRef ? ` (Ref ${prefill.importRef})` : ""}. Spara ändå?
            </div>
          )}

          {form.externalRef && !editing && (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--pos)" }}>
              ✓ Länkad till event {form.externalRef.slice(0, 8)}… — kan auto-rättas vid synk.
            </div>
          )}
          {form.resultEventRef && (
            <div style={{ fontSize: "var(--fs-sm)", color: "var(--pos)" }}>
              Länkad till {form.resultProvider || "resultatkälla"}-match {form.resultEventRef}.
            </div>
          )}
          {error && <div role="alert" style={{ fontSize: "var(--fs-md)", color: "var(--red)" }}>{error}</div>}

        </div>

        {/* Outside .ap-modal-body so it never overlaps the scrolling fields. */}
        <div className="ap-modal-foot">
          <button className="ap-cancel" onClick={onClose} disabled={saving}>Avbryt</button>
          <button className="ap-btn ap-save" onClick={submit} disabled={saving}>
            <I p={editing ? IC.check : IC.plus} size={15} />
            {saving ? "Sparar…" : editing ? "Spara ändringar" : "Spara bet"}
          </button>
        </div>
      </div>
    </div>,
    portalTarget
  );
}
