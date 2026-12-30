// Validate + normalize raw bet input (from the API) into Prisma-ready data.
// Shared by POST (create) and PATCH (update).

import { isMultiBet, profitUnits, type Outcome } from "./betting";
import { categorizeDetail, inferSport, type LegLike } from "./categorize";
import {
  COMBO_TAGS,
  EVENT_KINDS,
  MARKET_SCOPES,
  TOURNAMENT_STAGES,
  inferEventKind,
  normalizeGradingMarket,
  normalizeLeague,
  normalizeMarketCategory,
  normalizeTournamentStage,
} from "./betTaxonomy";
import { isArchivePrice } from "./closingKind";
import { normalizeBookmaker, normalizeSport } from "./constants";
import { parseHomeAway } from "./eventLink";
import { autoGradeBlocker, inferSelection } from "./grading";
import { dayIso } from "./time";

/** Liganamn (gemener) som betyder fotboll när sporten saknas på betet. */
const FOOTBALL_LEAGUES = [
  "premier league", "epl", "la liga", "serie a", "bundesliga", "ligue 1",
  "champions league", "europa league", "conference league", "allsvenskan", "superettan",
  "vm 2026", "world cup", "mls", "championship", "fa cup", "efl cup", "league cup",
  "copa del rey", "dfb pokal", "eredivisie", "primeira liga", "liga portugal",
  "scottish premiership", "belgian pro league", "süper lig", "super lig", "saudi pro league",
];

const OUTCOMES: Outcome[] = [
  "pending",
  "win",
  "loss",
  "push",
  "half_win",
  "half_loss",
  "void",
];
const SIDES = ["home", "away", "draw", "over", "under"];
const SCOPES = [...MARKET_SCOPES];

export interface BetInput {
  eventAt?: string | null;
  sportKey?: string | null;
  sport?: string | null;
  league?: string | null;
  event?: string;
  homeTeam?: string | null;
  awayTeam?: string | null;
  market?: string;
  marketCategory?: string | null;
  marketScope?: string | null;
  eventKind?: string | null;
  tournamentStage?: string | null;
  resultProvider?: string | null;
  resultEventRef?: string | null;
  selection?: string;
  selectionSide?: string | null;
  line?: number | string | null;
  betType?: string;
  odds?: number | string;
  closingOdds?: number | string | null;
  stakeUnits?: number | string;
  outcome?: string;
  boosted?: boolean | null;
  externalRef?: string | null;
  bookmaker?: string | null;
  tipster?: string | null;
  notes?: string | null;
  legs?: unknown;
}

export class ValidationError extends Error {}

/* ------------------------------- Svensk tid ------------------------------- */

const NAIVE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})(:\d{2}(\.\d+)?)?$/;

const wallClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** En tid utan tidszon ("2026-12-25 00:30") är svensk tid; allt annat lämnas
 *  orört. Utan det här tolkas den i serverns zon (UTC på Vercel). */
export function swedishIso(value: string): string {
  const m = value.trim().match(NAIVE_TIME);
  if (!m) return value;
  const local = `${m[1]}T${m[2].padStart(2, "0")}:${m[3]}`;
  const sec = m[4] ?? ":00";
  const summer = new Date(`${local}${sec}+02:00`);
  if (Number.isNaN(summer.getTime())) return value;
  const isSummer = wallClock.format(summer).replace(" ", "T") === local;
  return `${local}${sec}${isSummer ? "+02:00" : "+01:00"}`;
}

/** Datumfältets värde för ett sparat spel: svensk kalenderdag. */
export function formDay(eventAt: string | null | undefined, placedAt: string): string {
  return dayIso(eventAt ?? placedAt);
}

/** Avspark med klockslag, så länge datumfältet står kvar på samma dag. */
export function kickoffFor(iso: string | null | undefined, formDate: string): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return dayIso(iso) === formDate ? iso : null;
}

/* ------------------------------- Rättning --------------------------------- */

/** Sidorna varje automatiskt rättad avräkningstyp kan ha. */
const MARKET_SIDES: Record<string, string[]> = {
  h2h: ["home", "away", "draw"],
  totals: ["over", "under"],
  spreads: ["home", "away"],
};

/** En avräkningstyp som kräver en sida men inte har en passande. */
function lacksSide(market: string, side: string | null | undefined): boolean {
  const sides = MARKET_SIDES[market];
  return !!sides && !sides.includes(side ?? "");
}

export interface GradingFields {
  market?: string | null;
  selectionSide?: string | null;
  line?: number | string | null;
  selection?: string | null;
  event?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
}

function teamsOf(f: GradingFields): { home: string | null; away: string | null } {
  if (f.homeTeam || f.awayTeam) return { home: f.homeTeam || null, away: f.awayTeam || null };
  const parsed = f.event ? parseHomeAway(f.event) : null;
  return { home: parsed?.home ?? null, away: parsed?.away ?? null };
}

/**
 * Sida, avräkningstyp och linje för ett nytt spel. Ingen sida gissas: går den
 * varken att läsa ur valet eller ur speltexten blir spelet "other" och rättas
 * manuellt.
 */
export function resolveGrading(f: GradingFields): {
  market: string;
  selectionSide: string | null;
  line: number | null;
} {
  let market = f.market || "h2h";
  let side = f.selectionSide || null;
  let line = num(f.line);
  if (f.selection) {
    const teams = teamsOf(f);
    const inferred = inferSelection(f.selection, teams.home, teams.away);
    // Kvittot ger ofta sidan men inte att det är ett handikapp eller en total.
    if (inferred.side && (!side || side === inferred.side)) {
      side = inferred.side;
      if (inferred.market && market === "h2h") market = inferred.market;
    }
    if (line === null && inferred.side === side && inferred.line != null) line = inferred.line;
  }
  if (lacksSide(market, side)) market = "other";
  return { market, selectionSide: side, line };
}

/** Ska formuläret säga "Rättas manuellt"? Samma spärr som servern rättar efter. */
export function gradesManually(
  f: GradingFields & {
    market: string;
    marketCategory?: string | null;
    marketScope?: string | null;
    betType?: string | null;
    eventKind?: string | null;
    sport?: string | null;
  }
): boolean {
  const teams = teamsOf(f);
  return (
    autoGradeBlocker({
      ...f,
      selection: f.selection ?? "",
      line: num(f.line),
      homeTeam: teams.home,
      awayTeam: teams.away,
    }) !== null
  );
}

export interface SelectionForm {
  event: string;
  selection: string;
  market: string;
  selectionSide: string;
  line: string;
  homeTeam: string;
  awayTeam: string;
}

/**
 * Vad formuläret ska ändra när speltexten eller matchtexten lämnats. `baseline`
 * är formuläret som det öppnades: står texterna kvar gäller dess värden, så ett
 * gammalt spel aldrig ändras i smyg. `manual` = användaren har själv valt
 * avräkningstyp eller sida.
 */
export function selectionPatch(
  form: SelectionForm,
  baseline: SelectionForm,
  opts: { manual: boolean; editing: boolean }
): Partial<Pick<SelectionForm, "market" | "selectionSide" | "line">> {
  const eventChanged = form.event !== baseline.event;
  const textChanged = form.selection !== baseline.selection;
  if (!eventChanged && !textChanged) {
    if (opts.manual) return {};
    return { market: baseline.market, selectionSide: baseline.selectionSide, line: baseline.line };
  }
  const teamsFor = (f: SelectionForm, changed: boolean) =>
    teamsOf(changed ? { event: f.event } : f);
  const teams = teamsFor(form, eventChanged);
  const inferred = inferSelection(form.selection, teams.home, teams.away);
  if (opts.manual) {
    // Eget val står kvar; tolkningen får bara fylla tomma fält som passar det.
    const side = !form.selectionSide && inferred.side && !lacksSide(form.market, inferred.side);
    return {
      ...(side ? { selectionSide: inferred.side } : {}),
      ...(side && !form.line && inferred.line != null ? { line: String(inferred.line) } : {}),
    };
  }
  if (opts.editing && !textChanged) {
    // Bara matchtexten är ändrad: sidan kan byta plats, men marknad och linje är sparade val.
    return inferred.side && !lacksSide(form.market, inferred.side) ? { selectionSide: inferred.side } : {};
  }
  if (inferred.side) {
    return {
      // "other" är redan manuell rättning — en tolkning får aldrig häva den.
      ...(inferred.market && form.market !== "other" ? { market: inferred.market } : {}),
      selectionSide: inferred.side,
      ...(inferred.line != null ? { line: String(inferred.line) } : {}),
    };
  }
  if (!textChanged) return {};
  if (opts.editing) {
    // Kom sidan inte ur den gamla texten är det här troligen en rättad
    // felstavning — behåll det sparade.
    const before = teamsOf(baseline);
    if (!inferSelection(baseline.selection, before.home, before.away).side) return {};
  }
  return { market: form.market === "other" ? "other" : "h2h", selectionSide: "", line: "" };
}

const minuteOf = (v: unknown) => (v ? Math.floor(new Date(v as string | Date).getTime() / 60_000) : null);
const lower = (v: unknown) => str(v)?.toLowerCase() ?? null;

/** Benen är sparade som JSON-text. */
function legsText(v: unknown): string | null {
  const text = str(v);
  try {
    const legs: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(legs) && !legs.length ? null : JSON.stringify(legs);
  } catch {
    return text;
  }
}

/** Fälten som pekar ut linjen, och hur sparat och skickat värde jämförs. */
const LINE_FIELDS = {
  event: str,
  homeTeam: str,
  awayTeam: str,
  eventAt: minuteOf,
  sport: (v) => normalizeSport(str(v)),
  league: (v) => normalizeLeague(str(v)),
  eventKind: lower,
  market: (v) => normalizeGradingMarket(str(v)),
  marketCategory: (v) => (str(v) ? normalizeMarketCategory(str(v)) : null),
  marketScope: lower,
  selection: str,
  selectionSide: lower,
  line: num,
  betType: str,
  legs: legsText,
} satisfies Record<string, (v: unknown) => string | number | null>;
type LineFields = Partial<Record<keyof typeof LINE_FIELDS, unknown>>;

/** Pekar det som ska skrivas ut en annan linje än den sparade? */
function lineChanged(data: LineFields, existing: LineFields): boolean {
  return (Object.keys(LINE_FIELDS) as (keyof typeof LINE_FIELDS)[]).some(
    (field) => data[field] !== undefined && LINE_FIELDS[field](data[field]) !== LINE_FIELDS[field](existing[field]),
  );
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v).replace(",", "."));
  return Number.isNaN(n) ? null : n;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** Marknad och omfattning som ett NYTT spel med flera ben alltid sparas med;
 *  null för singlar. Formuläret visar samma sak innan spelet sparas. */
export function comboTags(betType: string | null | undefined): typeof COMBO_TAGS | null {
  return isMultiBet(betType) ? COMBO_TAGS : null;
}

/**
 * Build a Prisma data object for create/update. When `partial` is true, only
 * provided fields are included (PATCH semantics). Recomputes profitUnits when
 * outcome/odds/stake are known.
 */
export function buildBetData(
  input: BetInput,
  opts: {
    partial?: boolean;
    existing?: {
      odds: number;
      stakeUnits: number;
      outcome: string;
      event?: string;
      market?: string;
      selectionSide?: string | null;
      boosted?: boolean;
      closingOdds?: number | null;
      closingSource?: string | null;
    } & LineFields;
  } = {}
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const { partial, existing } = opts;

  if (!partial || input.event !== undefined) {
    const event = str(input.event);
    if (!event) throw new ValidationError("event is required");
    data.event = event;
  }

  if (!partial || input.odds !== undefined) {
    const odds = num(input.odds);
    if (odds === null || odds < 1.01)
      throw new ValidationError("odds must be a decimal >= 1.01");
    data.odds = odds;
  }

  if (!partial || input.stakeUnits !== undefined) {
    const stake = num(input.stakeUnits);
    if (stake === null || stake <= 0)
      throw new ValidationError("stakeUnits must be > 0");
    data.stakeUnits = stake;
  }

  if (!partial || input.market !== undefined) {
    const rawMarket = str(input.market);
    const market = rawMarket
      ? normalizeGradingMarket(rawMarket, input.marketCategory, input.selectionSide)
      : "h2h";
    data.market = market;
  }

  if (!partial || input.selection !== undefined) {
    data.selection = str(input.selection) || "";
  }

  if (input.selectionSide !== undefined) {
    const side = str(input.selectionSide)?.toLowerCase() ?? null;
    if (side && !SIDES.includes(side))
      throw new ValidationError(`selectionSide must be one of ${SIDES.join(", ")}`);
    data.selectionSide = side;
  }

  // Detaljerad marknad: marketCategory är fritext (curated i UI), marketScope
  // är en av player|team|match. Okända kategorier samlas under Övrigt så
  // filtrering och analys förblir konsekvent.
  if (input.marketCategory !== undefined) {
    const category = str(input.marketCategory);
    data.marketCategory = category ? normalizeMarketCategory(category) : null;
  }
  if (input.marketScope !== undefined) {
    const scope = str(input.marketScope)?.toLowerCase() ?? null;
    if (scope && !SCOPES.includes(scope as (typeof SCOPES)[number]))
      throw new ValidationError(`marketScope must be one of ${SCOPES.join(", ")}`);
    data.marketScope = scope;
  }

  if (!partial || input.outcome !== undefined) {
    const outcome = (str(input.outcome) || "pending").toLowerCase();
    if (!OUTCOMES.includes(outcome as Outcome))
      throw new ValidationError(`outcome must be one of ${OUTCOMES.join(", ")}`);
    data.outcome = outcome;
  }

  if (input.eventAt !== undefined) {
    const s = str(input.eventAt);
    if (s) {
      const d = new Date(swedishIso(s));
      if (Number.isNaN(d.getTime())) throw new ValidationError("eventAt is not a valid date");
      data.eventAt = d;
    } else {
      data.eventAt = null;
    }
  }

  if (input.line !== undefined) data.line = num(input.line);
  if (input.closingOdds !== undefined) data.closingOdds = num(input.closingOdds);
  if (input.boosted !== undefined && input.boosted !== null) {
    if (typeof input.boosted !== "boolean") throw new ValidationError("boosted must be true or false");
    data.boosted = input.boosted;
  }
  // En boost är inget marknadspris: ingen stängningskurs tas emot. En redan
  // sparad rörs inte — den döljs i stället där CLV räknas.
  if ((data.boosted ?? existing?.boosted) && data.closingOdds != null) {
    if (partial) delete data.closingOdds;
    else data.closingOdds = null;
  }
  // Källan följer priset: ändrat eller tömt för hand är "manual" (price-bets
  // fyller då inte i ett borttaget pris igen). Oförändrat pris behåller sin källa.
  if (data.closingOdds !== undefined && data.closingOdds !== (existing?.closingOdds ?? null)) {
    data.closingSource = "manual";
  }
  if (input.sportKey !== undefined) data.sportKey = str(input.sportKey);
  if (input.sport !== undefined) data.sport = normalizeSport(str(input.sport));
  if (input.league !== undefined) data.league = normalizeLeague(str(input.league));
  if (input.homeTeam !== undefined) data.homeTeam = str(input.homeTeam);
  if (input.awayTeam !== undefined) data.awayTeam = str(input.awayTeam);
  if (input.betType !== undefined) data.betType = str(input.betType) || "single";
  if (input.externalRef !== undefined) data.externalRef = str(input.externalRef);
  if (input.resultProvider !== undefined) data.resultProvider = str(input.resultProvider)?.toLowerCase() ?? null;
  if (input.resultEventRef !== undefined) data.resultEventRef = str(input.resultEventRef);
  if (input.bookmaker !== undefined) data.bookmaker = normalizeBookmaker(str(input.bookmaker));
  if (input.tipster !== undefined) data.tipster = str(input.tipster);
  if (input.notes !== undefined) data.notes = str(input.notes);
  if (input.legs !== undefined)
    data.legs = input.legs ? JSON.stringify(input.legs) : null;

  if (input.eventKind !== undefined) {
    const eventKind = str(input.eventKind)?.toLowerCase() ?? null;
    if (eventKind && !EVENT_KINDS.includes(eventKind as (typeof EVENT_KINDS)[number]))
      throw new ValidationError(`eventKind must be one of ${EVENT_KINDS.join(", ")}`);
    data.eventKind = eventKind;
  }
  if (input.tournamentStage !== undefined) {
    const rawStage = str(input.tournamentStage);
    const stage = normalizeTournamentStage(rawStage);
    if (rawStage && !stage)
      throw new ValidationError(`tournamentStage must be one of ${TOURNAMENT_STAGES.join(", ")}`);
    data.tournamentStage = stage;
  }

  // On create, auto-derive the detailed market/scope from the selection text
  // (and any imported legs) when the caller didn't supply them — so quick entry
  // and API imports still get tagged. The user can always override later.
  if (!partial) {
    // Före gissningen: den läser speltexten och hittar första benets marknad.
    Object.assign(data, comboTags(data.betType as string | undefined));
    const needCat = data.marketCategory === undefined || data.marketCategory === null;
    const needScope = data.marketScope === undefined || data.marketScope === null;
    const selection = (data.selection as string | undefined) ?? "";
    if ((needCat || needScope) && (selection || data.event)) {
      const legsArr = Array.isArray(input.legs) ? (input.legs as LegLike[]) : [];
      const det = categorizeDetail(
        selection,
        (data.event as string | undefined) ?? null,
        legsArr,
        (data.homeTeam as string | undefined) ?? null,
        (data.awayTeam as string | undefined) ?? null
      );
      if (needCat && det.marketCategory && det.marketCategory !== "Övrigt")
        data.marketCategory = det.marketCategory;
      if (needScope && det.marketScope) data.marketScope = det.marketScope;
    }

    if (!data.homeTeam && !data.awayTeam && data.event) {
      const teams = parseHomeAway(data.event as string);
      if (teams) {
        data.homeTeam = teams.home;
        data.awayTeam = teams.away;
      }
    }

    // Infer sport from a known football league (CLV, grading and props need it).
    if (!data.sport || data.sport === "Other") {
      const league = ((data.league as string | undefined) ?? input.league ?? "").toLowerCase().trim();
      if (league && FOOTBALL_LEAGUES.some((k) => league === k || league.includes(k))) {
        data.sport = "Football";
      } else if (data.event) {
        const inferred = inferSport(
          data.event as string,
          Array.isArray(input.legs) ? (input.legs as LegLike[]) : []
        );
        if (inferred.sport !== "Other") data.sport = inferred.sport;
        if (!data.league && inferred.league) data.league = inferred.league;
      }
    }

    // Sida ur speltexten när den saknas (1X2/O-U för rättning och CLV). Går
    // den inte att läsa blir spelet manuellt, aldrig hemmaseger.
    const grading = resolveGrading({
      market: data.market as string,
      selectionSide: data.selectionSide as string | null | undefined,
      line: data.line as number | null | undefined,
      selection: data.selection as string,
      homeTeam: data.homeTeam as string | null | undefined,
      awayTeam: data.awayTeam as string | null | undefined,
    });
    data.market = grading.market;
    data.selectionSide = grading.selectionSide;
    if (grading.line !== null) data.line = grading.line;

    if (data.eventKind === undefined) {
      data.eventKind = inferEventKind(
        data.event as string | undefined,
        data.selection as string | undefined,
        input.eventKind
      );
    }
  }

  if (partial) {
    // Lagen följer matchtexten om de inte angetts uttryckligen.
    if (
      existing?.event !== undefined &&
      data.event !== undefined &&
      data.event !== existing.event &&
      input.homeTeam === undefined &&
      input.awayTeam === undefined
    ) {
      const teams = parseHomeAway(data.event as string);
      data.homeTeam = teams?.home ?? null;
      data.awayTeam = teams?.away ?? null;
    }
    // Ett pris ur odds-arkivet gäller linjen det räknades för. Ändras linjen töms det,
    // så att dagsjobbet räknar om. Ett nytt eller tömt pris för hand ("manual") gäller.
    if (
      existing &&
      isArchivePrice(existing.closingSource) &&
      data.closingSource === undefined &&
      lineChanged(data, existing)
    ) {
      Object.assign(data, { closingOdds: null, closingSource: null, closingCapturedAt: null });
    }
    // Samma skydd som vid skapande, men bara när patchen rör rättningen — en
    // ändrad anteckning får inte flytta ett gammalt spel till manuell.
    if (input.market !== undefined || input.selectionSide !== undefined) {
      const market = (data.market ?? existing?.market) as string | undefined;
      const side = (data.selectionSide !== undefined ? data.selectionSide : existing?.selectionSide) as
        | string
        | null
        | undefined;
      if (market && side !== undefined && lacksSide(market, side)) data.market = "other";
    }
  }

  // Recompute profit only when a profit input (outcome/odds/stake) actually
  // changed. A PATCH that touches e.g. notes, or sends the same odds again,
  // must NOT overwrite a real payout in profitUnits with the formula value.
  const moved = (k: "outcome" | "odds" | "stakeUnits") => data[k] !== undefined && data[k] !== existing?.[k];
  const profitInputTouched = moved("outcome") || moved("odds") || moved("stakeUnits");
  const finalOutcome = (data.outcome ?? existing?.outcome) as Outcome | undefined;
  const finalOdds = (data.odds ?? existing?.odds) as number | undefined;
  const finalStake = (data.stakeUnits ?? existing?.stakeUnits) as number | undefined;

  if (profitInputTouched && finalOutcome !== undefined && finalOdds !== undefined && finalStake !== undefined) {
    if (finalOutcome === "pending") {
      data.profitUnits = null;
      data.gradedAt = null;
    } else {
      data.profitUnits = profitUnits(finalOutcome, finalOdds, finalStake);
      if (data.gradedAt === undefined) data.gradedAt = new Date();
    }
  }

  return data;
}
