// Samma marknadsnamn för OddsPapis katalog, egna spel och kostnadstabellen. Egna spel läses i betMarket.ts.
// Ren modul utan node-beroenden: används även i webbläsaren.

import type { DsSport } from "./dataset/config";
import type { OpMarket } from "./oddspapi";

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
