// Kvitto-tolkning → förifyllt formulär i AddBetModal.
//
// Ren funktion utan React så mappningen kan enhetstestas: det som står på
// kvittot ska följa med hela vägen in i loggen — bookmaker, typ av spel
// (singel/kombination/bet builder), avspark med klockslag och eventtyp. Fält
// kvittot inte visar lämnas TOMMA i stället för att ärva formulärets defaults
// (annars loggas t.ex. varje oläst kvitto som "Bet365").

import { normalizeBookmaker, normalizeSport } from "./constants";
import { inferEventKind } from "./betTaxonomy";
import { dayIso } from "./time";
import { comboTags, kickoffFor, swedishIso } from "./betInput";
import type { ParsedBetWithDupe } from "./betslipExtract";

/** Formulärfälten ett kvitto kan fylla i — en delmängd av AddBetModals Form. */
export interface BetslipFormFields {
  eventAt: string;
  event: string;
  selection: string;
  market: string;
  odds: string;
  stakeUnits: string;
  betType: string;
  bookmaker: string;
  eventKind: string;
  selectionSide: string;
  boosted: boolean;
  /** Tom = stod inte på kvittot; ska väljas, inte ärva formulärets Football. */
  sport: string;
  league?: string;
  homeTeam?: string;
  awayTeam?: string;
  marketCategory?: string;
  marketScope?: string;
  line?: string;
}

export interface BetslipPrefill {
  form: BetslipFormFields;
  /** Samma id vid varje försök att spara, se lib/createOnce.ts. */
  saveId?: string;
  importRef?: string | null;
  placedAt?: string | null;
  /** Matchstart med klockslag när kvittot visar den — datumfältet i formuläret
   *  rymmer bara datum, men CLV-skrapan och matchkopplingen behöver tiden. */
  eventAtIso?: string | null;
  legs?: unknown;
  duplicate?: { betId: string; event: string; selection: string } | null;
  /** Tolkat från ett kvitto: ett klick bredvid får inte slänga spelet. */
  fromReceipt?: boolean;
}

const BET_TYPES = new Set(["single", "accumulator", "betbuilder"]);

/** Tidsstämpeln som svensk kalenderdag (YYYY-MM-DD); ogiltig/tom → null. */
function swedishDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : dayIso(d);
}

/** Avspark med klockslag — bara ett datum gör matchkopplingen osäkrare. */
function kickoffIso(iso: string | null | undefined): string | null {
  if (!iso || !/\d{1,2}:\d{2}/.test(iso)) return null;
  return Number.isNaN(new Date(iso).getTime()) ? null : iso;
}

/** Lag-mot-lag i eventtexten ("Arsenal vs Chelsea", "Arsenal – Chelsea"). */
function looksLikeFixture(event: string): boolean {
  return /\bvs\.?\b|\bv\.\b|\s[–—-]\s|\s@\s/i.test(event);
}

export function betslipPrefill(
  parsed: ParsedBetWithDupe,
  opts: { unitValue: number }
): BetslipPrefill {
  const { unitValue } = opts;
  // Kvittotider utan tidszon är svenska.
  const eventAt = parsed.eventAt ? swedishIso(parsed.eventAt) : null;
  const placedAt = parsed.placedAt ? swedishIso(parsed.placedAt) : null;
  const eventAtIso = kickoffIso(eventAt);
  const day = swedishDay(eventAt) ?? swedishDay(placedAt) ?? dayIso(new Date());

  const form: BetslipFormFields = {
    eventAt: day,
    event: parsed.event,
    selection: parsed.selection,
    market: parsed.market,
    // Oläsbart odds/insats → tomt fält, aldrig ett påhittat värde.
    odds: parsed.odds != null && parsed.odds > 1 ? String(parsed.odds) : "",
    stakeUnits:
      parsed.stakeKr != null && parsed.stakeKr > 0 && unitValue > 0
        ? String(+(parsed.stakeKr / unitValue).toFixed(2))
        : "",
    // Bet Builder är en egen speltyp i appen — den får aldrig falla tillbaka
    // till "single", då tappas kombons ben och kombo-varningen.
    betType: parsed.betType && BET_TYPES.has(parsed.betType) ? parsed.betType : "single",
    // Okänd bookmaker lämnas tom så användaren väljer den i modalen.
    bookmaker: normalizeBookmaker(parsed.bookmaker) ?? "",
    eventKind:
      inferEventKind(parsed.event, parsed.selection) === "outright" ||
      (!parsed.homeTeam && !parsed.awayTeam && !looksLikeFixture(parsed.event))
        ? "outright"
        : "match",
    boosted: parsed.boosted === true,
    sport: normalizeSport(parsed.sport) ?? "",
    // Syns ingen sida på kvittot: servern härleder den ur selection-texten,
    // och går inte det rättas spelet manuellt.
    selectionSide: parsed.selectionSide ?? "",
  };
  if (parsed.league) form.league = parsed.league;
  if (parsed.homeTeam) form.homeTeam = parsed.homeTeam;
  if (parsed.awayTeam) form.awayTeam = parsed.awayTeam;
  // Med flera ben styr typen båda (se comboTags); följde de med härifrån skulle
  // de sitta kvar om ett feltolkat kvitto ändras till singel.
  if (!comboTags(form.betType)) {
    if (parsed.marketCategory) form.marketCategory = parsed.marketCategory;
    if (parsed.marketScope) form.marketScope = parsed.marketScope;
  }
  if (parsed.line != null) form.line = String(parsed.line);

  return {
    form,
    importRef: parsed.importRef,
    placedAt,
    eventAtIso,
    legs: parsed.legs && parsed.legs.length ? parsed.legs : undefined,
    duplicate: parsed.duplicate,
    fromReceipt: true,
    saveId: crypto.randomUUID(),
  };
}

/**
 * Det som skickas till POST /api/bets för ett nytt spel. Formuläret och
 * kvittolistan går samma väg, så att de aldrig sparar olika saker.
 */
export function createPayload<F extends { eventAt: string; line?: string; closingOdds?: string; externalRef?: string }>(
  form: F,
  meta?: Pick<Partial<BetslipPrefill>, "saveId" | "importRef" | "placedAt" | "eventAtIso" | "legs"> | null
): Record<string, unknown> {
  return {
    ...form,
    eventAt: kickoffFor(meta?.eventAtIso, form.eventAt) ?? form.eventAt,
    line: form.line || null,
    closingOdds: form.closingOdds || null,
    externalRef: form.externalRef || null,
    ...(meta?.saveId ? { saveId: meta.saveId } : {}),
    // Kvitto-metadata från tolkningen (dedupe-referens, speltid, kombo-ben).
    ...(meta?.importRef ? { importRef: meta.importRef } : {}),
    ...(meta?.placedAt ? { placedAt: meta.placedAt } : {}),
    ...(meta?.legs ? { legs: meta.legs } : {}),
  };
}
