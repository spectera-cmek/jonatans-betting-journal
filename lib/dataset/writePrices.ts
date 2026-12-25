// Skriver rättvisa priser på sparade spel och ångrar dem. Bara de tre stängningsfälten rörs.

import type { BetPrice } from "./link";

export type BetWriter = { bet: { updateMany(a: { where: object; data: object }): Promise<{ count: number }> } };

export interface WriteLog {
  at: string;
  userId: string;
  items: { id: string; closingOdds: number; closingSource: string; oldSource: string | null }[];
}

/**
 * Loggen får med de rader som skrevs. `save` anropas före och efter varje skrivning:
 * avbryts körningen står allt som kan vara skrivet redan på disk.
 */
export async function writePrices(
  db: BetWriter,
  userId: string,
  /** odds och oldSource: det som lästes. */
  items: ({ id: string; odds: number; oldSource: string | null } & BetPrice)[],
  save: (log: WriteLog) => void = () => {},
): Promise<WriteLog> {
  const log: WriteLog = { at: new Date().toISOString(), userId, items: [] };
  save(log);
  for (const { id, odds, oldSource, closingOdds, closingCapturedAt, closingSource } of items) {
    log.items.push({ id, closingOdds, closingSource, oldSource });
    save(log);
    const { count } = await db.bet.updateMany({
      // Villkoret står i själva uppdateringen: ett spel som ändrats under körningen rörs inte.
      where: { id, userId, closingOdds: null, boosted: false, odds, closingSource: oldSource },
      data: { closingOdds, closingCapturedAt: new Date(closingCapturedAt), closingSource },
    });
    if (count !== 1) {
      log.items.pop();
      save(log);
    }
  }
  return log;
}

/** Tar bara bort värden som fortfarande är skriptets. Ger antalet rader. */
export async function undoPrices(db: BetWriter, log: WriteLog): Promise<number> {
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
