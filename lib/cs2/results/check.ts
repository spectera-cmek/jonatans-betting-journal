// Parning av en Liquipedia-match med rätt bo3.gg-match, och kontrollen som en
// bo3.gg-karta måste klara innan den skrivs. Rena funktioner — se tester i
// tests/cs2Results.test.ts med de två trasiga kartorna från 2026-12-03.

import { canonicalMap } from "../maps";
import type { RoundEndReason, RoundOutcome } from "../types";
import type { Bo3MatchDetail, Bo3Round } from "./bo3";
import { mapRounds, type LpWikiMatch } from "./liquipedia";

/** bo3.gg:s rating (skala ~4–8) till HLTV:s, anpassad på 1 542 spelare-kartor. */
export const BO3_RATING_FIT = { a: -0.745, b: 0.303, measured: "2026-12-06" } as const;

export function ratingToHltv(bo3: number): number {
  return BO3_RATING_FIT.a + BO3_RATING_FIT.b * bo3;
}

const REASON: Record<string, RoundEndReason> = {
  TargetBombed: "bomb_exploded",
  BombDefused: "bomb_defused",
  TargetSaved: "time",
  CTWin: "elimination",
  TerroristsWin: "elimination",
};

/** bo3.gg:s rundor som kartans RoundOutcome, med `team1Clan` som lag 1. */
export function roundsFromBo3(rounds: Bo3Round[], team1Clan: string): RoundOutcome[] {
  return [...rounds]
    .sort((a, b) => a.round_number - b.round_number)
    .map((r) => ({
      n: r.round_number,
      winner: r.winner_clan_name === team1Clan ? "team1" : "team2",
      side: r.winner_clan_side === "CT" ? "ct" : "t",
      reason: REASON[r.end_reason] ?? "unknown",
    }));
}

function playedGames(d: Bo3MatchDetail) {
  return [...d.games].filter((g) => g.winner_clan_score != null && g.loser_clan_score != null && g.winner_clan_name && g.loser_clan_name).sort((a, b) => a.number - b.number);
}

/**
 * Den bo3.gg-match vars kartor (i ordning) och kartresultat stämmer med
 * Liquipedias. `opp1Bo3Clan` är bo3.gg-klannamnet för Liquipedias opponent1.
 * Kartor med andra klaner än matchens två (bo3.gg har ibland en annan matchs
 * karta) räknas inte; de fångas sedan av checkMap. Flera godkända → null.
 */
export function pairByMaps(lp: LpWikiMatch, candidates: Bo3MatchDetail[]): { detail: Bo3MatchDetail; opp1Bo3Clan: string; opp2Bo3Clan: string } | null {
  const want = lp.maps.map((m) => m.mapName);
  const ok: Array<{ detail: Bo3MatchDetail; opp1Bo3Clan: string; opp2Bo3Clan: string }> = [];
  for (const d of candidates) {
    const games = playedGames(d);
    if (games.length !== want.length || games.some((g, i) => canonicalMap(g.map_name) !== want[i])) continue;
    const count = new Map<string, number>();
    for (const g of games) for (const c of [g.winner_clan_name!, g.loser_clan_name!]) count.set(c, (count.get(c) ?? 0) + 1);
    const [a, b] = [...count.entries()].sort((x, y) => y[1] - x[1]).map(([c]) => c);
    if (!a || !b) continue;
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      let agree = 0;
      let contradiction = false;
      games.forEach((g, i) => {
        const r = mapRounds(lp.maps[i]);
        const clans = new Set([g.winner_clan_name, g.loser_clan_name]);
        if (!r || !clans.has(x) || !clans.has(y)) return;
        const s1 = g.winner_clan_name === x ? g.winner_clan_score : g.loser_clan_score;
        const s2 = g.winner_clan_name === x ? g.loser_clan_score : g.winner_clan_score;
        if (s1 === r.t1 && s2 === r.t2) agree++;
        else contradiction = true;
      });
      if (!contradiction && agree > 0 && agree >= games.length / 2) {
        ok.push({ detail: d, opp1Bo3Clan: x, opp2Bo3Clan: y });
        break;
      }
    }
  }
  return ok.length === 1 ? ok[0] : null;
}

export interface MapCheckInput {
  team1Rounds: number;
  team2Rounds: number;
  /** Liquipedias rundor per lag och sida (lag 1 = kartans team1), om de finns. */
  lpSides: { t1t: number | null; t1ct: number | null; t2t: number | null; t2ct: number | null } | null;
  rounds: RoundOutcome[];
  /** `known`: spelaren känns igen som en av lagets spelare (null = laget har för få kända). */
  players: Array<{ teamSide: 1 | 2; kills: number; deaths: number; known: boolean | null }>;
}

/** Varför kartan inte får skrivas, eller null. */
export function checkMap(input: MapCheckInput): string | null {
  const total = input.team1Rounds + input.team2Rounds;
  if (input.rounds.length !== total) return "rundor";
  const won1 = input.rounds.filter((r) => r.winner === "team1").length;
  if (won1 !== input.team1Rounds) return "rundor";
  const s = input.lpSides;
  if (s && s.t1t != null && s.t1ct != null && s.t2t != null && s.t2ct != null) {
    const ct1 = input.rounds.filter((r) => r.winner === "team1" && r.side === "ct").length;
    const ct2 = input.rounds.filter((r) => r.winner === "team2" && r.side === "ct").length;
    if (ct1 !== s.t1ct || won1 - ct1 !== s.t1t || ct2 !== s.t2ct || total - won1 - ct2 !== s.t2t) return "sidor";
  }
  const side = (n: 1 | 2) => input.players.filter((p) => p.teamSide === n);
  for (const n of [1, 2] as const) if (side(n).length < 5 || side(n).length > 6) return "spelare";
  for (const n of [1, 2] as const) {
    const kills = side(n).reduce((a, p) => a + p.kills, 0);
    const oppDeaths = side(n === 1 ? 2 : 1).reduce((a, p) => a + p.deaths, 0);
    // Dödsfall utan motståndarkill (bomben, självmord) gör att deaths kan
    // överstiga kills, men kills överstiger aldrig motståndarnas deaths på
    // riktig data (mätt på 406 lag-kartor 2026-12-06: +0, eller −1 … −8).
    if (kills > 5 * total + 2 || kills - oppDeaths > 1 || oppDeaths - kills > 10) return "kills";
  }
  for (const n of [1, 2] as const) {
    const judged = side(n).filter((p) => p.known !== null);
    if (judged.length >= 5 && judged.filter((p) => p.known).length < 4) return "fel lag";
  }
  return null;
}
