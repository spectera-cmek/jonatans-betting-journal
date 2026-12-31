// Display helpers. All math is in units; format to currency/percent here.

export function fmtUnits(n: number | null | undefined, withArrow = true): string {
  if (n == null) return "—";
  const v = Math.abs(n).toFixed(2);
  if (n > 0) return `${withArrow ? "▲ " : ""}+${v}U`;
  if (n < 0) return `${withArrow ? "▼ " : ""}-${v}U`;
  return `0.00U`;
}

export function fmtCurrency(
  n: number | null | undefined,
  currency = "kr",
  withArrow = true
): string {
  if (n == null) return "—";
  const v = Math.round(Math.abs(n)).toLocaleString("sv-SE");
  if (n > 0) return `${withArrow ? "▲ " : ""}+${v} ${currency}`;
  if (n < 0) return `${withArrow ? "▼ " : ""}-${v} ${currency}`;
  return `0 ${currency}`;
}

export function fmtPct(
  n: number | null | undefined,
  withArrow = true,
  digits = 1
): string {
  if (n == null) return "—";
  const v = Math.abs(n).toFixed(digits);
  if (n > 0) return `${withArrow ? "▲ " : ""}+${v}%`;
  if (n < 0) return `${withArrow ? "▼ " : ""}-${v}%`;
  return `0.0%`;
}

export function fmtOdds(n: number | null | undefined): string {
  if (n == null) return "—";
  return n.toFixed(2);
}

export function fmtStake(n: number | null | undefined): string {
  if (n == null) return "—";
  return `${n.toFixed(2)}U`;
}

export function fmtMoney(n: number | null | undefined, currency = "kr"): string {
  if (n == null) return "—";
  return `${Math.round(n).toLocaleString("sv-SE")} ${currency}`;
}

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("sv-SE");
}

export function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("sv-SE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* ---------- Aurora-style formatters (sv-SE, signed) ---------- */

/** "1 250,50" → 1250.5. A dot is a decimal point only with one or two digits
 *  after it: "1.250" could mean either, so it is refused. */
export function parseKr(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value * 100) / 100 + 0 : null;
  if (typeof value !== "string") return null;
  const s = value.replace(/\s/g, "").replace(/kr$/i, "");
  return /^\d+([.,]\d{1,2})?$/.test(s) ? Number(s.replace(",", ".")) : null;
}

// "+18 420 kr" / "−1 500 kr"
export function krFmt(n: number | null | undefined, sign = false): string {
  if (n == null) return "—";
  const s = Math.round(Math.abs(n)).toLocaleString("sv-SE");
  return (n < 0 ? "−" : sign ? "+" : "") + s + " kr";
}

// "+1,9k" / "−800" — compact
export function krShort(n: number | null | undefined, sign = false): string {
  if (n == null) return "—";
  const a = Math.abs(n);
  let s: string;
  if (a >= 1000) s = (a / 1000).toLocaleString("sv-SE", { maximumFractionDigits: 1 }) + "k";
  else s = Math.round(a).toLocaleString("sv-SE");
  return (n < 0 ? "−" : sign ? "+" : "") + s;
}

// "+92,1u"
export function uFmt(n: number | null | undefined, sign = false): string {
  if (n == null) return "—";
  return (
    (n < 0 ? "−" : sign ? "+" : "") +
    Math.abs(n).toLocaleString("sv-SE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) +
    "u"
  );
}

// "+7,8%"
export function pctFmt(n: number | null | undefined, sign = false): string {
  if (n == null) return "—";
  return (
    (n < 0 ? "−" : sign ? "+" : "") +
    Math.abs(n).toLocaleString("sv-SE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) +
    "%"
  );
}

/** A stake keeps its second decimal when it has one: "1,25u", "2,0u". */
export const stakeFmt = (n: number): string =>
  n.toLocaleString("sv-SE", { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + "u";

// Zero carries neither sign nor colour, also when it is −0.04 rounded.
const isZeroUnits = (n: number) => Math.abs(n) < 0.05;
/** "+7,8%" / "−2,0%" / "0,0%" */
export const signedPct = (n: number): string => (isZeroUnits(n) ? pctFmt(0) : pctFmt(n, true));
/** "+1,7u" / "−2,0u" / "0,0u" */
export const signedUnits = (n: number): string => (isZeroUnits(n) ? uFmt(0) : uFmt(n, true));
/** Class for a result: "pos", "neg" or nothing at zero. */
export const profitTone = (n: number): string => (isZeroUnits(n) ? "" : n > 0 ? "pos" : "neg");

// 2-letter sport tag for compact table cells.
const SPORT_TAGS: Record<string, string> = {
  Fotboll: "FB",
  Football: "FB",
  Ishockey: "IH",
  "Ice Hockey": "IH",
  Tennis: "TN",
  Basket: "BK",
  Basketball: "BK",
  "American Football": "AF",
  Baseball: "BB",
  MMA: "MMA",
  Boxing: "BX",
  Esports: "ES",
  "Horse Racing": "HR",
  Golf: "GO",
  Cricket: "CR",
  Övrigt: "ÖV",
  Other: "ÖV",
};
export function sportTag(sport: string | null | undefined): string {
  if (!sport) return "—";
  return SPORT_TAGS[sport] || sport.slice(0, 2).toUpperCase();
}

// Short date like "30 maj" from an ISO string / Date.
const MONTHS_SV = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
export function dateShort(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getDate()} ${MONTHS_SV[date.getMonth()]}`;
}

const WEEKDAYS_SV = ["sön", "mån", "tis", "ons", "tor", "fre", "lör"];
/** "tis 22 dec" for an ISO day; the year is added when it isn't `thisYear`. */
export function dayLabel(iso: string, thisYear: number = new Date().getFullYear()): string {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = WEEKDAYS_SV[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS_SV[m - 1]}${y === thisYear ? "" : ` ${y}`}`;
}
