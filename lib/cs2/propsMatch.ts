// Kopplar en avläst rad ur bokens skärmdump till matchens spelare och lag,
// och avgör om raden kan sparas som en linje. Rent och testat — används av
// POST /api/cs2/lines/parse-screenshot och linjepanelen.

import { nameScore, normName } from "./demo/link";

/** Marknader som kräver en spelare / ett lag ("sida 1") för att kunna sparas. */
export const PLAYER_PROP_MARKETS = new Set<string>(["kills", "headshots", "player_first_kill", "kill_duel"]);
export const TEAM_PROP_MARKETS = new Set<string>(["map_winner", "map_handicap", "match_winner", "match_handicap", "pistol", "first_kill"]);
const TOTAL_ONLY = new Set<string>(["rounds", "total_maps"]);

/** Vanliga kortnamn hos bokarna → HLTV:s namn (normaliserade). */
const TEAM_ALIASES: Record<string, string> = {
  navi: "natusvincere",
  mousesports: "mouz",
  vp: "virtuspro",
  faze: "fazeclan",
  liquid: "teamliquid",
  col: "complexity",
  // Kambi (Unibet): "1w Team" och "Made in Brazil". Utan dem fick 1win och
  // MIBR aldrig några linjer under PGL Major Singapore 2026.
  "1w": "1win",
  madeinbrazil: "mibr",
};

/** Ord som gör laget till organisationens andralag eller damlag — aldrig samma lag som A-laget. */
const VARIANTS: Array<{ kind: "akademi" | "dam"; re: RegExp }> = [
  { kind: "akademi", re: /\b(academy|acad|juniors?|jr|youth|nxt|prodigy|ares|rising|talents?)\b/gi },
  { kind: "dam", re: /\b(female|women|fe|ladies)\b/gi },
];

/** Ord som bokarna och HLTV sätter ut olika. */
const GENERIC = /\b(team|esports?|gaming|club|e-?sports|clan)\b/gi;

/** Lagnamnet utan andralagsorden, och vilken sorts lag det är ("" = A-lag). */
function splitVariant(name: string): { base: string; variant: string } {
  const plain = name.replace(GENERIC, "");
  const base = VARIANTS.reduce((s, v) => s.replace(v.re, ""), plain);
  // Heter laget bara "Ares" eller "Rising" är ordet lagets namn, inte en sort.
  if (!normName(base)) return { base: plain, variant: "" };
  const variant = VARIANTS.filter((v) => name.search(v.re) >= 0).map((v) => v.kind).join("+");
  return { base, variant };
}

/**
 * Är båda namnen A-lag, eller båda samma sorts andralag? "Natus Vincere Junior"
 * lästes 2026-12-21 in som Natus Vincere, och juniorernas kartor hamnade i
 * A-lagets rating.
 */
export function sameVariant(a: string, b: string): boolean {
  return splitVariant(a).variant === splitVariant(b).variant;
}

/** Bokens lagnamn innehåller ofta "Team", "Esports", "Gaming" som HLTV saknar (eller tvärtom). */
function teamKey(name: string): string {
  const k = normName(splitVariant(name).base);
  return TEAM_ALIASES[k] ?? k;
}

/**
 * Laget med exakt samma namn (efter Team/Gaming/Esports-rensning och alias),
 * om det är entydigt. Strängare än matchTeam: "Spirit Academy Green" är inte
 * Spirit. För att identifiera lag ur bo3.gg (lib/cs2/results), där ett fel
 * blir en sparad koppling.
 */
export function exactTeam(name: string | null | undefined, teams: Array<{ id: number; name: string }>): number | null {
  if (!name) return null;
  const key = teamKey(name);
  if (!key) return null;
  const hits = teams.filter((t) => teamKey(t.name) === key && sameVariant(name, t.name));
  return hits.length === 1 ? hits[0].id : null;
}

/** Bästa lag för ett namn ur boken, eller null om inget passar. */
export function matchTeam(name: string | null | undefined, teams: Array<{ id: number; name: string }>): number | null {
  if (!name) return null;
  const key = teamKey(name);
  let best: { id: number; score: number } | null = null;
  for (const t of teams) {
    if (!sameVariant(name, t.name)) continue;
    const k = teamKey(t.name);
    let score: number | null = key && k && key === k ? 0 : nameScore(key, k);
    if (score == null) score = nameScore(name, t.name);
    if (score != null && (!best || score < best.score)) best = { id: t.id, score };
  }
  return best?.id ?? null;
}

/**
 * Lagen för alla namn på en skärmdump. Känns bara det ena lagets namn igen
 * och ett annat namn står kvar, måste det vara motståndaren.
 */
export function matchTeams(names: Array<string | null>, teams: Array<{ id: number; name: string }>): Map<string, number> {
  const out = new Map<string, number>();
  const distinct = [...new Set(names.filter((n): n is string => !!n))];
  for (const n of distinct) {
    const id = matchTeam(n, teams);
    if (id != null) out.set(n, id);
  }
  const unknown = distinct.filter((n) => !out.has(n));
  const used = new Set(out.values());
  const free = teams.filter((t) => !used.has(t.id));
  if (unknown.length === 1 && free.length === 1 && used.size === 1) out.set(unknown[0], free[0].id);
  return out;
}

/** Bästa spelare för en nick ur boken, eller null. */
export function matchPlayer(name: string | null | undefined, players: Array<{ id: number; nickname: string }>): number | null {
  if (!name) return null;
  let best: { id: number; score: number } | null = null;
  for (const p of players) {
    const s = nameScore(name, p.nickname);
    if (s != null && (!best || s < best.score)) best = { id: p.id, score: s };
  }
  return best?.id ?? null;
}

/** Varför en rad inte kan sparas, eller null om den kan det. */
export function skipReason(row: {
  market: string;
  scope?: string;
  playerId: number | null;
  player2Id?: number | null;
  teamId: number | null;
  line: number | null;
  overOdds: number | null;
  underOdds: number | null;
}): string | null {
  if (row.market === "other") return "marknaden finns inte i modellen";
  if (PLAYER_PROP_MARKETS.has(row.market) && row.playerId == null) return "spelaren hittades inte i trupperna";
  if (row.market === "kill_duel") {
    if (row.player2Id == null) return "spelare 2 hittades inte i trupperna";
    if (row.player2Id === row.playerId) return "samma spelare på båda sidor";
    if (row.scope != null && !["map1", "map2", "map3"].includes(row.scope)) return "duellen gäller bara en karta";
  }
  if (TEAM_PROP_MARKETS.has(row.market) && row.teamId == null) return "laget kändes inte igen";
  const needsLine = row.market === "kills" || row.market === "headshots" || TOTAL_ONLY.has(row.market) || row.market.endsWith("_handicap");
  if (needsLine && row.line == null) return "linje saknas";
  if (row.overOdds == null && row.underOdds == null) return "odds saknas";
  return null;
}

