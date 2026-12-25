// Var ett stängningspris kommer ifrån: uppmätt, uppskattat eller äldre. De tre blandas aldrig.

import { pctFmt } from "./format";

export type ClosingKind = "measured" | "estimated" | "legacy";

export interface ClvGroup {
  n: number;
  pct: number | null;
  beat: number;
}

export const CLOSING_KIND_LABELS: Record<ClosingKind, string> = {
  measured: "Uppmätt",
  estimated: "Uppskattat",
  legacy: "Äldre",
};

/** Arkivets bolagsnamn. "unibet" är appens egna Unibet-linjer. */
const BOOK_NAMES: Record<string, string> = {
  svenskaspel: "Svenska Spel",
  coolbet: "Coolbet",
  "expekt.se": "Expekt",
  mrgreen: "Mr Green",
  nordicbet: "NordicBet",
  pinnacle: "Pinnacle",
  "unibet.se": "Unibet",
  unibet: "Unibet",
};

const ARCHIVE_SOURCE = /^(fair|est):(.+)$/;

/** Priser ur odds-arkivet (price-bets). */
export function isArchivePrice(source: string | null | undefined): boolean {
  return ARCHIVE_SOURCE.test(source ?? "");
}

export function closingKind(source: string | null | undefined): ClosingKind {
  if (source === "bethero_fair") return "measured";
  const prefix = ARCHIVE_SOURCE.exec(source ?? "")?.[1];
  return prefix === "fair" ? "measured" : prefix === "est" ? "estimated" : "legacy";
}

export function closingBook(source: string | null | undefined): string | null {
  const key = ARCHIVE_SOURCE.exec(source ?? "")?.[2];
  return key && Object.prototype.hasOwnProperty.call(BOOK_NAMES, key) ? BOOK_NAMES[key] : null;
}

/** "+3,1%" uppmätt och äldre, "≈ −18%" uppskattat. */
export function clvText(pct: number, kind: ClosingKind): string {
  // Det som avrundas till noll får inget tecken.
  if (kind !== "estimated") return Math.abs(pct) < 0.05 ? pctFmt(0) : pctFmt(pct, true);
  const whole = Math.round(pct);
  return `≈ ${whole > 0 ? "+" : whole < 0 ? "−" : ""}${Math.abs(whole)}%`;
}

const priceText = (odds: number) => odds.toFixed(2).replace(".", ",");

/** "För hand" räknas som äldre men kallas inte så. */
const sortName = (source: string | null | undefined) =>
  source === "manual" ? "För hand" : CLOSING_KIND_LABELS[closingKind(source)];

const bookName = (source: string | null | undefined) => (source === "bethero_fair" ? "BetHero" : closingBook(source));

/** Sort, pris och bolag i klartext, för title och skärmläsare. */
export function closingTitle(closingOdds: number, source: string | null | undefined): string {
  const price = priceText(closingOdds);
  if (source === "manual") return `${sortName(source)}: stängning ${price}`;
  if (closingKind(source) === "legacy") {
    const from = source === "oddsportal" ? " från OddsPortal" : "";
    return `Äldre, marginalen kvar: stängning ${price}${from}`;
  }
  const book = bookName(source);
  return `${sortName(source)}: rättvist pris ${price}${book ? ` från ${book}` : ""}`;
}

/** Den synliga raden där title inte går att nå: "Uppmätt · 1,90 · Coolbet". */
export function closingLine(closingOdds: number, source: string | null | undefined): string {
  return [sortName(source), priceText(closingOdds), bookName(source)].filter(Boolean).join(" · ");
}

/** Ett rättvist eller uppskattat pris som finns skrivs inte över av en hämtning. */
export function protectsPrice(closingOdds: number | null | undefined, source: string | null | undefined): boolean {
  return closingOdds != null && closingKind(source) !== "legacy";
}

/** Tömt för hand: automatiska körningar fyller inte i det igen. */
export function emptiedByHand(bet: { closingOdds: number | null; closingSource: string | null }): boolean {
  return bet.closingOdds == null && bet.closingSource === "manual";
}

/** Källan i redigeringsrutans förhandsvisning: samma tal behåller sin källa. */
export function previewSource(typed: string, saved: string, savedSource: string | null | undefined): string | null | undefined {
  return Number(typed) === Number(saved) && saved !== "" ? savedSource : "manual";
}

/**
 * Det CLV-cellens fält ska spara. null = avbryt: värdet går inte att läsa.
 * badInput: type=number ger tom text för skräp, som annars skulle tömma priset.
 */
export function closingDraft(text: string, badInput: boolean): { value: number | null } | null {
  if (badInput) return null;
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return { value: null };
  const n = parseFloat(trimmed);
  return Number.isFinite(n) && n > 1 ? { value: n } : null;
}

/** Skräp i redigeringsrutan: då skickas inget stängningspris alls, så det sparade ligger kvar. */
export function closingPayload(payload: Record<string, unknown>, text: string, badInput: boolean): Record<string, unknown> {
  if (!badInput || closingDraft(text, badInput)) return payload;
  const { closingOdds: _unreadable, ...rest } = payload;
  return rest;
}

/** Färgen följer talet som visas: det som avrundas till noll är inte rött. */
export function clvTone(pct: number, kind: ClosingKind): "pos" | "neg" | "is-legacy" {
  if (kind === "legacy") return "is-legacy";
  const shown = kind === "estimated" ? Math.round(pct) : Math.abs(pct) < 0.05 ? 0 : pct;
  return shown >= 0 ? "pos" : "neg";
}
