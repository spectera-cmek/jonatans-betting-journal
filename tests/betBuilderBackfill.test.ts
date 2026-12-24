import { describe, it, expect } from "vitest";
import {
  applyChanges, planBackfill, planComboBackfill, planUndo, readUndoFile, undoFile, type BackfillRow, type TagChange,
} from "../lib/betBuilderBackfill";

const legs = (...events: string[]) => JSON.stringify(events.map((event) => ({ event: `${event} (Skott)`, selection: "x" })));
const row = (over: Partial<BackfillRow> = {}): BackfillRow => ({
  id: "a", betType: "single", marketCategory: "Skott", marketScope: "team", legs: legs("A v B", "A v B"), ...over,
});
const tags = { betType: "betbuilder", marketCategory: "Kombination", marketScope: "match" };

describe("planBackfill", () => {
  it("tar singlar med flera ben på samma match och sparar de gamla värdena", () => {
    expect(planBackfill([row()]).changes).toEqual([
      { id: "a", from: { betType: "single", marketCategory: "Skott", marketScope: "team" }, to: tags },
    ]);
  });

  it("lämnar ett ben, inga ben, trasiga ben och andra speltyper", () => {
    const plan = planBackfill([
      row({ legs: legs("A v B") }), row({ legs: null }), row({ legs: "{trasig" }), row({ legs: '{"a":1}' }),
      row({ betType: "accumulator" }), row({ betType: "betbuilder" }),
    ]);
    expect(plan).toEqual({ changes: [], otherMatches: [] });
  });

  it("listar ben från olika matcher utan att röra dem", () => {
    const mixed = row({ legs: legs("A v B", "A v B", "C v D") });
    expect(planBackfill([mixed])).toEqual({ changes: [], otherMatches: [mixed] });
  });
});

describe("planComboBackfill", () => {
  const combo = (over: Partial<BackfillRow> = {}) =>
    row({ betType: "accumulator", marketCategory: "Assists", marketScope: "player", legs: legs("A v B", "C v D"), ...over });

  it("ger kombinationer Kombination och match, och behåller speltypen", () => {
    expect(planComboBackfill([combo()])).toEqual([
      {
        id: "a",
        from: { betType: "accumulator", marketCategory: "Assists", marketScope: "player" },
        to: { betType: "accumulator", marketCategory: "Kombination", marketScope: "match" },
      },
    ]);
  });

  it("tar även äldre speltyper som appen visar som Kombination", () => {
    const types = ["double", "parlay", "combo"];
    expect(planComboBackfill(types.map((betType) => combo({ betType }))).map((c) => c.to.betType)).toEqual(types);
  });

  it("rättar en ensam felaktig omfattning och saknade värden", () => {
    const plan = planComboBackfill([
      combo({ marketCategory: "Kombination" }), combo({ marketCategory: null, marketScope: null, legs: null }),
    ]);
    expect(plan.map((c) => [c.to.marketCategory, c.to.marketScope])).toEqual([["Kombination", "match"], ["Kombination", "match"]]);
  });

  it("lämnar rätta kombinationer, singlar och bet builders", () => {
    expect(
      planComboBackfill([combo({ marketCategory: "Kombination", marketScope: "match" }), row(), row({ betType: "betbuilder" })])
    ).toEqual([]);
  });
});

describe("planUndo", () => {
  const change: TagChange = planBackfill([row()]).changes[0];

  it("vänder ändringen", () => {
    expect(planUndo([change], [row(tags)])).toEqual({ changes: [{ id: "a", from: tags, to: change.from }], skipped: [] });
  });

  it("rör inte spel som ändrats efteråt eller tagits bort", () => {
    const gone = { ...change, id: "b" };
    expect(planUndo([change, gone], [row({ ...tags, marketCategory: "Hörnor" })])).toEqual({ changes: [], skipped: ["a", "b"] });
  });

  it("filen måste höra till rätt konto och bara innehålla de tre fälten", () => {
    const file = (over: object) => JSON.stringify({ user: "test", changes: [change], ...over });
    expect(readUndoFile(file({}), "test")).toEqual([change]);
    expect(() => readUndoFile(file({}), "annan")).toThrow(/konto/);
    expect(() => readUndoFile(file({ changes: [{ id: "a", from: { ...change.from, odds: 2 }, to: tags }] }), "test")).toThrow(/fält/);
    expect(() => readUndoFile(file({ changes: undefined }), "test")).toThrow();
  });
});

describe("applyChanges", () => {
  type Db = BackfillRow & { userId: string; odds: number; profitUnits: number; outcome: string; stakeUnits: number; closingOdds: null };
  const dbRow = (over: Partial<Db> = {}): Db => ({
    ...row(), userId: "u1", odds: 5, profitUnits: 4, outcome: "win", stakeUnits: 1, closingOdds: null, ...over,
  });
  // Minnesdatabas som rullar tillbaka när transaktionen kastar.
  function memoryDb(initial: Db[], sideEffect?: (rows: Db[]) => void) {
    let rows = structuredClone(initial);
    const bet = {
      findMany: async ({ where }: { where: { userId: string } }) => structuredClone(rows.filter((r) => r.userId === where.userId)),
      updateMany: async ({ where, data }: { where: Record<string, unknown> & { id: { in: string[] } }; data: Partial<Db> }) => {
        const { id, ...rest } = where;
        const hit = rows.filter((r) => id.in.includes(r.id) && Object.entries(rest).every(([k, v]) => r[k as keyof Db] === v));
        hit.forEach((r) => Object.assign(r, data));
        sideEffect?.(rows);
        return { count: hit.length };
      },
    };
    const prisma = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const saved = structuredClone(rows);
        try { return await fn({ bet }); } catch (e) { rows = saved; throw e; }
      },
    };
    return { prisma: prisma as never, rows: () => rows };
  }

  it("ändrar bara de tre fälten, bara på det egna kontot", async () => {
    const other = dbRow({ id: "z", userId: "u2" });
    const db = memoryDb([dbRow(), dbRow({ id: "b", marketCategory: null, marketScope: null }), other]);
    const { changes } = planBackfill(db.rows().filter((r) => r.userId === "u1"));
    expect(await applyChanges(db.prisma, "u1", changes)).toBe(2);
    expect(db.rows()).toEqual([dbRow(tags), dbRow({ id: "b", ...tags }), other]);
  });

  it("backfill och ångra ger exakt utgångsläget", async () => {
    const start = [dbRow(), dbRow({ id: "b", marketCategory: null, marketScope: null }), dbRow({ id: "c", legs: null })];
    const db = memoryDb(start);
    const { changes } = planBackfill(db.rows());
    await applyChanges(db.prisma, "u1", changes);
    expect(db.rows()).not.toEqual(start);
    await applyChanges(db.prisma, "u1", planUndo(changes, db.rows()).changes);
    expect(db.rows()).toEqual(start);
  });

  it("kombinationer: bara kategori och omfattning ändras, och ångra ger utgångsläget", async () => {
    const start = [
      dbRow({ betType: "accumulator", marketCategory: "Assists", marketScope: "player" }),
      dbRow({ id: "b", betType: "combo", marketCategory: null, marketScope: null }),
      dbRow({ id: "c" }),
    ];
    const db = memoryDb(start);
    const changes = planComboBackfill(db.rows());
    expect(await applyChanges(db.prisma, "u1", changes)).toBe(2);
    const combo = { marketCategory: "Kombination", marketScope: "match" };
    expect(db.rows()).toEqual([{ ...start[0], ...combo }, { ...start[1], ...combo }, start[2]]);
    await applyChanges(db.prisma, "u1", planUndo(readUndoFile(undoFile("test", changes), "test"), db.rows()).changes);
    expect(db.rows()).toEqual(start);
  });

  it("skriver ingenting när en rad ändrats sedan planen gjordes", async () => {
    const db = memoryDb([dbRow(), dbRow({ id: "b" })]);
    const { changes } = planBackfill(db.rows());
    db.rows()[1].marketCategory = "Hörnor";
    const before = structuredClone(db.rows());
    await expect(applyChanges(db.prisma, "u1", changes)).rejects.toThrow(/1 av 2/);
    expect(db.rows()).toEqual(before);
  });

  it("rullar tillbaka om odds, insats, utfall eller vinst rörts", async () => {
    const db = memoryDb([dbRow()], (rows) => { rows[0].profitUnits = 0; });
    await expect(applyChanges(db.prisma, "u1", planBackfill(db.rows()).changes)).rejects.toThrow(/vinst/);
    expect(db.rows()).toEqual([dbRow()]);
  });
});
