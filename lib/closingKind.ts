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
  if (kind !== "estimated") return pctFmt(pct, true);
  const whole = Math.round(pct);
  return `≈ ${whole > 0 ? "+" : whole < 0 ? "−" : ""}${Math.abs(whole)}%`;
}

/** Sort, pris och bolag i klartext, för title och skärmläsare. */
export function closingTitle(closingOdds: number, source: string | null | undefined): string {
  const kind = closingKind(source);
  const price = closingOdds.toFixed(2).replace(".", ",");
  if (kind === "legacy") {
    const from = source === "oddsportal" ? " från OddsPortal" : source === "manual" ? ", inlagd för hand" : "";
    return `Äldre, marginalen kvar: stängning ${price}${from}`;
  }
  const book = source === "bethero_fair" ? "BetHero" : closingBook(source);
  return `${CLOSING_KIND_LABELS[kind]}: rättvist pris ${price}${book ? ` från ${book}` : ""}`;
}
