// Bet builders som importerats som singlar, och kombinationer som fått första
// benets marknad: vilka rader som ska rättas, hur de skrivs och hur det ångras.
// Används av scripts/backfillBetBuilders.ts.
//
// Bara betType, marketCategory och marketScope ändras, och för kombinationer bara
// de två sista. applyChanges kontrollerar själv att odds, insats, utfall och vinst
// är orörda på hela kontot.

import type { PrismaClient } from "@prisma/client";
import { BET_BUILDER_TAGS, COMBO_TAGS, isSameMatchBuilder } from "./betTaxonomy";
import { betTypeLabel } from "./betting";

export interface Tags {
  betType: string;
  marketCategory: string | null;
  marketScope: string | null;
}
export interface BackfillRow extends Tags {
  id: string;
  legs: string | null;
}
export interface TagChange {
  id: string;
  from: Tags;
  to: Tags;
}

const TAG_KEYS = ["betType", "marketCategory", "marketScope"] as const;
const tagsOf = (r: Tags): Tags => ({ betType: r.betType, marketCategory: r.marketCategory, marketScope: r.marketScope });
const sameTags = (a: Tags, b: Tags) => TAG_KEYS.every((k) => a[k] === b[k]);

export function parseLegs(raw: string | null): { event?: string | null; selection?: string | null }[] {
  try {
    const legs: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(legs) ? legs : [];
  } catch {
    return [];
  }
}

/** Singlar med flera ben. Alla på samma match = bet builder; annars bara listade. */
export function planBackfill<T extends BackfillRow>(rows: T[]): { changes: TagChange[]; otherMatches: T[] } {
  const changes: TagChange[] = [];
  const otherMatches: T[] = [];
  for (const r of rows) {
    if (r.betType !== "single") continue;
    const legs = parseLegs(r.legs);
    if (legs.length < 2) continue;
    if (isSameMatchBuilder(legs)) changes.push({ id: r.id, from: tagsOf(r), to: { ...BET_BUILDER_TAGS } });
    else otherMatches.push(r);
  }
  return { changes, otherMatches };
}

/** Spel appen visar som Kombination men som har en annan marknad eller omfattning.
 *  Speltypen står kvar, även äldre namn som "double" och "combo". */
export function planComboBackfill(rows: BackfillRow[]): TagChange[] {
  return rows
    .filter((r) => betTypeLabel(r.betType) === "Kombination")
    .map((r) => ({ id: r.id, from: tagsOf(r), to: { betType: r.betType, ...COMBO_TAGS } }))
    .filter((c) => !sameTags(c.from, c.to));
}

/** Tillbaka till de sparade värdena, utom för spel som ändrats efter rättningen. */
export function planUndo(done: TagChange[], rows: (Tags & { id: string })[]): { changes: TagChange[]; skipped: string[] } {
  const now = new Map(rows.map((r) => [r.id, r]));
  const changes: TagChange[] = [];
  const skipped: string[] = [];
  for (const c of done) {
    const r = now.get(c.id);
    if (r && sameTags(r, c.to)) changes.push({ id: c.id, from: c.to, to: c.from });
    else skipped.push(c.id);
  }
  return { changes, skipped };
}

export const undoFile = (user: string, changes: TagChange[]) =>
  JSON.stringify({ user, createdAt: new Date().toISOString(), changes }, null, 1);

export function readUndoFile(text: string, user: string): TagChange[] {
  const file = JSON.parse(text) as { user?: string; changes?: TagChange[] };
  if (file.user !== user) throw new Error(`Filen hör till ett annat konto än ${user}.`);
  if (!Array.isArray(file.changes)) throw new Error("Filen saknar ändringar.");
  for (const c of file.changes) {
    const ok = [c.from, c.to].every((t) => t && Object.keys(t).sort().join() === [...TAG_KEYS].sort().join());
    if (!c.id || !ok) throw new Error("Filen innehåller andra fält än speltyp, marknad och omfattning.");
  }
  return file.changes;
}

/**
 * Skriver allt eller inget. Varje rad måste fortfarande ha värdena planen utgick
 * från, och odds, insats, utfall och vinst läses före och efter på hela kontot.
 */
export async function applyChanges(prisma: PrismaClient, userId: string, changes: TagChange[]): Promise<number> {
  const groups = new Map<string, TagChange[]>();
  for (const c of changes) {
    const key = JSON.stringify([tagsOf(c.from), tagsOf(c.to)]);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return prisma.$transaction(
    async (tx) => {
      const money = async () =>
        JSON.stringify(
          (
            await tx.bet.findMany({
              where: { userId },
              orderBy: { id: "asc" },
              select: { id: true, odds: true, stakeUnits: true, outcome: true, profitUnits: true, closingOdds: true },
            })
          ).map((b) => [b.id, b.odds, b.stakeUnits, b.outcome, b.profitUnits, b.closingOdds])
        );
      const before = await money();
      let n = 0;
      for (const group of groups.values()) {
        const { count } = await tx.bet.updateMany({
          where: { id: { in: group.map((c) => c.id) }, userId, ...tagsOf(group[0].from) },
          data: tagsOf(group[0].to),
        });
        n += count;
      }
      if (n !== changes.length) throw new Error(`Bara ${n} av ${changes.length} rader matchade. Inget är skrivet.`);
      if ((await money()) !== before) throw new Error("Odds, insats, utfall eller vinst ändrades. Inget är skrivet.");
      return n;
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 120_000 }
  );
}
