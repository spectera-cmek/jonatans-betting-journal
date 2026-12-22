// A save whose answer got lost is tried again by the client. With the same
// saveId (used as the row's id) the second try finds the first bet instead of
// making a copy.

const SAVE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSaveId(value: unknown): string | null {
  return typeof value === "string" && SAVE_ID.test(value) ? value.toLowerCase() : null;
}

const isTaken = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

/** Creates the row, or returns the one an earlier try made. `find` must only
 *  see the user's own bets. */
export async function createOnce<T>(
  saveId: string | null,
  create: (id?: string) => Promise<T>,
  find: (id: string) => Promise<T | null>
): Promise<{ row: T; replayed: boolean }> {
  if (!saveId) return { row: await create(), replayed: false };
  try {
    return { row: await create(saveId), replayed: false };
  } catch (e) {
    const existing = isTaken(e) ? await find(saveId) : null;
    if (!existing) throw e;
    return { row: existing, replayed: true };
  }
}
