// Samma marknadsnamn för OddsPapis katalog, egna spel och kostnadstabellen.
// Ren modul utan node-beroenden: används även i webbläsaren.
// En fel läsning skriver fel pris på ett spel, så allt tveksamt får ett skäl.

import { outOfScope } from "./betScope";
import type { DsSport } from "./dataset/config";
import type { OpMarket } from "./oddspapi";
import { teamSimilarity, teamTokens } from "./teamMatch";

export type Side = "over" | "under" | "home" | "away" | "draw" | "yes" | "no";
export type Period = "full" | "map1" | "map2" | "map3";
export interface MarketRow {
  key: string;
  sport: DsSport;
  label: string;
  /** Spelarlinjer med två sidor: en rad för över och en för under. */
  bySide: boolean;
}

const row = (sport: DsSport, name: string, label: string, bySide = false): MarketRow => ({ key: `${sport}.${name}`, sport, label, bySide });

export const MARKET_ROWS: MarketRow[] = [
  row("football", "h2h", "Matchvinnare"),
  row("football", "dnb", "Insats tillbaka"),
  row("football", "ah", "Asiatiskt handikapp"),
  row("football", "goals", "Mål"),
  row("football", "goals.team", "Lagmål"),
  row("football", "btts", "Båda lagen gör mål"),
  row("football", "corners", "Hörnor"),
  row("football", "corners.team", "Hörnor, lag"),
  row("football", "cards", "Kort"),
  row("football", "cards.team", "Kort, lag"),
  row("football", "sot.player", "Skott på mål, spelare"),
  row("football", "shots.player", "Skott, spelare"),
  row("football", "fouls.player", "Fouls, spelare"),
  row("football", "cards.player", "Kort, spelare"),
  row("football", "goals.player", "Målskytt"),
  row("football", "assists.player", "Assist, spelare"),
  row("nba", "h2h", "Matchvinnare"),
  row("nba", "handicap", "Handikapp"),
  row("nba", "total", "Total"),
  row("nba", "points.player", "Poäng", true),
  row("nba", "rebounds.player", "Returer", true),
  row("nba", "assists.player", "Assist", true),
  row("nba", "threes.player", "Trepoängare", true),
  row("nba", "pra.player", "Poäng + returer + assist", true),
  row("nba", "pr.player", "Poäng + returer", true),
  row("nba", "pa.player", "Poäng + assist", true),
  row("nba", "ra.player", "Returer + assist", true),
  row("cs2", "h2h", "Matchvinnare"),
  row("cs2", "maphandicap", "Karthandikapp"),
  row("cs2", "maps", "Antal kartor"),
  row("cs2", "mapwinner", "Kartvinnare"),
  row("cs2", "rounds", "Rundor i kartan"),
  row("cs2", "roundhandicap", "Rundhandikapp"),
  row("cs2", "kills.player", "Kills, spelare", true),
  row("cs2", "headshots.player", "Headshots, spelare", true),
];

/* ------------------------------- katalogen -------------------------------- */

export interface CatalogLine {
  row: string;
  period: Period;
  subject: "home" | "away" | "player" | null;
  /** Handikapp är alltid hemmalagets. */
  line: number | null;
  side: Side;
  /** Samma linje i två marknadstyper: högst vinner. */
  priority: number;
}

type Outcomes = "1x2" | "12" | "ou" | "yesno";
type Spec = [row: string, outcomes: Outcomes, subject?: "home" | "away"];

const FOOTBALL_TEAM: Record<string, Spec> = {
  "1x2": ["football.h2h", "1x2"],
  drawnobet: ["football.dnb", "12"],
  spreads: ["football.ah", "12"],
  totals: ["football.goals", "ou"],
  "teamtotals-team1": ["football.goals.team", "ou", "home"],
  "teamtotals-team2": ["football.goals.team", "ou", "away"],
  bothteamsscore: ["football.btts", "yesno"],
  "totals-corners": ["football.corners", "ou"],
  "teamtotals-corners-team1": ["football.corners.team", "ou", "home"],
  "teamtotals-corners-team2": ["football.corners.team", "ou", "away"],
  "totals-bookings": ["football.cards", "ou"],
  "teamtotals-bookings-team1": ["football.cards.team", "ou", "home"],
  "teamtotals-bookings-team2": ["football.cards.team", "ou", "away"],
};

const NBA_TEAM: Record<string, Spec> = {
  moneyline: ["nba.h2h", "12"],
  spreads: ["nba.handicap", "12"],
  totals: ["nba.total", "ou"],
};

// Delen efter "playertotals-" eller "players-".
const FOOTBALL_PLAYER: Record<string, string> = {
  shotsongoal: "football.sot.player",
  shots: "football.shots.player",
  foulscommitted: "football.fouls.player",
  cards: "football.cards.player",
  goals: "football.goals.player",
  anytimegoalscorer: "football.goals.player",
  assists: "football.assists.player",
};
const NBA_PLAYER: Record<string, string> = {
  points: "nba.points.player",
  rebounds: "nba.rebounds.player",
  assists: "nba.assists.player",
  "3pointers": "nba.threes.player",
  ptsassreb: "nba.pra.player",
  ptsreb: "nba.pr.player",
  ptsass: "nba.pa.player",
  assreb: "nba.ra.player",
};

/** Sidan och linjen ur utfallets namn. N+ = över N − 0,5, 0 = under 0,5. */
function propOutcome(name: string, handicap: number): { side: Side; line: number } | null {
  if (name === "Over") return { side: "over", line: handicap };
  if (name === "Under") return { side: "under", line: handicap };
  if (name === "Yes") return { side: "over", line: 0.5 };
  if (name === "No" || name === "0") return { side: "under", line: 0.5 };
  const atLeast = name.match(/^([1-9]\d*)\+$/);
  return atLeast ? { side: "over", line: Number(atLeast[1]) - 0.5 } : null;
}

const SIDES: Record<Outcomes, Record<string, Side>> = {
  "1x2": { "1": "home", X: "draw", "2": "away" },
  "12": { "1": "home", "2": "away" },
  ou: { Over: "over", Under: "under" },
  yesno: { Yes: "yes", No: "no" },
};

function teamLine(m: OpMarket, name: string, spec: Spec, period: Period): CatalogLine | null {
  const [key, outcomes, subject = null] = spec;
  const side = SIDES[outcomes][name];
  if (!side) return null;
  const hasLine = outcomes === "ou" || m.marketType.startsWith("spreads");
  return { row: key, period, subject, line: hasLine ? m.handicap : null, side, priority: 1 };
}

function playerLine(m: OpMarket, name: string, rows: Record<string, string>, period: Period): CatalogLine | null {
  const parts = m.marketType.match(/^(playertotals|players)-(.+)$/);
  const key = parts && rows[parts[2]];
  const outcome = key ? propOutcome(name, m.handicap) : null;
  if (!key || !outcome) return null;
  const priority = parts![1] === "playertotals" ? 3 : parts![2] === "anytimegoalscorer" ? 2 : 1;
  return { row: key, period, subject: "player", ...outcome, priority };
}

const MAPS: Record<string, Period> = { p1: "map1", p2: "map2", p3: "map3" };
const CS2_MATCH: Record<string, Spec> = {
  moneyline: ["cs2.h2h", "12"],
  spreads: ["cs2.maphandicap", "12"],
  totals: ["cs2.maps", "ou"],
};
const CS2_MAP: Record<string, Spec> = {
  moneyline: ["cs2.mapwinner", "12"],
  "totals-rounds": ["cs2.rounds", "ou"],
  "spreads-rounds": ["cs2.roundhandicap", "12"],
};
const CS2_PLAYER: Record<string, string> = { kills: "cs2.kills.player", headshots: "cs2.headshots.player" };

export function catalogLine(m: OpMarket, outcomeName: string): CatalogLine | null {
  if (m.sportId === 10) {
    if (m.playerProp) {
      // Fotbollens spelarmarknader räknar hela matchen under båda namnen.
      return m.period === "result" || m.period === "fulltime" ? playerLine(m, outcomeName, FOOTBALL_PLAYER, "full") : null;
    }
    const spec = m.period === "fulltime" ? FOOTBALL_TEAM[m.marketType] : undefined;
    return spec ? teamLine(m, outcomeName, spec, "full") : null;
  }
  if (m.sportId === 11) {
    // "result" räknar förlängning. "fulltime" i basket gör det inte.
    if (m.period !== "result") return null;
    if (m.playerProp) return playerLine(m, outcomeName, NBA_PLAYER, "full");
    const spec = NBA_TEAM[m.marketType];
    return spec ? teamLine(m, outcomeName, spec, "full") : null;
  }
  if (m.sportId !== 17) return null;
  const map = MAPS[m.period];
  if (m.playerProp) return map ? playerLine(m, outcomeName, CS2_PLAYER, map) : null;
  const spec = map ? CS2_MAP[m.marketType] : m.period === "result" ? CS2_MATCH[m.marketType] : undefined;
  if (!spec) return null;
  const line = teamLine(m, outcomeName, spec, map ?? "full");
  // spreads-rounds börjar inte på "spreads".
  return line && m.marketType === "spreads-rounds" ? { ...line, line: m.handicap } : line;
}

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
  /halvlek|halvtid|(?<!\p{L})half(?!way)|quarter|kvart(?!\p{L})|kvarten|quart|period|(?<!\p{N})[1-4]:[ae](?!\p{L})|(?<![\p{L}\p{N}])(?:[1-4]h|h[1-4]|q[1-4]|set|paus|inning)(?![\p{L}\p{N}])|minut/u;

// Texten före ett tal: de här orden är inte ett namn.
const FILLER = word(
  "totalt|totala|total|antal|mål|mal|goals?|hörnor|hörna|hornor|corners?|kort|cards?|skott|shots?|på|i|för|for|the|matchen|match|asiatisk|asiatiskt|asian|linje|line|" +
    "över|under|kills?|headshots?|huvudskott|rundor|rounds?|kartor|maps?|poäng|points|assists?|returer|rebounds|fulltid|gjorda|team|home|away|hemmalaget|bortalaget|minst|inkl",
  "gu",
);
// Ord som inte finns i ett spelarnamn: då är det något annat än namnet som står där.
const NOT_IN_NAME = word("med|från|före|efter|innan|i|på|och|att|utan|till|av|vinner|vinst|båda|lagen|laget|matchen|totalt|antal");

const fold = (text: string) =>
  text
    .toLowerCase()
    .replace(/[–—−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const stripWomen = (name: string) => fold(name).replace(/\((?:d|w|dam|damer|f)\)|(?<!\p{L})(?:damer|dam|women)(?!\p{L})/gu, " ").trim();

interface Teams {
  home: string;
  away: string;
}

/** Samma ordning som teamsOf i propsGrading, som drar in för mycket för webbläsaren. */
function betTeams(b: BetText): Teams | null {
  if (b.homeTeam && b.awayTeam) return { home: b.homeTeam, away: b.awayTeam };
  const at = b.event.split(/\s+@\s+/);
  if (at.length === 2) return { home: at[1], away: at[0] };
  const parts = b.event.split(/\s+(?:vs\.?|v|–|-)\s+/i);
  return parts.length === 2 ? { home: parts[0], away: parts[1] } : null;
}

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
    return { side, line, before: s.slice(0, hits[0].index) || s.slice(hits[0].index! + all.length), atLeast: false };
  }
  const min = s.match(AT_LEAST);
  if (min) {
    const nej = word("nej|no").test(s);
    return { side: nej ? "under" : "over", line: Number(min[1] ?? min[2]) - 0.5, before: s.slice(0, min.index), atLeast: true };
  }
  if (field && b.line != null) {
    return { side: field, line: b.line, before: s.replace(new RegExp(`\\(?${NUM}\\)?.*$`), ""), atLeast: false };
  }
  return null;
}

type Subject = { team: "home" | "away" } | { player: string } | { none: true };

/** Vem linjen gäller: ett lag, en spelare eller hela matchen. */
function subjectOf(before: string, s: string, teams: Teams | null): Subject {
  if (word("home team|hemmalaget").test(s)) return { team: "home" };
  if (word("away team|bortalaget").test(s)) return { team: "away" };
  const bare = before.replace(/\([^)]*\)?/g, " ").replace(/[:-]+/g, " ");
  const team = teamOf(bare, teams);
  if (team) return { team };
  const name = bare.replace(FILLER, " ").replace(/\s+/g, " ").replace(/^[ .,]+|[ .,]+$/g, "");
  if (name) {
    const stripped = teamOf(name, teams);
    return stripped ? { team: stripped } : { player: name };
  }
  // "Över 7.5 - totalt antal hörnor för Norrby Bears"
  const named = s.match(/(?<![\p{L}])(?:för|for) (.+)$/u)?.[1];
  if (named) {
    const side = teamOf(named.replace(FILLER, " "), teams);
    return side ? { team: side } : { player: named };
  }
  return { none: true };
}

/** `digits` = CS2, där namn får ha siffror. */
function validPlayer(name: string, b: BetText, digits: boolean): boolean {
  // CS2-spel på spelare står ofta som "match". Namnet i texten räcker där.
  if (b.marketScope === "team" || (b.marketScope === "match" && !digits)) return false;
  if (NOT_IN_NAME.test(name) || name.includes("§") || name.split(" ").length > 5) return false;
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
function signed(s: string, b: BetText): { value: number; before: string } | string | null {
  const hit = s.match(SIGNED);
  if (!hit) {
    // Noll skrivs utan tecken.
    const zero = b.line === 0 && /handi/i.test(b.marketCategory ?? "") ? s.match(/ 0(?:[.,]0)?$/) : null;
    return zero ? { value: 0, before: s.slice(0, zero.index) } : null;
  }
  const value = toNumber(hit[2]) * (hit[1] === "-" ? -1 : 1);
  if (b.line != null && Math.abs(b.line) !== Math.abs(value)) return MISMATCH;
  return { value, before: s.slice(0, hit.index) };
}

/** Ord runt ett lagnamn som bara säger att spelet är på vinnaren. */
const WINNER_WORDS = word(
  "resultat efter fulltid|fulltid|full tid|fulltidsresultat|matchvinnare|match ?winner|moneyline|vinst|vinner|winner|att vinna|vinn|1x2|tips? [12x]|2-?vägs?|bo[135]|matchen|match",
  "gu",
);

function winnerText(s: string): string {
  return s.replace(WINNER_WORDS, " ").replace(/[():,]|(?<=\s|^)-(?=\s|$)/g, " ").replace(/\s+/g, " ").trim();
}

/** Får ett ensamt lagnamn läsas som matchvinnare? */
function winnerContext(b: BetText): boolean {
  const category = fold(b.marketCategory ?? "");
  return category === "matchvinnare" || (b.market === "h2h" && (category === "" || category === "övrigt"));
}

/** "-0.5,-1.0" är en delad insats på två linjer: linjen är snittet. */
function joinSplitLines(s: string): string {
  return s.replace(/(?<![\p{N}.,])([+-]?\d+(?:\.\d+)?)(?: ?, ?| ?\/ ?)([+-]?\d+\.\d+)(?![\p{N}])/gu, (all, a: string, b: string) => {
    if (Math.abs(Number(a) - Number(b)) !== 0.5) return all;
    const mid = (Number(a) + Number(b)) / 2;
    return mid > 0 && /[+-]/.test(a + b) ? `+${mid}` : String(mid);
  });
}

/* -------------------------------- fotboll --------------------------------- */

type FootballStat = "sot" | "corners" | "cards" | "fouls" | "assists" | "btts" | "scorer" | "shots" | "goals";

// I den ordningen: det som hittas tas bort, så att "skott på mål" inte också blir skott och mål.
const FOOTBALL_STATS: [FootballStat, RegExp][] = [
  ["btts", word("båda lagen gör mål|både lagen gör mål|båda lagen att göra mål|btts|both teams to score", "gu")],
  ["sot", word("skott på mål|skott pa mal|skott på kassen|shots? on (?:target|goal)|sot", "gu")],
  ["assists", word("assists?|assistans\\p{L}*", "gu")],
  ["scorer", word("(?:att )?göra? mål|målskytt|to score|(?:anytime )?goalscorer", "gu")],
  ["corners", word("hörnor|hörna|hornor|corners?", "gu")],
  ["cards", word("kort|kortet|cards?|bookings?|varnad|varnas|varning", "gu")],
  ["fouls", word("fouls?|regelbrott", "gu")],
  ["shots", word("skott|shots?", "gu")],
  ["goals", word("mål|mal|goals?", "gu")],
];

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
  const extraTime = /(?:inkl\.?|med) (?:förlängning|forlangning|övertid|et(?!\p{L})|straffar)/u.test(s);
  s = s
    .replace(/målgivande passning(?:ar)?/g, "assist")
    .replace(/\((?:inkl[^)]*|opta|bet ?boost[^)]*)\)|inkl\.? (?:förlängning|forlangning|övertid|et(?!\p{L}))/gu, " ")
    .replace(/asiatisk\p{L}* (?:handikapp|handicap)|asian handicap/gu, "handikapp")
    .trim();

  if (/insats(?:en)? tillbaka|draw no bet|(?<!\p{L})dnb(?!\p{L})|pengarna tillbaka vid oavgjort|oavgjort ger pengarna tillbaka/u.test(s)) {
    const name = winnerText(s.replace(/\([^)]*\)/g, " ").replace(/insats(?:en)? tillbaka|draw no bet|(?<!\p{L})dnb(?!\p{L})|-? ?pengarna tillbaka vid oavgjort/gu, " "));
    const team = teamOf(name, teams);
    return team && !extraTime ? found("football.dnb", team, null, null) : no(team ? OUTSIDE : NO_TEAM);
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
  const asian = /asian total|asiatisk total/.test(s);
  const stat = inText ?? FOOTBALL_CATEGORY[category] ?? (asian ? "goals" : null);
  // "Kort & fouls" utan ord i texten kan vara båda.
  const vagueCards = !inText && category === "kort & fouls";

  const h = signed(s, b);
  if (typeof h === "string") return no(h);
  if (h) {
    if (inText || vagueCards || !HANDICAP_CATEGORY.test(category)) return no(OUTSIDE);
    const team = teamOf(h.before.replace(/\([^)]*\)|handikapp|handicap|(?<!\p{L})ah(?!\p{L})/gu, " "), teams);
    if (!team) return no(NO_TEAM);
    return extraTime ? no(OUTSIDE) : handicap("football.ah", team, h.value);
  }

  if (stat === "btts") {
    const yes = word("ja|yes").test(s);
    const nej = word("nej|no").test(s);
    if (yes === nej) return no(UNREADABLE);
    if (/\p{N}/u.test(withoutTeams(rest, teams))) return no(SEVERAL);
    return extraTime ? no(OUTSIDE) : found("football.btts", yes ? "yes" : "no", null, null);
  }

  const m = marker(s, b);
  if (typeof m === "string") return no(m);
  if (m) {
    if (!stat && !vagueCards) return no(UNREADABLE);
    if (stat === "goals" && !inText && m.line > MAX_UNNAMED_GOAL_LINE) return no(NO_STAT);
    const subject = subjectOf(m.before.replace(new RegExp(FOOTBALL_STATS.map(([, p]) => p.source).join("|"), "gu"), " "), s, teams);
    // "gör minst 2 mål" är målskytt, "över 1.5 mål" kan vara lag, match eller spelare.
    if ("player" in subject) {
      if (!stat) return no(UNREADABLE);
      const key = PLAYER_ROWS[stat];
      if (!key) return no(stat === "corners" ? NO_TEAM : OUTSIDE);
      return validPlayer(subject.player, b, false) ? found(key, m.side, m.line, "player") : no(NO_TEAM);
    }
    const teamStat = stat ?? (m.line < MAX_CARD_LINE ? "cards" : null);
    if (!teamStat) return no(UNREADABLE);
    const rows = TEAM_ROWS[teamStat];
    if (!rows || extraTime) return no(OUTSIDE);
    return "team" in subject ? found(rows[1], m.side, m.line, subject.team) : found(rows[0], m.side, m.line, null);
  }

  // Ja/nej-marknader för en spelare: över 0,5.
  if (inText === "scorer" || inText === "assists" || inText === "cards") {
    const name = rest
      .replace(word("ja|yes|nej|no|att|göra|få|får|blir|ett|en|gult|gula|i matchen|när som helst", "gu"), " ")
      .replace(/\([^)]*\)|[:()-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (teamOf(name, teams)) return no(OUTSIDE);
    if (!name || /\p{N}/u.test(name) || !validPlayer(name, b, false)) return no(UNREADABLE);
    return found(PLAYER_ROWS[inText]!, word("nej|no").test(s) ? "under" : "over", 0.5, "player");
  }
  if (inText) return no(NO_LINE);

  const name = winnerText(s);
  const draw = /^(?:oavgjort|draw|kryss|x)$/.test(name);
  const team = draw ? null : teamOf(name, teams);
  if (!winnerContext(b)) return no(stat || vagueCards ? NO_LINE : UNREADABLE);
  if (!draw && !team) return no(NO_TEAM);
  return extraTime ? no(OUTSIDE) : found("football.h2h", team ?? "draw", null, null);
}

/* ---------------------------------- NBA ----------------------------------- */

const PTS = "(?:poäng|poang|points?)";
const REB = "(?:returer|retur|rebounds?)";
const AST = "(?:assists?|assistanser)";
const PLUS = " ?(?:\\+|och|&|,|and) ?";
const combo = (...parts: string[]) => new RegExp(`(?<!\\p{L})${parts.join(PLUS)}(?!\\p{L})`, "gu");

// Kombinationer byts mot ett ord innan "flera val" prövas.
const NBA_COMBOS: [string, RegExp][] = [
  ["statpra", combo(PTS, REB, AST)],
  ["statpra", /(?<!\p{L})(?:pra|p ?\+ ?r ?\+ ?a)(?!\p{L})/gu],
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

function basketball(s: string, b: BetText, teams: Teams | null): BetRead {
  const category = fold(b.marketCategory ?? "");
  s = s.replace(/\((?:inkl[^)]*|moneyline|bet ?boost[^)]*)\)|inkl\.? (?:förlängning|forlangning|övertid)/gu, " ").trim();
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
    const team = teamOf(h.before.replace(/\([^)]*\)|handikapp|handicap/g, " "), teams);
    return team ? handicap("nba.handicap", team, h.value) : no(NO_TEAM);
  }

  const m = marker(s, b);
  if (typeof m === "string") return no(m);
  if (m) {
    const before = NBA_STATS.reduce((t, [, pattern]) => t.replace(pattern, " "), m.before);
    const subject = subjectOf(before, bare, teams);
    if ("team" in subject) return no(OUTSIDE);
    if ("none" in subject) {
      const total = (!inText || inText === "points") && m.line >= MIN_TOTAL && !m.atLeast;
      return total ? found("nba.total", m.side, m.line, null) : no(UNREADABLE);
    }
    const fromCategory = NBA_CATEGORY[category];
    const stat = inText ?? (fromCategory && m.line < (CATEGORY_ONLY_MAX[fromCategory] ?? Infinity) ? fromCategory : null);
    if (!stat) return no(NO_STAT);
    return validPlayer(subject.player, b, false) ? found(`nba.${stat}.player`, m.side, m.line, "player") : no(NO_TEAM);
  }
  if (inText) return no(NO_LINE);

  if (!winnerContext(b)) return no(NBA_CATEGORY[category] ? NO_LINE : UNREADABLE);
  const team = teamOf(winnerText(s), teams);
  return team ? found("nba.h2h", team, null, null) : no(NO_TEAM);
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
  const mapHandicap = /kart ?handi|match ?handi/.test(s);
  s = s
    .replace(MAP_NUMBER, " ")
    .replace(/kart ?handi(?:kapp|cap)|match ?handi(?:kapp|cap)|(?<!\p{L})bo[135](?!\p{L})/gu, " ")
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
    const team = teamOf(h.before.replace(/\([^)]*\)|handikapp|handicap/g, " ").replace(CS2_STATS[2][1], " ").replace(CS2_STATS[3][1], " "), teams);
    if (!team) return no(NO_TEAM);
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
    if ("team" in subject) return no(OUTSIDE);
    if ("player" in subject) {
      const stat = inText ?? (category === "kills" ? "kills" : null);
      if (!stat) return no(NO_STAT);
      if (stat !== "kills" && stat !== "headshots") return no(OUTSIDE);
      if (!validPlayer(subject.player, b, true)) return no(NO_TEAM);
      return map ? found(`cs2.${stat}.player`, m.side, m.line, "player", period) : no(NO_MAP);
    }
    if (inText === "kills" || inText === "headshots") return no(OUTSIDE);
    if (inText === "rounds") return map ? found("cs2.rounds", m.side, m.line, null, period) : no(OUTSIDE);
    if (!map && [2.5, 3.5, 4.5].includes(m.line)) return found("cs2.maps", m.side, m.line, null);
    if (!inText && category === "totalt" && map && m.line >= 15 && m.line <= 30) return found("cs2.rounds", m.side, m.line, null, period);
    return no(UNREADABLE);
  }
  if (inText) return no(inText === "maps" || inText === "rounds" ? OUTSIDE : NO_LINE);

  const explicit = word("vinner|winner|vinnare|matchvinnare").test(s);
  const otherCategory = category !== "" && category !== "övrigt" && category !== "matchvinnare";
  if (!winnerContext(b) && !(explicit && !otherCategory)) return no(UNREADABLE);
  const team = teamOf(winnerText(s), teams);
  if (!team) return no(NO_TEAM);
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
  s = s.replace(/ - \d+[.,]\d*\.?$/, "").replace(/ -$/, "").replace(/(\d+) eller (?:fler|mer)/g, "$1+").trim();
  s = joinSplitLines(s);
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
