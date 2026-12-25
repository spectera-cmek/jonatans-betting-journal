// Skriver rättvisa priser på sparade spel och ångrar dem. Bara de tre stängningsfälten rörs.

import { rmSync } from "node:fs";
import path from "node:path";
import { requireJson, writeJson } from "./archive";
import type { BetPrice } from "./link";

export type BetWriter = { bet: { updateMany(a: { where: object; data: object }): Promise<{ count: number }> } };

export interface WriteLog {
  at: string;
  /** Vem som skrev: Jonatan för hand, eller dagsjobbet. */
  by: "hand" | "dag";
  userId: string;
  items: { id: string; closingOdds: number; closingSource: string; oldSource: string | null }[];
  undoneAt?: string;
}

const isTime = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));

/** Kastar om loggen är trasig eller saknar något: då går det inte att veta om den gäller. */
export function readLog(file: string): WriteLog {
  const log = requireJson<Partial<WriteLog>>(file);
  const ok =
    isTime(log.at) && (log.by === "hand" || log.by === "dag") && Array.isArray(log.items) && (log.undoneAt === undefined || isTime(log.undoneAt));
  if (!ok) throw new Error(`skrivloggen går inte att tolka: ${path.basename(file)}`);
  return log as WriteLog;
}

/** Sparar loggen på disk. Utan priser finns ingen logg. */
export const logFile = (file: string) => (log: WriteLog) => (log.items.length ? writeJson(file, log) : rmSync(file, { force: true }));

/**
 * Loggen får med de rader som skrevs. `save` anropas före och efter varje skrivning:
 * avbryts körningen står allt som kan vara skrivet redan på disk.
 */
export async function writePrices(
  db: BetWriter,
  { userId, by }: Pick<WriteLog, "userId" | "by">,
  /** odds, oldSource och updatedAt: det som lästes. */
  items: ({ id: string; odds: number; oldSource: string | null; updatedAt: Date } & BetPrice)[],
  save: (log: WriteLog) => void = () => {},
): Promise<WriteLog> {
  const log: WriteLog = { at: new Date().toISOString(), by, userId, items: [] };
  for (const { id, odds, oldSource, updatedAt, closingOdds, closingCapturedAt, closingSource } of items) {
    log.items.push({ id, closingOdds, closingSource, oldSource });
    save(log);
    const { count } = await db.bet.updateMany({
      // Villkoret står i själva uppdateringen: ett spel som ändrats under körningen rörs inte.
      // updatedAt tar en rättad linje, som annars fick den gamla linjens pris.
      where: { id, userId, closingOdds: null, boosted: false, odds, closingSource: oldSource, updatedAt },
      data: { closingOdds, closingCapturedAt: new Date(closingCapturedAt), closingSource },
    });
    if (count !== 1) {
      log.items.pop();
      save(log);
    }
  }
  return log;
}

/**
 * Tar bara bort värden som fortfarande är skriptets. Ger antalet rader. Loggen märks först:
 * avbryts ångringen får dagsjobbet inte tro att skrivningen gäller. Den går att köra om.
 */
export async function undoPrices(db: BetWriter, log: WriteLog, save: (log: WriteLog) => void = () => {}): Promise<number> {
  save({ ...log, undoneAt: new Date().toISOString() });
  let undone = 0;
  for (const { id, closingOdds, closingSource, oldSource } of log.items) {
    const { count } = await db.bet.updateMany({
      where: { id, userId: log.userId, closingOdds, closingSource },
      data: { closingOdds: null, closingCapturedAt: null, closingSource: oldSource ?? null },
    });
    undone += count;
  }
  return undone;
}
