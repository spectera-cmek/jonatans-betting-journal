// Läser ett eget spel till samma marknadsnamn som katalogen.
// Ren modul utan node-beroenden: används även i webbläsaren.
// En fel läsning skriver fel pris på ett spel, så allt tveksamt får ett skäl.

import { headerRow } from "./betHeader";
import { BET_SPORTS, outOfScope } from "./betScope";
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
  /** Kupongens ben: rubriken där kan namnge statistiken när texten inte gör det. */
  legs?: string | null;
}

export interface BetMarket {
  row: string;
  period: Period;
  side: Side;
  /** Handikapp är alltid hemmalagets, sett från lagordningen i spelet. */
  line: number | null;
  subject: "home" | "away" | "player" | null;
  /** Spelarens namn så som det stod i texten, null för match och lag. Pröva med sameName innan ett pris skrivs. */
  name: string | null;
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
const NEUTRAL =
  "resultat efter fulltid|fulltidsresultat|fulltid|full tid|slutresultat|matchresultat|matchodds|opta|bet ?boost|uniboost|" +
  "hemmalag(?:et)?|bortalag(?:et)?|home team|away team|handikapp|handicap|asiatisk\\p{L}*|asian|ah|matchen|match";
const NOISE = "d|w|dam|damer|women|fc|fk|if|bk|sk|sc|ac|cf|afc";
// Ordinarie tid och 1X2 räknar utan förlängning: bara i fotboll är det samma marknad.
const REGULAR_TIME = "ord\\.? speltid|ord\\.? tid|ordinarie tid|90 min";
const allowedIn = (sport: DsSport) => `${NEUTRAL}|${NOISE}${sport === "football" ? `|${REGULAR_TIME}` : ""}`;
const EXTRA_TIME_WORDS = "inkl\\.? (?:förlängning|forlangning|övertid|et)";
const WINNER = "matchvinnare|match ?winner|moneyline|vinst|vinner|winner|vinnare|att vinna|vinn|tips? [12x]|bo[135]";
const LINE_WORDS = "total|totalt|totala|antal|linje|line|för|for|i|på|the|team|ja|yes|gjorda|begångna";
const YES_NO = "ja|yes|att|göra|gör|få|får|blir|ett|en|gult|gula|i matchen|när som helst";

const WORDS = (text: string) => text.split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Det som blir kvar av texten när allt som lästs tagits bort: fraserna (lag, linje),
 * mönstren (statistiken) och de tillåtna orden.
 */
function unexplained(s: string, sport: DsSport, spans: string[], patterns: RegExp[], allowed: string[]): boolean {
  let rest = s;
  // Bara hela ord: lagordet "al" får inte äta mitt i "antal".
  for (const span of spans.map((x) => x.trim()).filter(Boolean)) rest = rest.replace(word(escaped(span)), " ");
  for (const pattern of patterns) rest = rest.replace(pattern, " ");
  rest = rest.replace(word([allowedIn(sport), ...allowed].join("|"), "gu"), " ");
  return /[\p{L}\p{N}§&%]/u.test(rest);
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
  // Ett spann i taget: står lagets namn två gånger blir det ena över.
  const full = whole.find((name) => word(escaped(name)).test(fold(text)));
  return full ? [full] : [...new Set(own)];
}

/** Lagets ord, eller en spelares: tar bort varje ord en gång. */
const each = (words: string[]) => words.map((w) => w.replace(/^\.+|\.+$/g, ""));

/** Namnet rör något av lagen på ett sätt som gör att det inte är en spelare. */
function namesTeam(name: string, teams: Teams | null): boolean {
  if (!teams) return false;
  if (withoutTeams(name, teams).includes("§")) return true;
  const known = [...teamTokens(stripWomen(teams.home)), ...teamTokens(stripWomen(teams.away))];
  const tokens = teamTokens(name);
  // Båda lagen, eller ett kortnamn som passar båda.
  return tokens.length > 0 && tokens.every((t) => known.some((k) => teamSimilarity(t, k) === 1));
}

// Ett svar sist i texten: "… : Nej", "… - NO" eller "… (Nej)".
const FINAL_NO = /(?:(?<=\S) ?(?::| -) ?(?:nej|no)|\((?:nej|no)\))$/i;
// Hela spelet är svaret: "Nej" eller "Nej (BTTS)".
const BARE_NO = /^(?:nej|no)(?=(?: \([^)]*\))?$)/i;
// Nekningar. Ingen tillåtlista får innehålla någon av dem: ett kvar i texten gör att spelet inte läses.
const NEGATION = word("nej|no|inte|ej|ingen|inget|inga|aldrig|not|never|without|utan", "iu");
// Marknadsnamn som innehåller en nekning utan att neka något.
const NEGATED_NAMES = /draw no bet|oavgjort inget spel/gi;

const isNewOrleans = (teams: Teams) => word("new orleans|pelicans", "iu").test(`${teams.home} - ${teams.away}`);

/** "NO Pelicans" är New Orleans när ordet efter hör till ett av lagen. */
function hasNegation(text: string, teams: Teams | null): boolean {
  const rest = text.replace(NEGATED_NAMES, " ").replace(/(?<!\p{L})NO (?=(\p{Lu}[\p{L}]*))/gu, (all, next: string) =>
    teams && teamOf(next, teams) ? "" : all,
  );
  return NEGATION.test(withoutTeams(fold(rest), teams));
}

// Ord som aldrig ingår i ett spelarnamn, även med stor bokstav: marknad, period, nekning och enhet.
const NOT_A_NAME = word(
  "mål|målskytt|goals?|skott|shots?|kort|cards?|fouls?|hörnor|corners?|assists?|returer|rebounds?|poäng|points?|pts|reb|ast|pra|" +
    "kills?|deaths?|adr|kda|rating|headshots?|clutch\\p{L}*|opening|entry|awp|offensiva|defensiva|offensive|defensive|vunna|utvisning|rött|gult|treor|threes?|" +
    "vinner|vinst|winner|först|första|first|sista|last|nästa|next|halvlek|halvtid|half|minut\\p{L}*|period\\p{L}*|quarter|kvart\\p{L}*|" +
    "förlängning\\p{L}*|övertid|overtime|ordinarie|tid|speltid|karta|kartan|map|nej|inte|ej|ingen|inga|inget|aldrig|not|never|without|utan|" +
    "procent|percent|meter|sekunder|ett|två|minst|fler|over|under|över|oavgjort|draw|kryss|handikapp|handicap|" +
    "total|totalt|antal|match|matchen|lag|laget|lagen|båda|och|eller|med|på|för|till|att|gör|göra|får|blir|ja|yes|team",
  "iu",
);
const NAME_WORD = /^(?:(?:al|el)-)?\p{Lu}[\p{L}'’.-]*$/u;
const PARTICLE = /^(?:de|da|dos|di|van|von|der|den|ter|ten|el|al|bin|la|le|[Jj]r\.?)$/u;
const NICKNAME = /^[\p{L}\p{N}_.'’-]*\p{L}[\p{L}\p{N}_.'’-]*$/u;

const SUFFIX = /^(?:II|III|IV)$/;
const SHORT_CAPITALS = /^\p{Lu}{2,3}\.?$/u;

function isName(segment: string, sport: DsSport, teams: Teams | null): boolean {
  if (NOT_A_NAME.test(segment) || namesTeam(fold(segment), teams)) return false;
  // Ett CS2-namn är ett enda ord, hur som helst skrivet.
  if (sport === "cs2") return NICKNAME.test(segment);
  // "Norén, Ola" har ett komma, och då står det ett ensamt ord på ena sidan.
  const sides = segment.split(",").map((x) => x.trim().split(/\s+/).filter(Boolean));
  if (sides.length > 2 || (sides.length === 2 && sides.every((x) => x.length !== 1))) return false;
  const words = sides.flat();
  if (words.length > 1 && SUFFIX.test(words[words.length - 1])) words.pop();
  const proper = words.filter((w) => !PARTICLE.test(w));
  // "AJ" och "OG" står först. Senare är korta versaler en förkortning ("PR", "OT").
  return (
    proper.length >= 1 &&
    proper.length <= 3 &&
    // Bara "OT" eller "PR" är ingen spelare.
    !proper.every((w) => SHORT_CAPITALS.test(w)) &&
    proper.every((w, i) => NAME_WORD.test(w) && (i === 0 || !SHORT_CAPITALS.test(w)))
  );
}

/** "SÖD" börjar lagets namn, "NY" är begynnelsebokstäverna. "OT" är ingetdera för Norrby Bears. */
function abbreviates(short: string, team: string): boolean {
  if (!/^\p{Lu}{2,3}$/u.test(short)) return false;
  const wanted = fold(short);
  const words = fold(team).split(" ");
  return words.join("").startsWith(wanted) || words.map((w) => w[0]).join("").startsWith(wanted);
}

/** Parentesen får bara säga lag, karta eller något av det tillåtna. */
function harmlessParenthesis(inside: string, sport: DsSport, patterns: RegExp[], allowed: string[], teams: Teams | null): boolean {
  let rest = inside;
  for (const pattern of patterns) rest = rest.replace(new RegExp(pattern.source, "giu"), " ");
  rest = rest.replace(word([NEUTRAL, ...(sport === "football" ? [REGULAR_TIME] : []), ...allowed].join("|"), "giu"), " ");
  if (!/[\p{L}\p{N}§&%]/u.test(rest)) return true;
  if (sport === "nba" && NBA_ABBREVIATIONS.has(fold(inside))) return true;
  if (!teams) return false;
  const words = inside.trim().split(/\s+/);
  return [teams.home, teams.away].some((team) => {
    const known = teamTokens(stripWomen(team));
    const own = words.map((w) => {
      const tokens = teamTokens(w);
      return tokens.length > 0 && tokens.every((t) => known.some((k) => teamSimilarity(t, k) === 1));
    });
    // "SÖD Hawks": en förkortning av samma lag först, resten lagets ord.
    return own.some(Boolean) && words.every((w, i) => own[i] || (i === 0 && abbreviates(w, team)));
  });
}

/**
 * Bevisar att texten är ett spelarnamn och i övrigt bara linje, statistik och tillåtna ord.
 * `text` har kvar versalerna: ett namn börjar med stor bokstav.
 */
function provenPlayer(
  text: string,
  sport: DsSport,
  lineSpan: string,
  patterns: RegExp[],
  allowed: string[],
  teams: Teams | null,
): string | null {
  let rest = text;
  if (lineSpan) {
    const at = rest.toLowerCase().indexOf(lineSpan);
    if (at < 0) return null;
    rest = `${rest.slice(0, at)} | ${rest.slice(at + lineSpan.length)}`;
  }
  let harmless = true;
  // Spelbolaget märker ibland ett svar "(Vinnare)". Bara ensamt: "(Norrby Bears vinnare)" är ett till val.
  if (sport === "football") rest = rest.replace(/\(vinnare(?:, ?ord\.? tid)?\)/gi, " | ");
  rest = rest.replace(/\(([^()]*)\)/g, (_, inside: string) => {
    harmless &&= harmlessParenthesis(inside, sport, patterns, allowed, teams);
    return " | ";
  });
  if (!harmless) return null;
  for (const pattern of patterns) rest = rest.replace(new RegExp(pattern.source, "giu"), " | ");
  rest = rest.replace(word(["opta|bet ?boost|uniboost", ...(sport === "football" ? [REGULAR_TIME] : []), ...allowed].join("|"), "giu"), " | ");
  const segments = rest
    .split(/[|:;—]|(?<=^|\s)[-.](?=\s|$)/)
    .map((x) => x.replace(/^[\s,]+|[\s,]+$/g, ""))
    .filter(Boolean);
  return segments.length === 1 && isName(segments[0], sport, teams) ? segments[0] : null;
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
function marker(s: string, b: BetText, negated: boolean): Marker | string | null {
  const field = b.selectionSide === "over" || b.selectionSide === "under" ? b.selectionSide : null;
  const hits = [...s.matchAll(OVER_UNDER)];
  // Ett nej till "Över 2.5" säger inte vilken sida som spelades. Bara "N+" går att vända.
  if (negated && !AT_LEAST.test(s) && (hits.length || (field && b.line != null))) return UNREADABLE;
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
    return { side: negated ? "under" : "over", line: Number(min[1] ?? min[2]) - 0.5, before: s.slice(0, min.index), atLeast: true, span: min[0] };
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
  return !namesTeam(name, teams);
}

const found = (rowKey: string, side: Side, line: number | null, subject: BetMarket["subject"], period: Period = "full", name: string | null = null): BetRead => ({
  ok: true,
  m: { row: rowKey, period, side, line, subject, name },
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
const WINNER_PHRASES =
  "resultat efter fulltid|fulltid|full tid|fulltidsresultat|slutresultat|matchresultat|matchodds|opta|bet ?boost|uniboost|" +
  "matchvinnare|match ?winner|moneyline|vinst|vinner|winner|att vinna|vinn|tips? [12x]|bo[135]|matchen|match|inkl\\.? (?:förlängning|forlangning|övertid)";
const winnerWords = (sport: DsSport) =>
  word(`${WINNER_PHRASES}${sport === "football" ? `|1x2|${REGULAR_TIME}` : "|2-?vägs?"}${sport === "cs2" ? "|vinnare" : ""}`, "gu");

function winnerText(s: string, sport: DsSport): string {
  return s.replace(winnerWords(sport), " ").replace(/[():,—]|\.(?=\s|$)|(?<=\s|^)-(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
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

function football(text: string, b: BetText, teams: Teams | null, negated: boolean): BetRead {
  text = text.replace(/målgivande passning(?:ar)?/giu, "assist").replace(/asiatisk\p{L}* (?:handikapp|handicap)|asian handicap/giu, "handikapp");
  let s = text.toLowerCase();
  const category = fold(b.marketCategory ?? "");
  const extraTime = /förläng|forlang|övertid|extra ?time|straffar|(?:inkl\.?|med) et(?!\p{L})/u.test(s);
  if (/insats(?:en)? tillbaka|draw no bet|(?<!\p{L})dnb(?!\p{L})|pengarna tillbaka vid oavgjort|oavgjort ger pengarna tillbaka/u.test(s)) {
    const phrases =
      /insats(?:en)? tillbaka(?: vid oavgjort)?|draw no bet|(?<!\p{L})dnb(?!\p{L})|pengarna tillbaka(?: vid oavgjort)?|oavgjort ger pengarna tillbaka|oavgjort inget spel|vid oavgjort/gu;
    const name = winnerText(s.replace(phrases, " ").replace(/\([^\p{L}\p{N}]*\)/gu, " "), "football");
    const team = teamOf(name.replace(/—/g, " "), teams);
    if (!team) return no(NO_TEAM);
    if (extraTime) return no(OUTSIDE);
    if (unexplained(s, "football", each(teamSpans(name, teams![team])), [phrases], [WINNER, "1x2"])) return no(LEFTOVER);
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
    if (unexplained(s, "football", [h.span, ...each(teamSpans(before, teams![team]))], [], [])) return no(LEFTOVER);
    return handicap("football.ah", team, h.value);
  }

  if (stat === "btts") {
    const yes = word("ja|yes").test(s);
    if (yes === negated) return no(UNREADABLE);
    if (/\p{N}/u.test(withoutTeams(rest, teams))) return no(SEVERAL);
    if (extraTime) return no(OUTSIDE);
    if (unexplained(s, "football", [], FOOTBALL_PATTERNS, ["ja|yes"])) return no(LEFTOVER);
    return found("football.btts", yes ? "yes" : "no", null, null);
  }

  const m = marker(s, b, negated);
  if (typeof m === "string") return no(m);
  if (m) {
    // Ett spel på en linje är aldrig ett vinnarspel.
    if (category === "matchvinnare") return no(MISMATCH);
    if (!stat && !vagueCards && !headerRow(b.legs, "football.", ".player")) return no(UNREADABLE);
    if (stat === "goals" && !inText && m.line > MAX_UNNAMED_GOAL_LINE) return no(NO_STAT);
    const subject = subjectOf(FOOTBALL_PATTERNS.reduce((t, p) => t.replace(p, " "), m.before), s, teams);
    const lineWords = [LINE_WORDS, m.atLeast ? "att|göra|gör" : ""].filter(Boolean);
    // "gör minst 2 mål" är målskytt, "över 1.5 mål" kan vara lag, match eller spelare.
    if ("player" in subject) {
      const fromHeader = inText ? null : headerRow(b.legs, "football.", ".player");
      if (!stat && !fromHeader) return no(UNREADABLE);
      // "Totalt" säger inte vilken statistik en spelare har.
      if (!inText && !fromHeader && category.startsWith("totalt")) return no(NO_STAT);
      const key = fromHeader ?? PLAYER_ROWS[stat!];
      if (!key) return no(stat === "corners" ? NO_TEAM : OUTSIDE);
      if (!validPlayer(subject.player, b, false, teams)) return no(NO_TEAM);
      const name = provenPlayer(text, "football", m.span, FOOTBALL_PATTERNS, [...lineWords, EXTRA_TIME_WORDS], teams);
      if (!name) return no(LEFTOVER);
      return found(key, m.side, m.line, "player", "full", name);
    }
    const teamStat = stat ?? (vagueCards && m.line < MAX_CARD_LINE ? "cards" : null);
    if (!teamStat) return no(UNREADABLE);
    const rows = TEAM_ROWS[teamStat];
    if (!rows || extraTime) return no(OUTSIDE);
    // Fälten säger ett lag eller en spelare men texten nämner ingen. Enda säkra undantaget:
    // "Antal hörnor" med spelare i fälten är matchens hörnor.
    const meantOne = b.marketScope === "team" || b.marketScope === "player" || category === "lagmål";
    const matchCorners = teamStat === "corners" && b.marketScope === "player" && word("antal|total|totalt").test(s);
    if ("none" in subject && meantOne && !matchCorners) return no(NO_TEAM);
    // "(Norrby Bears - Söder Hawks)" säger bara vilken match det är.
    const match = "team" in subject ? s : withoutTeams(s, teams).replace(/\(§ ?(?:-|vs?\.?) ?§\)/g, " ");
    if (unexplained(match, "football", [m.span, ...("team" in subject ? subject.spans : [])], FOOTBALL_PATTERNS, lineWords)) return no(LEFTOVER);
    return "team" in subject ? found(rows[1], m.side, m.line, subject.team) : found(rows[0], m.side, m.line, null);
  }

  // Ja/nej-marknader för en spelare: över 0,5.
  if (inText === "scorer" || inText === "assists" || inText === "cards") {
    const bare = rest
      .replace(/\([^)]*\)/g, " ")
      .replace(word(`${YES_NO}|${EXTRA_TIME_WORDS}|${allowedIn("football")}`, "gu"), " ")
      .replace(/[:()-]/g, " ");
    if (teamOf(bare, teams)) return no(OUTSIDE);
    if (b.marketScope === "team" || b.marketScope === "match") return no(UNREADABLE);
    const name = provenPlayer(text, "football", "", FOOTBALL_PATTERNS, [YES_NO, EXTRA_TIME_WORDS], teams);
    if (!name) return no(UNREADABLE);
    return found(PLAYER_ROWS[inText]!, negated ? "under" : "over", 0.5, "player", "full", name);
  }
  if (inText) return no(NO_LINE);

  const name = winnerText(s, "football");
  const draw = /^(?:oavgjort|draw|kryss|x)$/.test(name);
  const team = draw ? null : teamOf(name, teams);
  if (!winnerContext(b)) return no(stat || vagueCards ? NO_LINE : UNREADABLE);
  if (!draw && !team) return no(NO_TEAM);
  if (extraTime) return no(OUTSIDE);
  const spans = team ? each(teamSpans(name, teams![team])) : [name];
  if (unexplained(s, "football", spans, [], [WINNER, "1x2"])) return no(LEFTOVER);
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

function basketball(text: string, b: BetText, teams: Teams | null, negated: boolean): BetRead {
  const s = text.toLowerCase();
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
    if (unexplained(s, "nba", [h.span, ...each(teamSpans(before, teams![team]))], [], [EXTRA_TIME_WORDS])) return no(LEFTOVER);
    return handicap("nba.handicap", team, h.value);
  }

  const m = marker(s, b, negated);
  if (typeof m === "string") return no(m);
  if (m) {
    if (category === "matchvinnare") return no(MISMATCH);
    const before = NBA_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), m.before);
    const subject = subjectOf(before, bare, teams);
    const lineWords = [LINE_WORDS, EXTRA_TIME_WORDS];
    const patterns = NBA_STATS.map(([, pattern]) => pattern);
    if ("team" in subject) return no(OUTSIDE);
    if ("none" in subject) {
      const total = (!inText || inText === "points") && m.line >= MIN_TOTAL && !m.atLeast;
      if (!total) return no(UNREADABLE);
      if (b.marketScope === "team") return no(NO_TEAM);
      if (unexplained(s, "nba", [m.span], patterns, lineWords)) return no(LEFTOVER);
      return found("nba.total", m.side, m.line, null);
    }
    const fromCategory = NBA_CATEGORY[category];
    const stat = inText ?? headerRow(b.legs, "nba.", ".player")?.split(".")[1] ?? (fromCategory && m.line < (CATEGORY_ONLY_MAX[fromCategory] ?? Infinity) ? fromCategory : null);
    if (!stat) return no(NO_STAT);
    if (!validPlayer(subject.player, b, false, teams)) return no(NO_TEAM);
    const name = provenPlayer(text, "nba", m.span, patterns, lineWords, teams);
    if (!name) return no(LEFTOVER);
    return found(`nba.${stat}.player`, m.side, m.line, "player", "full", name);
  }
  if (inText) return no(NO_LINE);

  if (!winnerContext(b)) return no(NBA_CATEGORY[category] ? NO_LINE : UNREADABLE);
  const name = winnerText(s, "nba");
  const team = teamOf(name, teams);
  if (!team) return no(NO_TEAM);
  if (unexplained(s, "nba", each(teamSpans(name, teams![team])), [], [WINNER, "2-?vägs?", EXTRA_TIME_WORDS])) return no(LEFTOVER);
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

function counterStrike(text: string, b: BetText, teams: Teams | null, negated: boolean): BetRead {
  const category = fold(b.marketCategory ?? "");
  text = text
    .replace(/(?:first|1:a) (?:map|kartan?)/giu, "karta 1")
    .replace(/(?:second|2:a) (?:map|kartan?)/giu, "karta 2")
    .replace(/(?:third|3:e) (?:map|kartan?)/giu, "karta 3");
  let s = text.toLowerCase();
  if (MAP_RANGE.test(s)) return no(PART);
  const numbers = new Set([...s.matchAll(MAP_NUMBER)].map((x) => Number(x[1])));
  if (numbers.size > 1) return no(PART);
  const map = numbers.size ? [...numbers][0] : null;
  if (PART_OF_MATCH.test(withoutTeams(s, teams))) return no(PART);
  if (word(CS2_NOT_WANTED).test(withoutTeams(s, teams))) return no(OUTSIDE);
  if (map !== null && map > 3) return no(OUTSIDE);
  const period: Period = map ? (`map${map}` as Period) : "full";
  const mapHandicap = /(?:kart|map|match)[ -]?handi/.test(s);
  text = text
    .replace(new RegExp(MAP_NUMBER.source, "giu"), " ")
    .replace(/(?:kart|map|match)[ -]?handi(?:kapp|kap|cap)|(?<!\p{L})bo[135](?!\p{L})/giu, " ")
    .replace(/\([ ,]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = text.toLowerCase();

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
    if (unexplained(s, "cs2", [h.span, ...each(teamSpans(before, teams![team]))], CS2_PATTERNS, [CS2_WORDS])) return no(LEFTOVER);
    if (map) return mapHandicap || inText === "maps" ? no(UNREADABLE) : handicap("cs2.roundhandicap", team, h.value, period);
    const maps = Math.abs(h.value) === 1.5 || Math.abs(h.value) === 2.5;
    if (inText === "rounds") return no(OUTSIDE);
    return maps ? handicap("cs2.maphandicap", team, h.value) : no(UNREADABLE);
  }

  const m = marker(s, b, negated);
  if (typeof m === "string") return no(m);
  if (m) {
    if (category === "matchvinnare") return no(MISMATCH);
    const before = CS2_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), m.before);
    const subject = subjectOf(before, bare, teams);
    const lineWords = [LINE_WORDS, CS2_WORDS];
    if ("team" in subject) return no(OUTSIDE);
    if ("player" in subject) {
      const stat = inText ?? (category === "kills" ? "kills" : null);
      if (!stat) return no(NO_STAT);
      if (stat !== "kills" && stat !== "headshots") return no(OUTSIDE);
      if (!validPlayer(subject.player, b, true, teams)) return no(NO_TEAM);
      const name = provenPlayer(text, "cs2", m.span, CS2_PATTERNS, lineWords, teams);
      if (!name) return no(LEFTOVER);
      return map ? found(`cs2.${stat}.player`, m.side, m.line, "player", period, name) : no(NO_MAP);
    }
    if (inText === "kills" || inText === "headshots") return no(OUTSIDE);
    if (unexplained(s, "cs2", [m.span], CS2_PATTERNS, lineWords)) return no(LEFTOVER);
    // Fälten säger kills eller en spelare: då är det inte antalet kartor eller rundor.
    if (category === "kills" || b.marketScope === "player" || b.marketScope === "team") return no(MISMATCH);
    if (inText === "rounds") return map ? found("cs2.rounds", m.side, m.line, null, period) : no(OUTSIDE);
    if (!map && [2.5, 3.5, 4.5].includes(m.line)) return found("cs2.maps", m.side, m.line, null);
    if (!inText && category === "totalt" && map && m.line >= 15 && m.line <= 30) return found("cs2.rounds", m.side, m.line, null, period);
    return no(UNREADABLE);
  }
  if (inText) return no(inText === "maps" || inText === "rounds" ? OUTSIDE : NO_LINE);

  const explicit = word("vinner|winner|vinnare|matchvinnare").test(s);
  const otherCategory = category !== "" && category !== "övrigt" && category !== "matchvinnare";
  if (!winnerContext(b) && !(explicit && !otherCategory)) return no(UNREADABLE);
  const name = winnerText(s, "cs2");
  const team = teamOf(name, teams);
  if (!team) return no(NO_TEAM);
  if (unexplained(s, "cs2", each(teamSpans(name, teams![team])), [], [WINNER, "2-?vägs?", CS2_WORDS])) return no(LEFTOVER);
  return found(map ? "cs2.mapwinner" : "cs2.h2h", team, null, null, period);
}

/* --------------------------------- start ---------------------------------- */

export function betMarket(b: BetText): BetRead {
  const outside = outOfScope(b);
  if (outside) return no(outside);
  const sport = BET_SPORTS[b.sport ?? ""];
  if (!sport) return no("sporten finns inte i arkivet");
  if (b.eventKind !== "match") return no("långtidsspel");

  // Samma städning som fold, men med versalerna kvar.
  let text = b.selection.replace(/[–—−]/g, "-").replace(/\s+/g, " ").trim();
  if (/ersättare|avbytare|substitute|super ?sub|byte\+/i.test(text)) return no(SUBSTITUTE);
  // Oddset sist i texten, och ett avhugget bindestreck.
  text = text.replace(/ - \d+[.,]\d*\.?$/, "").replace(/(?<=\d[.,]5) - \d+$/, "").replace(/ -$/, "").replace(/(\d+) eller (?:fler|mer)/gi, "$1+").trim();
  const joined = joinSplitLines(text);
  if (joined === null) return no(NO_LINE);
  text = joined;
  const teams = betTeams(b);
  // Svaret nej tas ur texten här. Allt annat som nekar gör att vi inte vet vad som spelades.
  const answer = text.match(FINAL_NO) ?? text.match(BARE_NO);
  if (answer) text = (text.slice(0, answer.index) + text.slice(answer.index! + answer[0].length)).trim();
  // "NO" i versaler kan vara New Orleans förkortat, och då vänds ett spel till fel sida.
  if (answer && /(?<!\p{L})NO(?!\p{L})/u.test(answer[0]) && teams && isNewOrleans(teams)) return no(UNREADABLE);
  if (hasNegation(text, teams) || (answer && word("ja|yes", "iu").test(text))) return no(UNREADABLE);
  if (sport === "nba") text = NBA_COMBOS.reduce((t, [to, pattern]) => t.replace(new RegExp(pattern.source, "giu"), to), text);
  const s = text.toLowerCase();

  const plain = withoutTeams(s, teams);
  const several = /(?<![\p{L}])(?:och|and|eller|samt|or)(?![\p{L}])|&| \+ |\/|tillsammans|bet ?builder|kombination|(?<![\p{L}])kombi(?![\p{L}])/u;
  if (b.marketCategory === "Kombination" || several.test(plain)) return no(SEVERAL);
  const fields = fold(`${b.marketCategory ?? ""} ${b.market}`);
  if (sport !== "cs2" && (PART_OF_MATCH.test(plain) || /halvlek|quarter|half/.test(fields))) return no(PART);
  if (/(?<![\d.,])\d+\.(?![\d ]*\p{L})(?!\d)/u.test(plain)) return no(NO_LINE);
  if (/(?<!\p{L})live(?!\p{L})/u.test(plain)) return no("lagt live");

  const play = sport === "football" ? football : sport === "nba" ? basketball : counterStrike;
  const read = play(text, b, teams, answer !== null);
  // Ett nej som inte vände till under eller nej har ingen läsning.
  return answer && read.ok && read.m.side !== "under" && read.m.side !== "no" ? no(UNREADABLE) : read;
}
