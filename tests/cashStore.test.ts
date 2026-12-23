import { describe, expect, it, vi } from "vitest";
import { addCash, loadCash, removeCash, type CashDb } from "../lib/cashStore";

const NOW = new Date("2026-12-24T12:00:00Z");
const ID = "0b9f1a52-6f0e-4d0c-9a53-0d6a3c1f2b11";

function memory() {
  type Row = Awaited<ReturnType<CashDb["cashEntry"]["create"]>>;
  let rows: Row[] = [];
  const findBets = vi.fn(async (_args: object) => [] as never[]);
  const match = (r: Row, w: Record<string, unknown>) => Object.entries(w).every(([k, v]) => r[k as keyof Row] === v);
  const db: CashDb = {
    cashEntry: {
      findMany: async ({ where }) => rows.filter((r) => match(r, where)),
      findFirst: async ({ where }) => rows.filter((r) => match(r, where)).sort((a, b) => +a.at - +b.at)[0] ?? null,
      create: async ({ data }) => {
        const id = data.id ?? `auto-${rows.length}`;
        if (rows.some((r) => r.id === id)) throw Object.assign(new Error("dubblett"), { code: "P2002" });
        const row = { ...data, id, createdAt: NOW };
        rows.push(row);
        return row;
      },
      deleteMany: async ({ where }) => {
        const before = rows.length;
        rows = rows.filter((r) => !match(r, where));
        return { count: before - rows.length };
      },
    },
    bet: { findMany: findBets },
  };
  return { db, rows: () => rows, findBets };
}
const input = { kind: "balance", bookmaker: "coolbet", amountKr: "1000" };

describe("kassaboken i databasen", () => {
  it("sparar på den inloggade, med bolagets riktiga namn", async () => {
    const m = memory();
    await addCash(m.db, "u1", { ...input, userId: "u2" }, NOW);
    expect(m.rows()).toMatchObject([{ userId: "u1", bookmaker: "Coolbet", kind: "balance", amountKr: 1000, at: NOW }]);
  });

  it("samma sparning två gånger blir en rad", async () => {
    const m = memory();
    await addCash(m.db, "u1", { ...input, saveId: ID }, NOW);
    expect(await addCash(m.db, "u1", { ...input, saveId: ID }, NOW)).toEqual({ id: ID });
    expect(m.rows()).toHaveLength(1);
  });

  it("ett nytt försök med ändrat belopp säger ifrån i stället för att låtsas spara", async () => {
    const m = memory();
    await addCash(m.db, "u1", { ...input, saveId: ID }, NOW);
    await expect(addCash(m.db, "u1", { ...input, amountKr: 1100, saveId: ID }, NOW)).rejects.toThrow(/redan sparad/);
  });

  it("två samtidiga försök blir en rad", async () => {
    const m = memory();
    await Promise.all([1, 2].map(() => addCash(m.db, "u1", { ...input, saveId: ID }, NOW)));
    expect(m.rows()).toHaveLength(1);
  });

  it("en annan användares start spärrar inte min", async () => {
    const m = memory();
    await addCash(m.db, "u2", input, NOW);
    await addCash(m.db, "u1", { ...input, at: "2026-12-20T10:00" }, NOW);
    await expect(addCash(m.db, "u1", { ...input, kind: "deposit", at: "2026-12-19T10:00" }, NOW)).rejects.toThrow(/börjar 2026-12-20 kl. 10:00/);
  });

  it("ingen kan läsa eller ta bort andras rader", async () => {
    const m = memory();
    const { id } = await addCash(m.db, "u1", input, NOW);
    expect((await loadCash(m.db, "u2", 100, NOW)).entries).toEqual([]);
    expect(await removeCash(m.db, "u2", id)).toBe(false);
    expect(await removeCash(m.db, "u1", id)).toBe(true);
    expect(m.rows()).toEqual([]);
  });

  it("frågar efter spel för rätt användare, från första raden eller 60 dagar", async () => {
    const m = memory();
    await loadCash(m.db, "u1", 100, NOW);
    await addCash(m.db, "u1", { ...input, at: "2026-08-01T10:00" }, NOW);
    await loadCash(m.db, "u1", 100, NOW);
    const where = m.findBets.mock.calls.map(([a]) => JSON.stringify((a as { where: object }).where));
    expect(where[0]).toContain('"userId":"u1"');
    expect(where[0]).toContain('"placedAt":{"gte":"2026-10-25T12:00:00.000Z"}');
    expect(where[1]).toContain('"placedAt":{"gte":"2026-08-01T08:00:59.999Z"}');
  });

  it("utan tabellen: inget kraschar, sidan får veta det", async () => {
    const m = memory();
    m.db.cashEntry.findMany = async () => { throw Object.assign(new Error("saknas"), { code: "P2021" }); };
    expect(await loadCash(m.db, "u1", 100, NOW)).toMatchObject({ ready: false, books: [], entries: [] });
    expect(await loadCash({ bet: m.db.bet } as CashDb, "u1", 100, NOW)).toMatchObject({ ready: false });
    m.db.cashEntry.findMany = async () => { throw new Error("nere"); };
    await expect(loadCash(m.db, "u1", 100, NOW)).rejects.toThrow("nere");
  });
});
