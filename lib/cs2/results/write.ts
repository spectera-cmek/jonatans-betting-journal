// Skriver en ResultPlan (plan.ts) till CS2-databasen i en transaktion per match.
// En karta som redan har statistik (HLTV eller en tidigare körning) skrivs
// inte om utan `force`.

import type { Prisma, PrismaClient } from ".prisma/cs2-client";
import { setLink } from "./ids";
import type { ResultPlan } from "./plan";

export async function writePlan(db: PrismaClient, plan: ResultPlan, opts: { force: boolean }): Promise<{ maps: number; skippedExisting: number }> {
  return db.$transaction(
    async (tx) => {
      for (const t of plan.created.teams) {
        await tx.cs2Team.upsert({ where: { id: t.id }, create: { id: t.id, name: t.name, slug: t.slug, tracked: false }, update: {} });
        await setLink(tx, "team", String(t.bo3TeamId), t.id);
      }
      for (const p of plan.created.players) {
        await tx.cs2Player.upsert({ where: { id: p.id }, create: { id: p.id, nickname: p.nickname, teamId: p.teamId }, update: {} });
        if (p.bo3PlayerId != null) await setLink(tx, "player", String(p.bo3PlayerId), p.id);
        // En steam-länk som redan pekar någonstans rörs inte.
        if (p.steamId) await tx.cs2SteamLink.upsert({ where: { steamId: p.steamId }, create: { steamId: p.steamId, playerId: p.id, source: "bo3" }, update: {} });
      }

      const m = plan.match;
      const data = {
        format: m.format,
        score1: m.score1,
        score2: m.score2,
        winnerId: m.winnerId,
        ...(m.eventName ? { eventName: m.eventName } : {}),
        ...(m.lineups && m.lineups.every((l) => l.players.length >= 5) ? { lineups: m.lineups as unknown as Prisma.InputJsonValue } : {}),
        ...(m.status ? { status: m.status } : {}),
      };
      await tx.cs2Match.upsert({
        where: { id: m.id },
        create: { id: m.id, startAt: m.startAt, team1Id: m.team1Id, team2Id: m.team2Id, team1Name: m.team1Name, team2Name: m.team2Name, status: m.status ?? "finished", ...data },
        // Lagen följer med när kartor skrivs: matchen kan ha skapats utan id, eller med A-lagets.
        update: plan.maps.length ? { ...data, team1Id: m.team1Id, team2Id: m.team2Id } : data,
      });
      if (m.bo3MatchId != null) await setLink(tx, "match", String(m.bo3MatchId), m.id);

      const existing = new Map(
        (await tx.cs2Map.findMany({ where: { id: { in: plan.maps.map((x) => x.id) } }, select: { id: true, statsFetchedAt: true } })).map((x) => [x.id, x])
      );
      let written = 0;
      let skippedExisting = 0;
      for (const mp of plan.maps) {
        if (existing.get(mp.id)?.statsFetchedAt && !opts.force) {
          skippedExisting++;
          continue;
        }
        const mapData = {
          matchId: m.id,
          mapNumber: mp.mapNumber,
          mapName: mp.mapName,
          playedAt: mp.playedAt,
          pickedById: null,
          team1Id: m.team1Id,
          team2Id: m.team2Id,
          team1Rounds: mp.team1Rounds,
          team2Rounds: mp.team2Rounds,
          team1StartSide: mp.team1StartSide,
          ...(mp.sides
            ? { team1CtRounds: mp.sides.team1Ct, team1TRounds: mp.sides.team1T, team2CtRounds: mp.sides.team2Ct, team2TRounds: mp.sides.team2T, otRounds: mp.sides.otRounds }
            : {}),
          ...(mp.roundHistory ? { roundHistory: mp.roundHistory as unknown as Prisma.InputJsonValue } : {}),
          winnerId: mp.winnerId,
          statsFetchedAt: new Date(),
          statsSource: mp.statsSource,
        };
        await tx.cs2Map.upsert({ where: { id: mp.id }, create: { id: mp.id, ...mapData }, update: mapData });
        if (mp.bo3GameId != null) await setLink(tx, "game", String(mp.bo3GameId), mp.id);
        await tx.cs2PlayerMap.deleteMany({ where: { mapId: mp.id } });
        if (mp.players.length > 0) {
          await tx.cs2PlayerMap.createMany({
            data: mp.players.map((p) => ({
              mapId: mp.id,
              playerId: p.playerId,
              nickname: p.nickname,
              teamId: p.teamId,
              side: "all",
              kills: p.kills,
              headshots: p.headshots,
              assists: p.assists,
              flashAssists: null,
              deaths: p.deaths,
              kast: p.kast,
              adr: p.adr,
              rating: p.rating,
              openingDiff: p.openingDiff,
            })),
            skipDuplicates: true,
          });
        }
        written++;
      }
      return { maps: written, skippedExisting };
    },
    { timeout: 60_000, maxWait: 20_000 }
  );
}
