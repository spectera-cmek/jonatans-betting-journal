// Kupongens marknadsrubrik mot radnamnen. Ren modul utan node-beroenden.

/*
 * Kupongens marknadsrubrik säger vilket spel det är även när texten inte gör det:
 * "Nickade skott på mål", "1:a halvlek", hörnor med tre vägar. En rubrik som inte
 * står här ger inget pris.
 */
const TEAM = "(?:hemmalag|bortalag)";
export type BetRow =
  | `football.${"h2h" | "dnb" | "ah" | "btts" | "cards" | "cards.team" | "corners" | "corners.team" | "goals" | "goals.team"}`
  | `football.${"goals" | "assists" | "shots" | "sot" | "fouls" | "cards"}.player`
  | `nba.${"h2h" | "handicap" | "total"}`
  | `nba.${"points" | "rebounds" | "assists" | "threes" | "pra" | "pr" | "pa" | "ra"}.player`
  | `cs2.${"h2h" | "mapwinner" | "maphandicap" | "roundhandicap" | "maps" | "rounds"}`
  | `cs2.${"kills" | "headshots"}.player`;

const HEADERS: Record<BetRow, RegExp> = {
  "football.h2h": /fulltidsresultat|matchodds(?: 1-x-2)?|matchvinnare|resultat efter fulltid|vinnare av match|att vinna match/,
  "football.ah": /asian handicap|asiatiska handikapp|handikapp|match - handikapp/,
  "football.dnb": /oavgjort inget spel|draw no bet|insatsen tillbaka vid oavgjort/,
  "football.fouls.player": /spelare - (?:antal )?(?:fouls|regelbrott)/,
  "football.cards.player": /spelare - kort|spelare att varnas/,
  "football.btts": /(?:gör )?båda lagen (?:gör )?mål\??/,
  "football.cards": /(?:asian - )?(?:totalt )?(?:antal )?kort(?: - asian)?/,
  "football.cards.team": new RegExp(`antal kort - lag|${TEAM} - totalt antal kort`),
  "football.corners": /(?:asian - )?(?:totalt )?(?:antal )?hörnor(?: - asian)?/,
  "football.corners.team": new RegExp(`(?:antal )?hörnor - lag|antal hörnor för lag|${TEAM} - (?:totalt )?antal hörnor`),
  "football.goals": /(?:antal mål totalt|totalt antal mål|antal mål|mål i matchen)(?: - asian)?/,
  "football.goals.team": new RegExp(`antal mål för lag|antal mål - lag|${TEAM} - (?:totalt )?antal mål`),
  "football.goals.player": /målskytt(?: \(spelare\))?|spelare - mål/,
  "football.assists.player": /(?:spelare - )?(?:målgivande passning(?:ar)?|assists?)/,
  "football.shots.player": /(?:spelare - (?:antal )?skott|skott från spelar(?:e|en)|spelarens antal skott)/,
  "football.sot.player": /spelare - skott på mål|skott på mål (?:från|för) spelar(?:e|en)|spelarens antal skott på mål/,
  "nba.h2h": /att vinna match|matchodds|matchvinnare(?: \(2-vägs\))?/,
  "nba.handicap": /handikapp(?: \(2-vägs\))?/,
  "nba.total": /totalt(?: antal poäng)?/,
  "nba.points.player": /poäng(?: - ö\/u)?/,
  "nba.rebounds.player": /returer(?: - ö\/u)?/,
  "nba.assists.player": /assists(?: - ö\/u)?/,
  "nba.threes.player": /trepoängare(?: - ö\/u)?/,
  "nba.pra.player": /poäng, assists? och returer(?: - ö\/u)?/,
  "nba.pr.player": /poäng och returer(?: - ö\/u)?/,
  "nba.pa.player": /poäng och assists?(?: - ö\/u)?/,
  "nba.ra.player": /(?:assists och returer|returer och assists)(?: - ö\/u)?/,
  "cs2.h2h": /(?:match ?- ?)?(?:match)?vinnare(?: \(2-vägs\))?/,
  "cs2.mapwinner": /karta [123] - vinnare(?: \(2-vägs\))?/,
  "cs2.maphandicap": /match - handikapp|karthandikapp/,
  "cs2.maps": /(?:match - )?(?:totalt )?antal kartor/,
  "cs2.rounds": /(?:karta [123] - )?(?:totalt )?antal rundor/,
  "cs2.roundhandicap": /karta [123] - (?:rund)?handikapp(?: - rundor)?/,
  "cs2.kills.player": /(?:karta [123] - )?(?:spelare - )?(?:antal )?kills(?: - ö\/u)?/,
  "cs2.headshots.player": /(?:karta [123] - )?(?:spelare - )?(?:antal )?headshots(?: - ö\/u)?/,
};

/** Rubriken i kupongens enda ben, normaliserad. null när spelet inte har någon. */
export function couponHeader(legs: string | null | undefined): string | null {
  let market: unknown;
  try {
    market = (JSON.parse(legs ?? "null") as { market?: unknown }[] | null)?.[0]?.market;
  } catch {
    return null;
  }
  if (typeof market !== "string" || !market.trim()) return null;
  return market
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/\(opta\)/g, "")
    .replace(/(\d) ?- ?vägs/g, "$1-vägs")
    .replace(/\s+/g, " ")
    .trim();
}

const fits = (header: string, row: BetRow) => new RegExp(`^(?:${HEADERS[row].source})$`).test(header);

/** Raden rubriken namnger, om det bara är en av de som börjar och slutar så. */
export function headerRow(legs: string | null | undefined, prefix: string, suffix: string): BetRow | null {
  const header = couponHeader(legs);
  if (!header) return null;
  const hits = (Object.keys(HEADERS) as BetRow[]).filter((r) => r.startsWith(prefix) && r.endsWith(suffix) && fits(header, r));
  return hits.length === 1 ? hits[0] : null;
}

/** Skälet för ett boostat spel: inget pris, men det är ett riktigt spel. */
export const BOOSTED_BET = "boostat spel";

/** Skälet när rubriken säger något annat än det spelet lästes som. */
export function headerProblem(legs: string | null, row: string, period: string): string | null {
  const header = couponHeader(legs);
  if (!header) return null;
  if (/förstärkt|boost/.test(header)) return BOOSTED_BET;
  if (/ersättare/.test(header)) return "spelare eller ersättare";
  const map = header.match(/karta (\d)/);
  const wrongMap = map !== null && period !== `map${map[1]}`;
  return !wrongMap && row in HEADERS && fits(header, row as BetRow) ? null : "kupongens marknadsrubrik säger något annat";
}
