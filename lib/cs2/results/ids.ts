// Id för det som bara finns hos bo3.gg (lag, spelare, matcher och kartor som
// HLTV aldrig såg) och kopplingen mellan bo3.gg:s id och CS2-databasens.
//
// CS2-databasen är nycklad på HLTV:s id. Det molnet hittar utan HLTV-id får
// 1 000 000 000 + bo3.gg-id: positivt (sidornas Number(params.id) fungerar)
// och långt över HLTV:s id (spelare ~25 k, kartor ~246 k, matcher ~2,4 M).

import type { PrismaClient } from ".prisma/cs2-client";

export const SYNTHETIC_ID_BASE = 1_000_000_000;

export function syntheticId(bo3Id: number): number {
  return SYNTHETIC_ID_BASE + bo3Id;
}

export function isSyntheticId(id: number): boolean {
  return id >= SYNTHETIC_ID_BASE;
}

export type ExternalKind = "team" | "player" | "match" | "game" | "vrs";

const sourceOf = (kind: ExternalKind) => (kind === "vrs" ? "valve" : "bo3");

/** externalId → cs2Id för de id som redan är kopplade. */
export async function getLinks(db: Pick<PrismaClient, "cs2ExternalId">, kind: ExternalKind, externalIds: string[]): Promise<Map<string, number>> {
  if (externalIds.length === 0) return new Map();
  const rows = await db.cs2ExternalId.findMany({
    where: { source: sourceOf(kind), kind, externalId: { in: [...new Set(externalIds)] } },
    select: { externalId: true, cs2Id: true },
  });
  return new Map(rows.map((r) => [r.externalId, r.cs2Id]));
}

export async function setLink(db: Pick<PrismaClient, "cs2ExternalId">, kind: ExternalKind, externalId: string, cs2Id: number): Promise<void> {
  const source = sourceOf(kind);
  await db.cs2ExternalId.upsert({
    where: { source_kind_externalId: { source, kind, externalId } },
    create: { source, kind, externalId, cs2Id },
    update: { cs2Id },
  });
}
