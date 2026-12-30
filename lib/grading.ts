// Auto-grading: derive a bet Outcome from a final score.
// Supports the common structured markets (h2h, totals, spreads). Anything else
// returns null and is left for the user to settle manually.

import type { Outcome } from "./betting";
import { betCategory } from "./categorize";
import { normalizeMarketCategory } from "./betTaxonomy";
import { normalizeBookmaker } from "./constants";

export type Market = "h2h" | "totals" | "spreads" | "other";
export type Side = "home" | "away" | "draw" | "over" | "under";

export interface ScoreInput {
  homeScore: number;
  awayScore: number;
}

export interface GradableBet {
  market: string;
  selectionSide?: string | null;
  line?: number | null;
  /** Outside football a tie is no loss on a two-way moneyline: null (manual). */
  sport?: string | null;
  /** These three only tell a three-way handicap from an Asian one. */
  bookmaker?: string | null;
  selection?: string | null;
  legs?: string | null;
}

/**
 * Returns the graded Outcome, or null if the market/selection cannot be graded
 * automatically (caller should fall back to manual settlement).
 */
export function gradeBet(bet: GradableBet, score: ScoreInput): Outcome | null {
  const { homeScore, awayScore } = score;
  if (
    homeScore == null ||
    awayScore == null ||
    Number.isNaN(homeScore) ||
    Number.isNaN(awayScore)
  ) {
    return null;
  }

  const side = (bet.selectionSide || "").toLowerCase() as Side;
  const market = (bet.market || "").toLowerCase() as Market;

  switch (market) {
    case "h2h":
      if (homeScore === awayScore && side !== "draw" && bet.sport && clean(bet.sport) !== "football") return null;
      return gradeH2H(side, homeScore, awayScore);
    case "totals":
      return gradeTotals(side, bet.line, homeScore, awayScore);
    case "spreads": {
      const outcome = gradeSpread(side, bet.line, homeScore, awayScore);
      return outcome === "push" && isThreeWayHandicap(bet) ? "loss" : outcome;
    }
    default:
      return null; // "other" or unknown -> manual
  }
}

function gradeH2H(side: Side, home: number, away: number): Outcome | null {
  const homeWon = home > away;
  const awayWon = away > home;
  const draw = home === away;

  if (side === "home") return homeWon ? "win" : "loss";
  if (side === "away") return awayWon ? "win" : "loss";
  if (side === "draw") return draw ? "win" : "loss";
  return null;
}

function gradeTotals(
  side: Side,
  line: number | null | undefined,
  home: number,
  away: number
): Outcome | null {
  if (line == null || (side !== "over" && side !== "under")) return null;
  const total = home + away;
  return gradeLine(line, (l) => (side === "over" ? total - l : l - total));
}

/**
 * Asian/point spread. `line` is applied to the side you backed.
 *  - home: home + line vs away
 *  - away: away + line vs home
 * Half lines (e.g. -0.5) can never push. Whole lines (e.g. -1) can push.
 * Quarter lines (e.g. -0.25) split the stake over the two neighbouring lines.
 */
function gradeSpread(
  side: Side,
  line: number | null | undefined,
  home: number,
  away: number
): Outcome | null {
  if (line == null) return null;
  if (side !== "home" && side !== "away") return null;
  const diff = side === "home" ? home - away : away - home;
  return gradeLine(line, (l) => diff + l);
}

/**
 * Settle a line bet from its margin (positive = won). A quarter line is two
 * half stakes on line-0.25 and line+0.25, which yields half_win / half_loss.
 * Anything that is not a multiple of 0.25 is not a line we understand.
 */
function gradeLine(line: number, marginAt: (l: number) => number): Outcome | null {
  const quarters = line * 4;
  if (!Number.isFinite(quarters) || Math.abs(quarters - Math.round(quarters)) > 1e-9) return null;
  const parts = Math.round(quarters) % 2 === 0 ? [line] : [line - 0.25, line + 0.25];
  // +1 won, 0 push, -1 lost — averaged over the halves.
  const score = parts.reduce((sum, l) => sum + Math.sign(marginAt(l)), 0) / parts.length;
  if (score === 1) return "win";
  if (score === -1) return "loss";
  if (score === 0) return "push";
  return score > 0 ? "half_win" : "half_loss";
}

const THREE_WAY = /\b3[- ]?(way|vägs)|\bthree[- ]?way|trevägs/;

/** Football handicaps where the draw is a selection of its own, so landing
 *  exactly on the line loses instead of giving the stake back. Mr Green writes
 *  them "Lag (-2.0)" and nothing on the bet says it; elsewhere the text must. */
function isThreeWayHandicap(bet: GradableBet): boolean {
  if (clean(bet.sport) !== "football") return false;
  if (normalizeBookmaker(bet.bookmaker) === "Mr Green") return true;
  return [bet.selection ?? "", ...legTexts(bet.legs).texts].some((t) => THREE_WAY.test(clean(t)));
}

/** Lowercase, one kind of minus sign, single spaces. */
function clean(s: string | null | undefined): string {
  return (s || "").replace(/[−–—]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
}

function toNumber(s: string): number {
  return parseFloat(s.replace(/\s/g, "").replace(",", "."));
}

/** Outside football the final score includes overtime, so this only says what
 *  the score already is. (Hockey games that went past 60 minutes are still
 *  settled by hand — see fetchFinalScore.) */
const INCL_OVERTIME = /\(?\b(?:inkl(?:usive|\.)?|incl(?:uding|\.)?) ?(?:eventuell |ev\.? ?)?(?:förlängning|övertid|overtime|ot)(?!\p{L})\)?/giu;

/** Heuristic: infer a structured market + side from a free-text selection label.
 *  Used to help auto-grading when the user typed a selection but no explicit side.
 *  Returns partial info, or {} when unsure; never throws. */
export function inferSelection(
  selection: string,
  homeTeam?: string | null,
  awayTeam?: string | null
): { market?: Market; side?: Side; line?: number } {
  const s = clean(selection.replace(INCL_OVERTIME, " "));
  if (!s) return {};
  const home = clean(homeTeam);
  const away = clean(awayTeam);
  const sideOf = (name: string): "home" | "away" | null => {
    if (!name || home === away) return null;
    if (name === home) return "home";
    if (name === away) return "away";
    return null;
  };

  // Draw
  if (["draw", "x", "tie", "oavgjort", "kryss"].includes(s)) return { market: "h2h", side: "draw" };

  // Team match
  const team = sideOf(s);
  if (team) return { market: "h2h", side: team };

  // "Team -0,5" / "Team (+1.5)"
  const handicap = s.match(/^(.+?) ?(?:\( ?([+-] ?\d+(?:[.,]\d+)?) ?\)| ([+-] ?\d+(?:[.,]\d+)?))$/);
  if (handicap) {
    const side = sideOf(handicap[1].trim());
    return side ? { market: "spreads", side, line: toNumber(handicap[2] ?? handicap[3]) } : {};
  }

  // Totals. A second number or a joined leg ("2.0, 2.5", "& BTTS") is unsure.
  const total = s.match(/^(over|under|över|o|u|ö) ?(\d+(?:[.,]\d+)?)(.*)$/);
  if (total) {
    const rest = total[3];
    if (rest && (!/^ ?\p{L}/u.test(rest) || /[&+/;]| (och|and) /.test(rest))) return {};
    const side: Side = total[1] === "under" || total[1] === "u" ? "under" : "over";
    return { market: "totals", side, line: toNumber(total[2]) };
  }

  return {};
}

/* ------------------------- What may be auto-graded ------------------------- */

export interface AutoGradeBet {
  market: string;
  selection: string;
  selectionSide?: string | null;
  line?: number | null;
  marketCategory?: string | null;
  marketScope?: string | null;
  betType?: string | null;
  eventKind?: string | null;
  sport?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  /** JSON-encoded legs; imported singles keep the bookmaker's market name here. */
  legs?: string | null;
}

const CATEGORY_FOR: Record<string, string> = {
  h2h: "Matchvinnare",
  totals: "Totalt",
  spreads: "Handikapp",
};

/** Words that name another market hiding behind h2h/totals/spreads. */
const HIDDEN_MARKET =
  /halv|half|paus|period|quarter|kvart\b|kvarten|\b[1-4] ?(st|nd|rd|th)\b|\b[hq][1-4]\b|\b[1-4][hq]\b|inning|first|första|\blast\b|sista|karta|kartan|\bmaps?\b|\bset\b|hörn|corner|\bkort\b|\bcards?\b|booking|foul|utvisning|skott|\bshots?\b|offside|frispark|inkast|räddning|\bsaves?\b|player|spelar|team (total|goals|points)|lagtotal|vidare|qualif|kvalific|advance|avancer|extra time|förlängning|overtime|double chance|dubbelchans|draw no bet|\bdnb\b|both teams|båda lagen|\bbtts\b|exact|exakt|correct score|&/;

const REGULATION_ONLY = /regulation|ordinarie|60 ?min|3[- ]?(way|vägs)/;

const words = (s: string): string[] => clean(s).match(/\p{L}+|\d+/gu) ?? [];

const FILLER = ["i", "matchen", "match", "asiatisk", "asiatiskt", "asian", "line", "linje"];
const TOTAL_WORDS = new Set([
  ...FILLER,
  "över", "under", "over", "o", "u", "ö", "totalt", "total", "totals", "antal",
  "mål", "goals", "goal", "poäng", "points", "runs",
]);
const DRAW_WORDS = ["draw", "oavgjort", "kryss", "x", "tie"];
const HOME_WORDS = ["hemma", "hemmalaget", "home"];
const AWAY_WORDS = ["borta", "bortalaget", "away"];
const WINNER_WORDS = new Set([
  ...FILLER,
  ...DRAW_WORDS,
  ...HOME_WORDS,
  ...AWAY_WORDS,
  "vinner", "vinna", "att", "to", "win", "winner", "segrar", "seger", "ml",
  "moneyline", "matchvinnare", "matchresultat", "fulltid", "fulltidsresultat",
  "handikapp", "handicap", "spread", "run", "puck",
]);

function legTexts(legs: string | null | undefined): { count: number; markets: string[]; texts: string[] } {
  try {
    const parsed: unknown = legs ? JSON.parse(legs) : [];
    const list = (Array.isArray(parsed) ? parsed : []) as { market?: unknown; selection?: unknown }[];
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const markets = list.map((l) => str(l?.market)).filter(Boolean);
    return { count: list.length, markets, texts: [...markets, ...list.map((l) => str(l?.selection))] };
  } catch {
    return { count: 0, markets: [], texts: [] };
  }
}

/** The text with both team names removed, so "Brighton and Hove" or
 *  "Schalke 04" are not read as part of the market. */
function withoutTeams(text: string, bet: AutoGradeBet): string {
  let out = clean(text);
  for (const name of [clean(bet.homeTeam), clean(bet.awayTeam)]) {
    if (name) out = out.split(name).join(" ");
  }
  return out.trim();
}

/**
 * The one gate for settling a bet from a final score: only a match-level
 * Matchvinnare, Totalt (mål/poäng) or Handikapp on a single. Returns why the bet
 * must be settled by hand, or null when the score is enough. Deliberately
 * strict — an unrecognised word means manual, never a guess.
 */
export function autoGradeBlocker(input: AutoGradeBet): string | null {
  const football = clean(input.sport) === "football";
  const bet =
    football || !input.sport ? input : { ...input, selection: input.selection.replace(INCL_OVERTIME, " ").trim() };
  const unsafe = "Marknaden kan inte räknas från enbart slutresultatet.";
  const legs = legTexts(bet.legs);
  if ((bet.betType && bet.betType !== "single") || legs.count > 1)
    return "Ackumulator: kontrollera varje ben och eventuell void/payout.";
  if (bet.eventKind === "outright") return "Turneringsspel/future kräver turneringsutfall.";
  if (bet.marketScope === "player") return "Spelarprop kräver verifierad spelarstatistik.";

  const market = clean(bet.market);
  const expected = CATEGORY_FOR[market];
  if (!expected) return unsafe;
  if (market === "totals" && bet.marketScope === "team") return "Lagtotal rättas för hand.";

  // Category: the stored one. Without it, whatever the selection or the
  // imported market name reveals — a text that reveals nothing still has to pass
  // the word lists below. (A stored category wins over the selection's keywords:
  // "Över 220.5 poäng" reads as Spelarpoäng to the categoriser.)
  const stored = bet.marketCategory ? normalizeMarketCategory(bet.marketCategory) : "Övrigt";
  const categories =
    stored !== "Övrigt"
      ? [stored]
      : [
          betCategory({ selection: withoutTeams(bet.selection, bet) }),
          ...legs.markets.map((m) => normalizeMarketCategory(withoutTeams(m, bet))),
        ];
  if (categories.some((c) => c !== "Övrigt" && c !== expected)) return unsafe;

  for (const text of [bet.selection, ...legs.texts]) {
    const t = withoutTeams(text, bet);
    if (HIDDEN_MARKET.test(t) || (!football && REGULATION_ONLY.test(t))) return unsafe;
  }

  const home = new Set(words(bet.homeTeam ?? ""));
  const away = new Set(words(bet.awayTeam ?? ""));
  if (market === "totals" && legs.markets.some((m) => words(m).some((w) => home.has(w) || away.has(w))))
    return "Lagtotal rättas för hand.";

  const side = clean(bet.selectionSide);
  const unclear = "Sida eller linje går inte att bekräfta mot spelets text.";
  const sel = words(bet.selection);
  const bare = withoutTeams(bet.selection, bet);
  const numbers = (bare.match(/\d+(?:[.,]\d+)?/g) ?? []).map(toNumber);
  const signed = bare.match(/(?:^|[ (])[+-] ?\d+(?:[.,]\d+)?/g) ?? [];

  if (market === "totals") {
    if ((side !== "over" && side !== "under") || bet.line == null) return unclear;
    const over = sel.some((w) => w === "över" || w === "over" || w === "o" || w === "ö");
    const under = sel.some((w) => w === "under" || w === "u");
    if (over === under || (side === "over") !== over) return unclear;
    const lines = bet.selection.match(/\d+(?:[.,]\d+)?/g) ?? [];
    if (lines.length > 1 || (lines.length === 1 && toNumber(lines[0]) !== bet.line)) return unclear;
    if (sel.some((w) => !/^\d+$/.test(w) && !TOTAL_WORDS.has(w))) return unsafe;
    return null;
  }

  if (side !== "home" && side !== "away" && !(side === "draw" && market === "h2h")) return unclear;
  if (side === "draw" && !football && clean(bet.sport) !== "ice hockey") return unsafe;

  const known = (w: string) =>
    /^\d+$/.test(w) || WINNER_WORDS.has(w) || home.has(w) || away.has(w) ||
    (football && ["ordinarie", "tid", "min"].includes(w));
  if (sel.some((w) => !known(w))) return unsafe;

  if (market === "h2h") {
    if (bet.line != null && bet.line !== 0) return unclear;
    if (signed.length) return unclear;
  } else {
    if (bet.line == null) return unclear;
    if (numbers.length > 1 || (signed.length === 1 && toNumber(signed[0].replace("(", "")) !== bet.line))
      return unclear;
  }

  // The text has to name the backed side, and nothing else.
  const trimmed = clean(bet.selection);
  const named = new Set<string>();
  if (trimmed === "1" || sel.some((w) => HOME_WORDS.includes(w) || (home.has(w) && !away.has(w)))) named.add("home");
  if (trimmed === "2" || sel.some((w) => AWAY_WORDS.includes(w) || (away.has(w) && !home.has(w)))) named.add("away");
  if (sel.some((w) => DRAW_WORDS.includes(w))) named.add("draw");
  return named.size === 1 && named.has(side) ? null : unclear;
}
