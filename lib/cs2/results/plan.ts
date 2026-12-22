// Vad som ska skrivas för en spelad match: matchraden, kartorna (ur bo3.gg,
// eller ur Liquipedia när reserven gäller) och spelarnas scoreboard. Ren
// funktion; skrivningen sker i write.ts och upplösningen av lag/spelare i
// run.ts.

import { summarizeRounds } from "../hltv/parse";
import type { RoundOutcome, Side } from "../types";
import type { Bo3GameDetail, Bo3MatchDetail, Bo3PlayerStat } from "./bo3";
import { checkMap, ratingToHltv, roundsFromBo3 } from "./check";
import { syntheticId } from "./ids";
import { mapRounds, type LpWikiMap, type LpWikiMatch } from "./liquipedia";
import { canonicalMap } from "../maps";

export interface PlannedPlayer {
  playerId: number;
  nickname: string;
  teamId: number;
  kills: number;
  deaths: number;
  assists: number;
  headshots: number;
  adr: number | null;
  kast: number | null;
  rating: number | null;
  openingDiff: number;
}

export interface PlannedMap {
  id: number;
  /** bo3.gg:s game-id när kartan kommer därifrån — för kopplingstabellen. */
  bo3GameId: number | null;
  mapNumber: number;
  mapName: string;
  playedAt: Date;
  team1Rounds: number;
  team2Rounds: number;
  team1StartSide: Side | null;
  sides: { team1Ct: number; team1T: number; team2Ct: number; team2T: number; otRounds: number } | null;
  roundHistory: RoundOutcome[] | null;
  winnerId: number;
  statsSource: "bo3" | "liquipedia";
  players: PlannedPlayer[];
}

export interface CreatedTeam {
  id: number;
  name: string;
  slug: string | null;
  bo3TeamId: number;
}

export interface CreatedPlayer {
  id: number;
  nickname: string;
  teamId: number;
  steamId: string | null;
  bo3PlayerId: number | null;
}

export interface ResultPlan {
  match: {
    id: number;
    /** bo3.gg:s match-id, för kopplingstabellen. */
    bo3MatchId: number | null;
    team1Id: number;
    team2Id: number;
    team1Name: string;
    team2Name: string;
    format: "bo1" | "bo3" | "bo5";
    startAt: Date;
    eventName: string | null;
    score1: number;
    score2: number;
    winnerId: number | null;
    /** null = lämna som den är (en karta väntar på ett nytt försök). */
    status: "finished" | "cancelled" | null;
    lineups: Array<{ teamId: number; players: Array<{ id: number; nickname: string }> }> | null;
  };
  maps: PlannedMap[];
  skipped: Array<{ mapNumber: number; reason: string }>;
  created: { teams: CreatedTeam[]; players: CreatedPlayer[] };
}

export interface PlanInput {
  matchId: number;
  team1Id: number;
  team2Id: number;
  team1Name: string;
  team2Name: string;
  startAt: Date;
  lp: LpWikiMatch | null;
  /** Liquipedias opponent1 är databasens team2. */
  lpSwap: boolean;
  bo3: { detail: Bo3MatchDetail; team1Clan: string; team2Clan: string; games: Array<{ game: Bo3GameDetail; players: Bo3PlayerStat[] }> } | null;
  /** "<1|2>:<steamId>" → CS2-spelar-id (1 = databasens team1). */
  playerIds: Map<string, number>;
  /** Lag-id → lagets kända spelare (för kontrollen "fel lag"). */
  known: Map<number, Set<number>>;
  /** Skriv kartor som inte går att ta ur bo3.gg ur Liquipedia i stället. */
  lpFallback: boolean;
  created: { teams: CreatedTeam[]; players: CreatedPlayer[] };
}

const flip = (s: Side | null): Side | null => (s === "ct" ? "t" : s === "t" ? "ct" : null);
const round1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

/** Liquipedias karta orienterad efter databasens lag. */
function lpOriented(m: LpWikiMap, swap: boolean) {
  const r = mapRounds(m);
  if (!r) return null;
  return swap
    ? { team1Rounds: r.t2, team2Rounds: r.t1, t1t: m.t2t!, t1ct: m.t2ct!, t2t: m.t1t!, t2ct: m.t1ct!, team1StartSide: flip(m.t1FirstSide) }
    : { team1Rounds: r.t1, team2Rounds: r.t2, t1t: m.t1t!, t1ct: m.t1ct!, t2t: m.t2t!, t2ct: m.t2ct!, team1StartSide: m.t1FirstSide };
}

function fromBo3(input: PlanInput, mapNumber: number, lpMap: LpWikiMap | null, game: Bo3GameDetail, players: Bo3PlayerStat[]): PlannedMap | string {
  const bo3 = input.bo3!;
  const lpo = lpMap ? lpOriented(lpMap, input.lpSwap) : null;
  const t1Score = game.winner_clan_name === bo3.team1Clan ? game.winner_clan_score : game.loser_clan_score;
  const t2Score = game.winner_clan_name === bo3.team1Clan ? game.loser_clan_score : game.winner_clan_score;
  const team1Rounds = lpo?.team1Rounds ?? t1Score ?? 0;
  const team2Rounds = lpo?.team2Rounds ?? t2Score ?? 0;
  const rounds = roundsFromBo3(game.game_rounds ?? [], bo3.team1Clan);

  const sideOf = (p: Bo3PlayerStat): 1 | 2 | null => (p.clan_name === bo3.team1Clan ? 1 : p.clan_name === bo3.team2Clan ? 2 : null);
  const teamIdOf = (s: 1 | 2) => (s === 1 ? input.team1Id : input.team2Id);
  const resolved = players.map((p) => {
    const side = sideOf(p);
    const id = side ? input.playerIds.get(`${side}:${p.steam_profile.steam_id_64}`) : undefined;
    return { p, side, id };
  });
  const knownFor = (side: 1 | 2, id: number | undefined): boolean | null => {
    const set = input.known.get(teamIdOf(side));
    if (!set || set.size < 5) return null;
    return id != null && set.has(id);
  };
  const reason = checkMap({
    team1Rounds,
    team2Rounds,
    lpSides: lpo ? { t1t: lpo.t1t, t1ct: lpo.t1ct, t2t: lpo.t2t, t2ct: lpo.t2ct } : null,
    rounds,
    players: resolved.filter((r) => r.side != null).map((r) => ({ teamSide: r.side!, kills: r.p.kills, deaths: r.p.death, known: knownFor(r.side!, r.id) })),
  });
  if (reason) return reason;
  if (resolved.some((r) => r.side == null || r.id == null)) return "spelare";

  const sum = summarizeRounds(rounds);
  const first = rounds[0];
  const startFromRounds: Side | null = first ? (first.winner === "team1" ? first.side : flip(first.side)) : null;
  return {
    id: lpMap?.statsId ?? syntheticId(game.id),
    bo3GameId: game.id,
    mapNumber,
    mapName: lpMap?.mapName ?? canonicalMap(game.map_name) ?? game.map_name,
    playedAt: game.begin_at ? new Date(game.begin_at) : input.startAt,
    team1Rounds,
    team2Rounds,
    team1StartSide: lpo?.team1StartSide ?? startFromRounds,
    sides: { team1Ct: sum.team1Ct, team1T: sum.team1T, team2Ct: sum.team2Ct, team2T: sum.team2T, otRounds: sum.otRounds },
    roundHistory: rounds,
    winnerId: team1Rounds > team2Rounds ? input.team1Id : input.team2Id,
    statsSource: "bo3",
    players: resolved.map(({ p, side, id }) => ({
      playerId: id!,
      nickname: p.steam_profile.player?.nickname ?? p.steam_profile.nickname,
      teamId: teamIdOf(side!),
      kills: p.kills,
      deaths: p.death,
      assists: p.assists,
      headshots: p.headshots,
      adr: round1(p.adr),
      kast: p.kast == null ? null : round1(p.kast * 100),
      rating: p.player_rating == null ? null : ratingToHltv(p.player_rating),
      openingDiff: p.first_kills - p.first_death,
    })),
  };
}

function fromLiquipedia(input: PlanInput, mapNumber: number, m: LpWikiMap): PlannedMap | string {
  if (m.statsId == null) return "inget kart-id";
  const o = lpOriented(m, input.lpSwap);
  if (!o) return "rundor saknas";
  return {
    id: m.statsId,
    bo3GameId: null,
    mapNumber,
    mapName: m.mapName,
    playedAt: input.startAt,
    team1Rounds: o.team1Rounds,
    team2Rounds: o.team2Rounds,
    team1StartSide: o.team1StartSide,
    sides: { team1Ct: o.t1ct, team1T: o.t1t, team2Ct: o.t2ct, team2T: o.t2t, otRounds: Math.max(0, o.team1Rounds + o.team2Rounds - 24) },
    roundHistory: null,
    winnerId: o.team1Rounds > o.team2Rounds ? input.team1Id : input.team2Id,
    statsSource: "liquipedia",
    players: [],
  };
}

export function planMatch(input: PlanInput): ResultPlan {
  const lp = input.lp;
  const games = input.bo3?.games ?? [];
  const count = Math.max(lp?.maps.length ?? 0, lp ? 0 : games.length);
  const maps: PlannedMap[] = [];
  const skipped: ResultPlan["skipped"] = [];
  if (!lp?.walkover) {
    const fromGames = games.slice(0, count).map((g, i) => fromBo3(input, i + 1, lp?.maps[i] ?? null, g.game, g.players));
    // En enstaka karta med fel spelare är bo3.gg:s fel, och Liquipedia får fylla
    // i den. Är det fel spelare på alla kartor är det matchens lag-id som är
    // fel — då skulle reserven skriva resultatet på fel lag.
    const wrongTeam = fromGames.length > 0 && fromGames.every((p) => p === "fel lag");
    for (let i = 0; i < count; i++) {
      const lpMap = lp?.maps[i] ?? null;
      let planned: PlannedMap | string = fromGames[i] ?? "saknas hos bo3.gg";
      if (typeof planned === "string" && input.lpFallback && lpMap && !wrongTeam) {
        const alt = fromLiquipedia(input, i + 1, lpMap);
        if (typeof alt !== "string") planned = alt;
      }
      if (typeof planned === "string") skipped.push({ mapNumber: i + 1, reason: planned });
      else maps.push(planned);
    }
  }

  // Serieresultatet räknas på alla spelade kartor, även de som väntar.
  const results: Array<{ t1: number; t2: number }> = [];
  for (let i = 0; i < count; i++) {
    const lpo = lp?.maps[i] ? lpOriented(lp.maps[i], input.lpSwap) : null;
    const planned = maps.find((m) => m.mapNumber === i + 1);
    if (lpo) results.push({ t1: lpo.team1Rounds, t2: lpo.team2Rounds });
    else if (planned) results.push({ t1: planned.team1Rounds, t2: planned.team2Rounds });
  }
  const bestOf = lp?.bestOf ?? input.bo3?.detail.bo_type ?? count;
  const format = (bestOf === 1 ? "bo1" : bestOf === 5 ? "bo5" : "bo3") as ResultPlan["match"]["format"];
  let score1 = results.filter((r) => r.t1 > r.t2).length;
  let score2 = results.filter((r) => r.t2 > r.t1).length;
  if (format === "bo1" && results.length === 1) {
    score1 = results[0].t1;
    score2 = results[0].t2;
  }
  const winnerId = score1 > score2 ? input.team1Id : score2 > score1 ? input.team2Id : null;

  const withPlayers = maps.find((m) => m.players.length >= 10);
  const lineups = withPlayers
    ? [input.team1Id, input.team2Id].map((teamId) => ({ teamId, players: withPlayers.players.filter((p) => p.teamId === teamId).map((p) => ({ id: p.playerId, nickname: p.nickname })) }))
    : null;

  return {
    match: {
      id: input.matchId,
      bo3MatchId: input.bo3?.detail.id ?? null,
      team1Id: input.team1Id,
      team2Id: input.team2Id,
      team1Name: input.team1Name,
      team2Name: input.team2Name,
      format,
      startAt: input.startAt,
      eventName: input.bo3?.detail.tournament?.name ?? null,
      score1,
      score2,
      winnerId,
      status: lp?.walkover ? "cancelled" : skipped.length === 0 && maps.length > 0 ? "finished" : null,
      lineups,
    },
    maps,
    skipped,
    created: input.created,
  };
}
