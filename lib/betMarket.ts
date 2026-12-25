// Läser ett eget spel till samma marknadsnamn som katalogen.
// Ren modul utan node-beroenden: används även i webbläsaren.
// En fel läsning skriver fel pris på ett spel, så allt tveksamt får ett skäl.

import { outOfScope } from "./betScope";
import type { DsSport } from "./dataset/config";
import type { Period, Side } from "./marketKey";
import { betTeams, teamSimilarity, teamTokens, type Teams } from "./teamMatch";

/* -------------------------------- egna spel ------------------------------- */

export interface BetText {
  sport: string | null;
  league: string | null;
  event: string;
  homeTeam: string | null;
  awayTeam: string | null;
  market: string;
  marketCategory: string | null;
  marketScope: string | null;
  selection: string;
  selectionSide: string | null;
  line: number | null;
  eventKind: string;
}

export interface BetMarket {
  row: string;
  period: Period;
  side: Side;
  /** Handikapp är alltid hemmalagets, sett från lagordningen i spelet. */
  line: number | null;
  subject: "home" | "away" | "player" | null;
}

export type BetRead = { ok: true; m: BetMarket } | { ok: false; reason: string };

const SUBSTITUTE = "spelare eller ersättare";
const SEVERAL = "flera val";
const PART = "del av match";
const OUTSIDE = "marknaden ingår inte";
const UNREADABLE = "marknaden går inte att läsa";
const NO_STAT = "statistiken går inte att läsa";
const NO_LINE = "linjen går inte att läsa";
const NO_TEAM = "laget går inte att läsa";
const NO_MAP = "kartan går inte att läsa";
const LEFTOVER = "texten innehåller mer än marknaden";
const MISMATCH = "texten och fälten säger olika";

const no = (reason: string): BetRead => ({ ok: false, reason });

const SPORTS: Record<string, DsSport> = { Football: "football", Basketball: "nba", Esports: "cs2" };

/** Hela ord, även för å ä ö (\b räknar dem inte som bokstäver). */
const word = (pattern: string, flags = "u") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, flags);

const NOT_WANTED = [
  "går vidare|vidare till|att kvalificera|kvalificera\\p{L}*|qualify|avancera\\p{L}*|advance|lyfter|mästare\\p{L}*",
  "vinner (?:turneringen|vm|ligan|cupen|gruppen|med|utan|till)|wins? by|to nil|seger\\p{L}*|förlora\\p{L}*|leder|ledning",
  "flest|mest|most|dubbelchans|double chance|early payout|early win|tidig utbetalning|ep|2 ?up|[23]-?vägs\\p{L}*handi\\p{L}*|3-?vägs\\p{L}*|european?|europeisk\\p{L}*",
  "duell?\\p{L}*|duel\\p{L}*|head.?to.?head|vs|fler .*än",
  "utanför|outside|nick\\p{L}*|header\\p{L}*|huvudet|räddning\\p{L}*|saves?|tackl\\p{L}*|offside\\p{L}*|passning\\p{L}*|passes|inkast",
  "straff\\p{L}*|penalt\\p{L}*|frispark\\p{L}*|fouled|foulad|utsätts|tilldelas|drabbas|blir fälld|blockering\\p{L}*|blocks?|steals?|turnovers?",
  "dubbel-?dubbel|double.?double|trippel\\p{L}*|triple\\p{L}*|frikast|udda|jämnt|odd|even|exakt\\p{L}*|exact|correct score|rätt resultat",
  "till noll|clean sheet|hålla nollan|rött kort|röda kort|red cards?|kortpoäng|booking points|marginal\\p{L}*|margin",
  "första|sista|first|last|turnering\\p{L}*|säsong\\p{L}*|skytteliga\\p{L}*",
  "trevägs\\p{L}*|grupp\\p{L}*|serien|varje|(?:vm|em) 20\\d\\d",
].join("|");

const CS2_NOT_WANTED =
  "duell?\\p{L}*|duel\\p{L}*|kills?-duel\\p{L}*|vs|fler .*än|more .*than|pistol\\p{L}*|first|första|clutch\\p{L}*|ace|kniv|knife|overtime|övertid|" +
  "minst (?:en|1) karta|at least|exakt\\p{L}*|correct|udda|jämnt|mvp|rating|flest|mest|most";

const PART_OF_MATCH =
  /(?<![\p{L}\p{N}])ht(?![\p{L}\p{N}])|halvlek|halvtid|(?<!\p{L})half(?!way)|quarter|kvart(?!\p{L})|kvarten|quart|period|(?<!\p{N})[1-4]:[ae](?!\p{L})|(?<![\p{L}\p{N}])(?:[1-4]h|h[1-4]|q[1-4]|set|paus|inning)(?![\p{L}\p{N}])|minut/u;

// Texten före ett tal: de här orden är inte ett namn.
const FILLER = word(
  "totalt|totala|total|antal|mål|mal|goals?|hörnor|hörna|hornor|corners?|kort|cards?|skott|shots?|på|i|för|for|the|matchen|match|asiatisk|asiatiskt|asian|linje|line|" +
    "över|under|kills?|headshots?|huvudskott|rundor|rounds?|kartor|maps?|poäng|points|assists?|returer|rebounds|fulltid|gjorda|team|home|away|hemmalaget|bortalaget|minst|inkl",
  "gu",
);
// Ord som inte finns i ett spelarnamn: då är det något annat än namnet som står där.
const NOT_IN_NAME = word("med|från|före|efter|innan|i|på|och|att|utan|till|av|vinner|vinst|båda|lagen|laget|matchen|totalt|antal|nej|inte|ej|ingen|inget|oavgjort|kryss|draw|väg|vägs|handikapp|handicap");

const fold = (text: string) =>
  text
    .toLowerCase()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const stripWomen = (name: string) => fold(name).replace(/\((?:d|w|dam|damer|f)\)|(?<!\p{L})(?:damer|dam|women)(?!\p{L})/gu, " ").trim();

/** Laget som texten namnger, och inget annat. "Norrby Bears vinner stort" är inte ett lagnamn. */
function teamOf(text: string, teams: Teams | null): "home" | "away" | null {
  if (!teams) return null;
  const tokens = teamTokens(stripWomen(text));
  if (!tokens.length) return null;
  const same = (a: string, b: string) => teamSimilarity(a, b) === 1;
  const hits = (["home", "away"] as const).filter((side) => {
    const team = teamTokens(stripWomen(teams[side]));
    if (!team.length) return false;
    const known = tokens.filter((t) => team.some((x) => same(t, x))).length;
    // Kortare än lagets namn, eller hela lagnamnet och högst ett ord till ("Norrby United").
    return known === tokens.length || (team.every((x) => tokens.some((t) => same(t, x))) && tokens.length - known <= 1);
  });
  return hits.length === 1 ? hits[0] : null;
}

/** Ord som varken byter marknad eller sida. Allt annat som blir över gör att spelet inte läses. */
const ALLOWED =
  "resultat efter fulltid|fulltidsresultat|fulltid|full tid|slutresultat|matchresultat|matchodds|opta|bet ?boost|uniboost|" +
  "hemmalag(?:et)?|bortalag(?:et)?|home team|away team|handikapp|handicap|asiatisk\\p{L}*|asian|ah|ord\\.? speltid|ordinarie tid|90 min|matchen|match|d|w|dam|damer|women|fc|fk|if|bk|sk|sc|ac|cf|afc";
const EXTRA_TIME_WORDS = "inkl\\.? (?:förlängning|forlangning|övertid|et)";
const WINNER = "matchvinnare|match ?winner|moneyline|vinst|vinner|winner|vinnare|att vinna|vinn|1x2|tips? [12x]|2-?vägs?|bo[135]";
const LINE_WORDS = "total|totalt|totala|antal|linje|line|för|for|i|på|the|team|ja|yes|gjorda|begångna";
const YES_NO = "ja|yes|nej|no|att|göra|gör|få|får|blir|ett|en|gult|gula|i matchen|när som helst";

const WORDS = (text: string) => text.split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

/**
 * Det som blir kvar av texten när allt som lästs tagits bort: fraserna (lag, spelare,
 * linje), mönstren (statistiken) och de tillåtna orden.
 */
function unexplained(s: string, spans: string[], patterns: RegExp[], allowed: string[]): boolean {
  let rest = s;
  // Bara hela ord: lagordet "al" får inte äta mitt i "antal".
  for (const span of spans.map((x) => x.trim()).filter(Boolean)) rest = rest.replace(word(span.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), " ");
  for (const pattern of patterns) rest = rest.replace(pattern, " ");
  rest = rest.replace(word([ALLOWED, ...allowed].join("|"), "gu"), " ");
  return /[\p{L}\p{N}§&]/u.test(rest);
}

/**
 * Lagets namn så som det står i texten: hela namnet, eller de ord som hör till laget.
 * Bara de tas bort, så att ett ord till ("Bears inte") blir över.
 */
function teamSpans(text: string, team: string): string[] {
  const whole = [fold(team), stripWomen(team)].filter(Boolean).sort((a, b) => b.length - a.length);
  const known = teamTokens(stripWomen(team));
  const own = WORDS(text).filter((w) => {
    const tokens = teamTokens(w);
    return tokens.length > 0 && tokens.every((t) => known.some((k) => teamSimilarity(t, k) === 1));
  });
  return [...whole, ...own];
}

/** Lagets ord, eller en spelares: tar bort varje ord en gång. */
const each = (words: string[]) => words.map((w) => w.replace(/^\.+|\.+$/g, ""));

/** "(SÖD Hawks)" efter en spelare är spelarens lag. */
function withoutPlayerTeam(s: string, teams: Teams | null, abbreviations?: Set<string>): string {
  const known = teams ? [...teamTokens(stripWomen(teams.home)), ...teamTokens(stripWomen(teams.away))] : [];
  return s.replace(/\(([^()]*)\)/g, (all, inside: string) => {
    if (abbreviations?.has(inside.trim())) return " ";
    const tokens = teamTokens(inside);
    return tokens.some((t) => known.some((k) => teamSimilarity(t, k) === 1)) && tokens.length <= 4 ? " " : all;
  });
}

/** Namnet rör något av lagen på ett sätt som gör att det inte är en spelare. */
function namesTeam(name: string, teams: Teams | null): boolean {
  if (!teams) return false;
  if (withoutTeams(name, teams).includes("§")) return true;
  const known = [...teamTokens(stripWomen(teams.home)), ...teamTokens(stripWomen(teams.away))];
  const tokens = teamTokens(name);
  // Båda lagen, eller ett kortnamn som passar båda.
  return tokens.length > 0 && tokens.every((t) => known.some((k) => teamSimilarity(t, k) === 1));
}

/** Lagnamnen byts mot "§" så att "Östra och Västra IF" eller "1. FC" inte läses som något annat. */
function withoutTeams(s: string, teams: Teams | null): string {
  if (!teams) return s;
  return [teams.home, teams.away]
    .flatMap((t) => [fold(t), stripWomen(t)])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((out, name) => out.split(name).join("§"), s);
}

const NUM = "(\\d+(?:[.,]\\d+)?)";
const OVER_UNDER = new RegExp(
  `(?<![\\p{L}\\p{N}])(över|over|mer än|under|färre än|o(?= )|u(?= ))(?![\\p{L}]) ?:? ?\\(?${NUM}(?!\\+)\\)?`,
  "gu",
);
const AT_LEAST = /(?:(?<![\p{L}\p{N}.,])([1-9]\d*)\+|(?<![\p{L}])minst (\d+)(?![\p{N}.,]))/u;
const SIGNED = new RegExp(`(?<![\\p{L}\\p{N}.,+-])([+-])${NUM}(?![\\p{N}+])`, "u");

const toNumber = (text: string) => Number(text.replace(",", "."));

interface Marker {
  side: "over" | "under";
  line: number;
  /** Det som står före talet. */
  before: string;
  /** N+: linjen i fälten följer inte samma regel. */
  atLeast: boolean;
  /** Stycket i texten som linjen lästes ur. */
  span: string;
}

/** Över/under och linje ur texten, i andra hand ur fälten. Ett skäl om de säger emot varandra. */
function marker(s: string, b: BetText): Marker | string | null {
  const field = b.selectionSide === "over" || b.selectionSide === "under" ? b.selectionSide : null;
  const hits = [...s.matchAll(OVER_UNDER)];
  if (hits.length > 1) return SEVERAL;
  if (hits.length === 1) {
    const [all, sideWord, num] = hits[0];
    const side = /^(?:under|färre|u)/.test(sideWord) ? "under" : "over";
    const line = toNumber(num);
    if ((field && field !== side) || (b.line != null && b.line !== line)) return MISMATCH;
    return { side, line, before: s.slice(0, hits[0].index) || s.slice(hits[0].index! + all.length), atLeast: false, span: all };
  }
  const min = s.match(AT_LEAST);
  if (min) {
    const nej = word("nej|no").test(s);
    return { side: nej ? "under" : "over", line: Number(min[1] ?? min[2]) - 0.5, before: s.slice(0, min.index), atLeast: true, span: min[0] };
  }
  if (field && b.line != null) {
    const number = s.match(new RegExp(`\\(?${NUM}\\)?`));
    if (number && toNumber(number[1]) !== b.line) return MISMATCH;
    return { side: field, line: b.line, before: s.slice(0, number?.index), atLeast: false, span: number?.[0] ?? "" };
  }
  return null;
}

type Subject = { team: "home" | "away"; spans: string[] } | { player: string } | { none: true };

/** Vem linjen gäller: ett lag, en spelare eller hela matchen. */
function subjectOf(before: string, s: string, teams: Teams | null): Subject {
  const side = (team: "home" | "away", text: string): Subject => ({ team, spans: each(teamSpans(text, teams?.[team] ?? "")) });
  if (word("home team|hemmalaget").test(s)) return { team: "home", spans: [] };
  if (word("away team|bortalaget").test(s)) return { team: "away", spans: [] };
  const bare = before.replace(/\([^)]*\)?/g, " ").replace(/[:-]+/g, " ");
  const team = teamOf(bare, teams);
  if (team) return side(team, bare);
  const name = bare.replace(FILLER, " ").replace(/\s+/g, " ").replace(/^[ .,]+|[ .,]+$/g, "");
  if (name) {
    const stripped = teamOf(name, teams);
    return stripped ? side(stripped, name) : { player: name };
  }
  // "Över 7.5 - totalt antal hörnor för Norrby Bears"
  const named = s.match(/(?<![\p{L}])(?:för|for) (.+)$/u)?.[1];
  if (named) {
    const text = named.replace(FILLER, " ");
    const found = teamOf(text, teams);
    return found ? side(found, text) : { player: named };
  }
  return { none: true };
}

/** `digits` = CS2, där namn får ha siffror. */
function validPlayer(name: string, b: BetText, digits: boolean, teams: Teams | null): boolean {
  // CS2-spel på spelare står ofta som "match". Namnet i texten räcker där.
  if (b.marketScope === "team" || (b.marketScope === "match" && !digits)) return false;
  if (NOT_IN_NAME.test(name) || namesTeam(name, teams) || name.split(" ").length > 5) return false;
  return (digits ? /^[\p{L}\p{N} .,'’_-]+$/u : /^[\p{L} .,'’-]+$/u).test(name);
}

const found = (rowKey: string, side: Side, line: number | null, subject: BetMarket["subject"], period: Period = "full"): BetRead => ({
  ok: true,
  m: { row: rowKey, period, side, line, subject },
});

/** Handikapp på det valda laget, skrivet som hemmalagets linje. */
function handicap(rowKey: string, team: "home" | "away", value: number, period: Period = "full"): BetRead {
  return found(rowKey, team, team === "home" || value === 0 ? value : -value, null, period);
}

/** Linjen efter ett lagnamn, "+4.5" eller "-1". null = inget handikapp i texten. */
function signed(s: string, b: BetText): { value: number; before: string; span: string } | string | null {
  const hit = s.match(SIGNED);
  if (!hit) {
    // Noll skrivs utan tecken.
    const zero = b.line === 0 && /handi/i.test(b.marketCategory ?? "") ? s.match(/ 0(?:[.,]0)?$/) : null;
    return zero ? { value: 0, before: s.slice(0, zero.index), span: zero[0] } : null;
  }
  const value = toNumber(hit[2]) * (hit[1] === "-" ? -1 : 1);
  if (b.line != null && Math.abs(b.line) !== Math.abs(value)) return MISMATCH;
  return { value, before: s.slice(0, hit.index), span: hit[0] };
}

/** Ord runt ett lagnamn som bara säger att spelet är på vinnaren. */
const WINNER_WORDS = word(
  "resultat efter fulltid|fulltid|full tid|fulltidsresultat|slutresultat|matchresultat|matchodds|opta|bet ?boost|uniboost|ord\\.? speltid|ordinarie tid|90 min|" +
    "matchvinnare|match ?winner|moneyline|vinst|vinner|winner|att vinna|vinn|1x2|tips? [12x]|2-?vägs?|bo[135]|matchen|match|inkl\\.? (?:förlängning|forlangning|övertid)",
  "gu",
);

function winnerText(s: string): string {
  return s.replace(WINNER_WORDS, " ").replace(/[():,.—]|(?<=\s|^)-(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
}

/** Får ett ensamt lagnamn läsas som matchvinnare? */
function winnerContext(b: BetText): boolean {
  const category = fold(b.marketCategory ?? "");
  return category === "matchvinnare" || (b.market === "h2h" && (category === "" || category === "övrigt"));
}

// Två tal i följd. Decimalkomma ("2,5", "+1,5") är inte två tal.
const PAIR = /(?<![\p{N}.,])([+-]?\d+(?:\.\d+)?)( ?, ?| ?\/ ?)([+-]?\d+(?:\.\d+)?)(?![\p{N}])/gu;

/**
 * "-0.5,-1.0" är en delad insats på två linjer: linjen är snittet. Bara när talet närmast noll
 * står först och de skiljer 0,5, annars null.
 */
function joinSplitLines(s: string): string | null {
  let bad = false;
  const joined = s.replace(PAIR, (all, a: string, sep: string, b: string) => {
    if (!a.includes(".") && !b.includes(".") && !/[+-]/.test(b)) return all;
    const [x, y] = [Number(a), Number(b)];
    if (Math.abs(Math.abs(y) - Math.abs(x) - 0.5) > 1e-9 || x * y < 0) {
      bad = true;
      return all;
    }
    const mid = (x + y) / 2;
    return mid > 0 && /[+-]/.test(a + b) ? `+${mid}` : String(mid);
  });
  return bad ? null : joined;
}

/* -------------------------------- fotboll --------------------------------- */

type FootballStat = "sot" | "corners" | "cards" | "fouls" | "assists" | "btts" | "scorer" | "shots" | "goals";

// I den ordningen: det som hittas tas bort, så att "skott på mål" inte också blir skott och mål.
const FOOTBALL_STATS: [FootballStat, RegExp][] = [
  ["btts", word("båda lagen gör mål|både lagen gör mål|båda lagen att göra mål|btts|both teams to score|both score", "gu")],
  ["sot", word("skott på mål|skott pa mal|skott på kassen|shots? on (?:target|goal)|sot", "gu")],
  ["assists", word("assists?|assistans\\p{L}*", "gu")],
  ["scorer", word("(?:att )?göra? mål|målskytt|to score|(?:anytime )?goalscorer", "gu")],
  ["corners", word("hörnor|hörna|hornor|corners?", "gu")],
  ["cards", word("kort|kortet|cards?|bookings?|varnad|varnas|varning", "gu")],
  ["fouls", word("fouls?|regelbrott", "gu")],
  ["shots", word("skott|shots?", "gu")],
  ["goals", word("mål|mal|goals?", "gu")],
];

const FOOTBALL_PATTERNS = FOOTBALL_STATS.map(([, pattern]) => pattern);

const FOOTBALL_CATEGORY: Record<string, FootballStat> = {
  totalt: "goals",
  "totalt antal mål": "goals",
  mål: "goals",
  lagmål: "goals",
  btts: "btts",
  "båda lagen gör mål": "btts",
  hörnor: "corners",
  "skott på mål": "sot",
  skott: "shots",
  assists: "assists",
};

// Fouls för en match eller ett lag ligger långt över det här: en lägre linje är kort.
const MAX_CARD_LINE = 8;
// "Totalt" utan ord i texten med en högre linje är hörnor eller skott, inte mål.
const MAX_UNNAMED_GOAL_LINE = 7;
const HANDICAP_CATEGORY = /handi|^$|^övrigt$|^matchvinnare$/;

const PLAYER_ROWS: Partial<Record<FootballStat, string>> = {
  sot: "football.sot.player",
  shots: "football.shots.player",
  fouls: "football.fouls.player",
  assists: "football.assists.player",
  goals: "football.goals.player",
  scorer: "football.goals.player",
  cards: "football.cards.player",
};
const TEAM_ROWS: Partial<Record<FootballStat, [match: string, team: string]>> = {
  goals: ["football.goals", "football.goals.team"],
  corners: ["football.corners", "football.corners.team"],
  cards: ["football.cards", "football.cards.team"],
};

function football(s: string, b: BetText, teams: Teams | null): BetRead {
  const category = fold(b.marketCategory ?? "");
  const extraTime = /förläng|forlang|övertid|extra ?time|straffar|(?:inkl\.?|med) et(?!\p{L})/u.test(s);
  s = s
    .replace(/målgivande passning(?:ar)?/g, "assist")
    .replace(/asiatisk\p{L}* (?:handikapp|handicap)|asian handicap/gu, "handikapp")
    .trim();

  if (/insats(?:en)? tillbaka|draw no bet|(?<!\p{L})dnb(?!\p{L})|pengarna tillbaka vid oavgjort|oavgjort ger pengarna tillbaka/u.test(s)) {
    const phrases =
      /insats(?:en)? tillbaka(?: vid oavgjort)?|draw no bet|(?<!\p{L})dnb(?!\p{L})|pengarna tillbaka(?: vid oavgjort)?|oavgjort ger pengarna tillbaka|oavgjort inget spel|vid oavgjort/gu;
    const name = winnerText(s.replace(phrases, " ").replace(/\([^\p{L}\p{N}]*\)/gu, " "));
    const team = teamOf(name.replace(/—/g, " "), teams);
    if (!team) return no(NO_TEAM);
    if (extraTime) return no(OUTSIDE);
    if (unexplained(s, each(teamSpans(name, teams![team])), [phrases], [WINNER])) return no(LEFTOVER);
    return found("football.dnb", team, null, null);
  }
  // Tvåvägs i fotboll räknar inte oavgjort, så det är inte 1X2.
  if (word(NOT_WANTED).test(withoutTeams(s, teams)) || /(?<!\p{N})2-?väg/u.test(s)) return no(OUTSIDE);

  let rest = s;
  const stats: FootballStat[] = [];
  for (const [stat, pattern] of FOOTBALL_STATS) {
    const next = rest.replace(pattern, " ");
    if (next !== rest) stats.push(stat);
    rest = next;
  }
  if (stats.length > 1) return no(SEVERAL);
  const inText = stats[0] ?? null;
  if (inText === "shots" && category === "skott på mål") return no(MISMATCH);
  const asian = /asian total|asiatisk total/.test(s);
  const stat = inText ?? FOOTBALL_CATEGORY[category] ?? (asian ? "goals" : null);
  // "Kort & fouls" utan ord i texten kan vara båda.
  const vagueCards = !inText && category === "kort & fouls";

  const h = signed(s, b);
  if (typeof h === "string") return no(h);
  if (h) {
    if (inText || vagueCards || !HANDICAP_CATEGORY.test(category)) return no(OUTSIDE);
    const before = h.before.replace(/\([^)]*\)|handikapp|handicap|(?<!\p{L})ah(?!\p{L})/gu, " ");
    const team = teamOf(before, teams);
    if (!team) return no(NO_TEAM);
    if (extraTime) return no(OUTSIDE);
    if (unexplained(s, [h.span, ...each(teamSpans(before, teams![team]))], [], [])) return no(LEFTOVER);
    return handicap("football.ah", team, h.value);
  }

  if (stat === "btts") {
    const yes = word("ja|yes").test(s);
    const nej = word("nej|no").test(s);
    if (yes === nej) return no(UNREADABLE);
    if (/\p{N}/u.test(withoutTeams(rest, teams))) return no(SEVERAL);
    if (extraTime) return no(OUTSIDE);
    if (unexplained(s, [], FOOTBALL_PATTERNS, ["ja|yes|nej|no"])) return no(LEFTOVER);
    return found("football.btts", yes ? "yes" : "no", null, null);
  }

  const m = marker(s, b);
  if (typeof m === "string") return no(m);
  if (m) {
    if (!stat && !vagueCards) return no(UNREADABLE);
    if (stat === "goals" && !inText && m.line > MAX_UNNAMED_GOAL_LINE) return no(NO_STAT);
    const subject = subjectOf(FOOTBALL_PATTERNS.reduce((t, p) => t.replace(p, " "), m.before), s, teams);
    const lineWords = [LINE_WORDS, m.atLeast ? "nej|no|att|göra|gör" : ""].filter(Boolean);
    // "gör minst 2 mål" är målskytt, "över 1.5 mål" kan vara lag, match eller spelare.
    if ("player" in subject) {
      if (!stat) return no(UNREADABLE);
      const key = PLAYER_ROWS[stat];
      if (!key) return no(stat === "corners" ? NO_TEAM : OUTSIDE);
      if (!validPlayer(subject.player, b, false, teams)) return no(NO_TEAM);
      const text = withoutPlayerTeam(s, teams);
      if (unexplained(text, [m.span, ...each(WORDS(subject.player))], FOOTBALL_PATTERNS, [...lineWords, EXTRA_TIME_WORDS])) return no(LEFTOVER);
      return found(key, m.side, m.line, "player");
    }
    const teamStat = stat ?? (m.line < MAX_CARD_LINE ? "cards" : null);
    if (!teamStat) return no(UNREADABLE);
    const rows = TEAM_ROWS[teamStat];
    if (!rows || extraTime) return no(OUTSIDE);
    // Fälten säger ett lag eller en spelare men texten nämner ingen: bara "antal" och "totalt" är säkert matchen.
    const meantOne = b.marketScope === "team" || b.marketScope === "player" || category === "lagmål";
    if ("none" in subject && meantOne && !word("antal|total|totalt").test(s)) return no(NO_TEAM);
    // "(Norrby Bears - Söder Hawks)" säger bara vilken match det är.
    const text = "team" in subject ? s : withoutTeams(s, teams).replace(/\(§ ?(?:-|vs?\.?) ?§\)/g, " ");
    if (unexplained(text, [m.span, ...("team" in subject ? subject.spans : [])], FOOTBALL_PATTERNS, lineWords)) return no(LEFTOVER);
    return "team" in subject ? found(rows[1], m.side, m.line, subject.team) : found(rows[0], m.side, m.line, null);
  }

  // Ja/nej-marknader för en spelare: över 0,5.
  if (inText === "scorer" || inText === "assists" || inText === "cards") {
    const name = withoutPlayerTeam(rest, teams)
      .replace(word(`${YES_NO}|${EXTRA_TIME_WORDS}|${ALLOWED}`, "gu"), " ")
      .replace(/\([^)]*\)|[:()-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (teamOf(name, teams)) return no(OUTSIDE);
    if (!name || /\p{N}/u.test(name) || !validPlayer(name, b, false, teams)) return no(UNREADABLE);
    return found(PLAYER_ROWS[inText]!, word("nej|no").test(s) ? "under" : "over", 0.5, "player");
  }
  if (inText) return no(NO_LINE);

  const name = winnerText(s);
  const draw = /^(?:oavgjort|draw|kryss|x)$/.test(name);
  const team = draw ? null : teamOf(name, teams);
  if (!winnerContext(b)) return no(stat || vagueCards ? NO_LINE : UNREADABLE);
  if (!draw && !team) return no(NO_TEAM);
  if (extraTime) return no(OUTSIDE);
  const spans = team ? each(teamSpans(name, teams![team])) : [name];
  if (unexplained(s, spans, [], [WINNER])) return no(LEFTOVER);
  return found("football.h2h", team ?? "draw", null, null);
}

/* ---------------------------------- NBA ----------------------------------- */

const PTS = "(?:poäng|poang|points?)";
const REB = "(?:returer|retur|ret|rebounds?)";
const AST = "(?:assists?|assistanser)";
const PLUS = " ?(?:\\+|och|&|,|and) ?";
const combo = (...parts: string[]) => new RegExp(`(?<!\\p{L})${parts.join(PLUS)}(?!\\p{L})`, "gu");

// Kombinationer byts mot ett ord innan "flera val" prövas.
const NBA_COMBOS: [string, RegExp][] = [
  ["statpra", combo(PTS, REB, AST)],
  ["statpra", /(?<!\p{L})(?:pra|p ?\+ ?r ?\+ ?a)(?!\p{L})/gu],
  ["statpr", /(?<!\p{L})p ?\+ ?r(?!\p{L}| ?\+)/gu],
  ["statpa", /(?<!\p{L})p ?\+ ?a(?!\p{L}| ?\+)/gu],
  ["statra", /(?<!\p{L})r ?\+ ?a(?!\p{L}| ?\+)/gu],
  ["statpr", combo(PTS, REB)],
  ["statpa", combo(PTS, AST)],
  ["statra", combo(REB, AST)],
];

const NBA_STATS: [string, RegExp][] = [
  ["pra", /statpra/gu],
  ["pr", /statpr(?!a)/gu],
  ["pa", /statpa/gu],
  ["ra", /statra/gu],
  ["threes", word("tre ?poäng\\p{L}*|3-?poäng\\p{L}*|treor|tremål\\p{L}*|three\\p{L}*|3pm|3-?pointers?", "gu")],
  ["points", word(PTS, "gu")],
  ["rebounds", word(REB, "gu")],
  ["assists", word(AST, "gu")],
];

const NBA_CATEGORY: Record<string, string> = {
  spelarpoäng: "points",
  poäng: "points",
  pra: "pra",
  returer: "rebounds",
  assists: "assists",
  trepoängare: "threes",
};
// Utan statistik i texten är kategorin "Returer"/"Assists" fel för de flesta stora linjer: de är kombinationer.
// Mätt mot resultaten: under 8 stämde 12 av 13, från 8 bara ungefär varannan.
const CATEGORY_ONLY_MAX: Record<string, number> = { rebounds: 8, assists: 8, threes: 8 };
// NBA:s totaler ligger kring 220. Lägre utan namn är en kvart eller en spelare.
const MIN_TOTAL = 150;

const NBA_ABBREVIATIONS = new Set(
  "atl bos bkn cha chi cle dal den det gs gsw hou ind lac lal mem mia mil min no nop ny nyk okc orl phi phx por sa sac sas tor uta was wsh".split(" "),
);

function basketball(s: string, b: BetText, teams: Teams | null): BetRead {
  const category = fold(b.marketCategory ?? "");
  if (word(NOT_WANTED).test(withoutTeams(s, teams))) return no(OUTSIDE);

  const stats: string[] = [];
  let rest = s;
  for (const [stat, pattern] of NBA_STATS) {
    const next = rest.replace(pattern, " ");
    if (next !== rest) stats.push(stat);
    rest = next;
  }
  if (stats.length > 1) return no(SEVERAL);
  const inText = stats[0] ?? null;
  const bare = NBA_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), s);

  const h = signed(s, b);
  if (typeof h === "string") return no(h);
  if (h) {
    if (inText) return no(OUTSIDE);
    const before = h.before.replace(/\([^)]*\)|handikapp|handicap/g, " ");
    const team = teamOf(before, teams);
    if (!team) return no(NO_TEAM);
    if (unexplained(s, [h.span, ...each(teamSpans(before, teams![team]))], [], [EXTRA_TIME_WORDS])) return no(LEFTOVER);
    return handicap("nba.handicap", team, h.value);
  }

  const m = marker(s, b);
  if (typeof m === "string") return no(m);
  if (m) {
    const before = NBA_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), m.before);
    const subject = subjectOf(before, bare, teams);
    const lineWords = [LINE_WORDS, EXTRA_TIME_WORDS, m.atLeast ? "nej|no" : ""].filter(Boolean);
    const patterns = NBA_STATS.map(([, pattern]) => pattern);
    if ("team" in subject) return no(OUTSIDE);
    if ("none" in subject) {
      const total = (!inText || inText === "points") && m.line >= MIN_TOTAL && !m.atLeast;
      if (!total) return no(UNREADABLE);
      if (b.marketScope === "team" && !word("antal|total|totalt").test(s)) return no(NO_TEAM);
      if (unexplained(s, [m.span], patterns, lineWords)) return no(LEFTOVER);
      return found("nba.total", m.side, m.line, null);
    }
    const fromCategory = NBA_CATEGORY[category];
    const stat = inText ?? (fromCategory && m.line < (CATEGORY_ONLY_MAX[fromCategory] ?? Infinity) ? fromCategory : null);
    if (!stat) return no(NO_STAT);
    if (!validPlayer(subject.player, b, false, teams)) return no(NO_TEAM);
    const text = withoutPlayerTeam(s, teams, NBA_ABBREVIATIONS);
    if (unexplained(text, [m.span, ...each(WORDS(subject.player))], patterns, lineWords)) return no(LEFTOVER);
    return found(`nba.${stat}.player`, m.side, m.line, "player");
  }
  if (inText) return no(NO_LINE);

  if (!winnerContext(b)) return no(NBA_CATEGORY[category] ? NO_LINE : UNREADABLE);
  const name = winnerText(s);
  const team = teamOf(name, teams);
  if (!team) return no(NO_TEAM);
  if (unexplained(s, each(teamSpans(name, teams![team])), [], [WINNER, EXTRA_TIME_WORDS])) return no(LEFTOVER);
  return found("nba.h2h", team, null, null);
}

/* ---------------------------------- CS2 ----------------------------------- */

const MAP_NUMBER = /(?<![\p{L}\p{N}])(?:karta|kartan|map) ?#? ?([1-9])(?![\p{N}])/gu;
const MAP_RANGE = /(?<![\p{L}])(?:karta|kartorna|kartor|maps?) ?[1-5] ?(?:\+|&|-|och|and) ?[1-5](?![\p{N}.,])/u;
const CS2_STATS: [string, RegExp][] = [
  ["headshots", word("headshots?|huvudskott", "gu")],
  ["kills", word("kills?", "gu")],
  ["rounds", word("rundor|runder|rounds?", "gu")],
  ["maps", word("kartor|maps", "gu")],
];

const CS2_PATTERNS = CS2_STATS.map(([, pattern]) => pattern);
const CS2_WORDS = "(?:kart|map|match)[ -]?handi(?:kapp|kap|cap)|rundhandikapp|rundhandicap|kart|totalt|totala|bo[135]";

function counterStrike(s: string, b: BetText, teams: Teams | null): BetRead {
  const category = fold(b.marketCategory ?? "");
  s = s
    .replace(/(?:first|1:a) (?:map|kartan?)/g, "karta 1")
    .replace(/(?:second|2:a) (?:map|kartan?)/g, "karta 2")
    .replace(/(?:third|3:e) (?:map|kartan?)/g, "karta 3");
  if (MAP_RANGE.test(s)) return no(PART);
  const numbers = new Set([...s.matchAll(MAP_NUMBER)].map((x) => Number(x[1])));
  if (numbers.size > 1) return no(PART);
  const map = numbers.size ? [...numbers][0] : null;
  if (PART_OF_MATCH.test(withoutTeams(s, teams))) return no(PART);
  if (word(CS2_NOT_WANTED).test(withoutTeams(s, teams))) return no(OUTSIDE);
  if (map !== null && map > 3) return no(OUTSIDE);
  const period: Period = map ? (`map${map}` as Period) : "full";
  const mapHandicap = /(?:kart|map|match)[ -]?handi/.test(s);
  s = s
    .replace(MAP_NUMBER, " ")
    .replace(/(?:kart|map|match)[ -]?handi(?:kapp|kap|cap)|(?<!\p{L})bo[135](?!\p{L})/gu, " ")
    .replace(/\([ ,]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const stats = CS2_STATS.filter(([, pattern]) => s.search(pattern) >= 0).map(([name]) => name);
  if (stats.length > 1) return no(SEVERAL);
  const inText = stats[0] ?? null;
  const bare = CS2_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), s);

  const h = signed(s, b);
  if (typeof h === "string") return no(h);
  if (h) {
    if (inText === "kills" || inText === "headshots") return no(OUTSIDE);
    const before = h.before.replace(/\([^)]*\)|handikapp|handicap/g, " ").replace(CS2_STATS[2][1], " ").replace(CS2_STATS[3][1], " ");
    const team = teamOf(before, teams);
    if (!team) return no(NO_TEAM);
    if (unexplained(s, [h.span, ...each(teamSpans(before, teams![team]))], CS2_PATTERNS, [CS2_WORDS])) return no(LEFTOVER);
    if (map) return mapHandicap || inText === "maps" ? no(UNREADABLE) : handicap("cs2.roundhandicap", team, h.value, period);
    const maps = Math.abs(h.value) === 1.5 || Math.abs(h.value) === 2.5;
    if (inText === "rounds") return no(OUTSIDE);
    return maps ? handicap("cs2.maphandicap", team, h.value) : no(UNREADABLE);
  }

  const m = marker(s, b);
  if (typeof m === "string") return no(m);
  if (m) {
    const before = CS2_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), m.before);
    const subject = subjectOf(before, bare, teams);
    const lineWords = [LINE_WORDS, CS2_WORDS, m.atLeast ? "nej|no" : ""].filter(Boolean);
    if ("team" in subject) return no(OUTSIDE);
    if ("player" in subject) {
      const stat = inText ?? (category === "kills" ? "kills" : null);
      if (!stat) return no(NO_STAT);
      if (stat !== "kills" && stat !== "headshots") return no(OUTSIDE);
      if (!validPlayer(subject.player, b, true, teams)) return no(NO_TEAM);
      const text = withoutPlayerTeam(s, teams);
      if (unexplained(text, [m.span, ...each(WORDS(subject.player))], CS2_PATTERNS, lineWords)) return no(LEFTOVER);
      return map ? found(`cs2.${stat}.player`, m.side, m.line, "player", period) : no(NO_MAP);
    }
    if (inText === "kills" || inText === "headshots") return no(OUTSIDE);
    if (unexplained(s, [m.span], CS2_PATTERNS, lineWords)) return no(LEFTOVER);
    if (inText === "rounds") return map ? found("cs2.rounds", m.side, m.line, null, period) : no(OUTSIDE);
    if (!map && [2.5, 3.5, 4.5].includes(m.line)) return found("cs2.maps", m.side, m.line, null);
    if (!inText && category === "totalt" && map && m.line >= 15 && m.line <= 30) return found("cs2.rounds", m.side, m.line, null, period);
    return no(UNREADABLE);
  }
  if (inText) return no(inText === "maps" || inText === "rounds" ? OUTSIDE : NO_LINE);

  const explicit = word("vinner|winner|vinnare|matchvinnare").test(s);
  const otherCategory = category !== "" && category !== "övrigt" && category !== "matchvinnare";
  if (!winnerContext(b) && !(explicit && !otherCategory)) return no(UNREADABLE);
  const name = winnerText(s);
  const team = teamOf(name, teams);
  if (!team) return no(NO_TEAM);
  if (unexplained(s, each(teamSpans(name, teams![team])), [], [WINNER, CS2_WORDS])) return no(LEFTOVER);
  return found(map ? "cs2.mapwinner" : "cs2.h2h", team, null, null, period);
}

/* --------------------------------- start ---------------------------------- */

export function betMarket(b: BetText): BetRead {
  const outside = outOfScope(b);
  if (outside) return no(outside);
  const sport = SPORTS[b.sport ?? ""];
  if (!sport) return no("sporten finns inte i arkivet");
  if (b.eventKind !== "match") return no("långtidsspel");

  let s = fold(b.selection);
  if (/ersättare|avbytare|substitute|super ?sub|byte\+/.test(s)) return no(SUBSTITUTE);
  // Oddset sist i texten, och ett avhugget bindestreck.
  s = s.replace(/ - \d+[.,]\d*\.?$/, "").replace(/(?<=\d[.,]5) - \d+$/, "").replace(/ -$/, "").replace(/(\d+) eller (?:fler|mer)/g, "$1+").trim();
  const joined = joinSplitLines(s);
  if (joined === null) return no(NO_LINE);
  s = joined;
  if (sport === "nba") s = NBA_COMBOS.reduce((t, [to, pattern]) => t.replace(pattern, to), s);

  const teams = betTeams(b);
  const plain = withoutTeams(s, teams);
  const several = /(?<![\p{L}])(?:och|and|eller|samt|or)(?![\p{L}])|&| \+ |\/|tillsammans|bet ?builder|kombination|(?<![\p{L}])kombi(?![\p{L}])/u;
  if (b.marketCategory === "Kombination" || several.test(plain)) return no(SEVERAL);
  const fields = fold(`${b.marketCategory ?? ""} ${b.market}`);
  if (sport !== "cs2" && (PART_OF_MATCH.test(plain) || /halvlek|quarter|half/.test(fields))) return no(PART);
  if (/(?<![\d.,])\d+\.(?![\d ]*\p{L})(?!\d)/u.test(plain)) return no(NO_LINE);
  if (/(?<!\p{L})live(?!\p{L})/u.test(plain)) return no("lagt live");

  if (sport === "football") return football(s, b, teams);
  return sport === "nba" ? basketball(s, b, teams) : counterStrike(s, b, teams);
}
