import { describe, it, expect } from "vitest";
import { slipToRecord, type Leg, type Slip } from "../lib/bet365";
import { oldOdds, type StoredBet } from "../lib/bet365Missing";
import { applyOdds, oddsUndoFile, payoutCheck, planComboOdds, planOddsUndo, readOddsUndoFile, writableOdds, type OddsEdit } from "../lib/comboOdds";

// Påhittade spel.
const leg = (match: number, odds: number, outcome = "Förlorande"): Leg => ({
  selection: `Val - ${odds.toFixed(2)}`, event: `Lag ${match} v Motstånd ${match} (Marknad)`, market: "Marknad", odds, outcome,
});
const cut = (match: number): Leg => ({ ...leg(match, 2), selection: "Spelare Ett - Över 1.5 -", odds: null });
const slip = (ref: string, type: string, legs: Leg[], payoutKr = 0): Slip => ({
  date: "10/01/2026 18:00:00", ref, type, stakeKr: 100, payoutKr, legs,
});
const stored = (s: Slip, over: Partial<StoredBet> = {}): StoredBet =>
  ({ id: s.ref, ...slipToRecord(s).data, odds: oldOdds(s), ...over }) as StoredBet;

const builder = slip("A1", "Dubblar", [leg(1, 3), leg(1, 3), leg(2, 2)]);
const plain = slip("A2", "Dubblar", [leg(3, 2), leg(4, 2)]);
const unknown = slip("A3", "Dubblar", [leg(5, 2), cut(6)]);

describe("planComboOdds", () => {
  it("ger nytt odds bara där regeln ändrar något", () => {
    const slips = [builder, plain, unknown, slip("A4", "Singlar", [leg(7, 2), leg(7, 2)])];
    const plan = planComboOdds(slips, slips.map((s) => stored(s)));
    expect(plan.changes.map((c) => [c.bet.id, c.from, c.to, c.why])).toEqual([
      ["A1", 18, 6, "bygge"],
      ["A3", 2, 1.01, "okänt"],
    ]);
    expect(plan).toMatchObject({ unchanged: 1, edited: [], glued: [], open: [] });
  });

  it("en vinst med okänt odds får utbetalning delat med insats", () => {
    const won = slip("A5", "Dubblar", [leg(5, 2, "Vinnande"), cut(6)], 370);
    expect(planComboOdds([won], [stored(won)]).changes).toMatchObject([{ from: 2, to: 3.7, why: "utbetalning" }]);
  });

  it("rör inte odds som någon har ändrat", () => {
    const plan = planComboOdds([builder], [stored(builder, { odds: 5.5 })]);
    expect(plan.changes).toEqual([]);
    expect(plan.edited.map((b) => b.id)).toEqual(["A1"]);
  });

  it("räknar en rad som redan har rätt odds som klar", () => {
    expect(planComboOdds([builder], [stored(builder, { odds: 6 })])).toMatchObject({ changes: [], edited: [], unchanged: 1 });
  });

  it("rör inte rader med påklistrade ben, och inte kuponger utan rad", () => {
    const seven = slip("A6", "7-val", [leg(8, 2), leg(9, 2)]);
    const glued = { ...builder, legs: [...builder.legs, ...seven.legs] };
    const plan = planComboOdds([builder, seven, plain], [stored(glued)]);
    expect(plan.changes).toEqual([]);
    expect(plan.glued.map((b) => b.id)).toEqual(["A1"]);
  });

  it("en kupong som var öppen i utdraget får inget okänt odds: utbetalningen saknas där", () => {
    const open = slip("A7", "Dubblar", [leg(5, 2, "Pågående"), cut(6)]);
    const plan = planComboOdds([open], [stored(open, { outcome: "win" })]);
    expect(plan.changes).toEqual([]);
    expect(plan.open.map((b) => b.id)).toEqual(["A7"]);
  });
});

describe("payoutCheck", () => {
  it("jämför bara vunna kombinationer utan annullerade ben", () => {
    const won = (ref: string, payoutKr: number, last = "Vinnande") =>
      slip(ref, "Dubblar", [leg(1, 3, "Vinnande"), leg(1, 3, "Vinnande"), leg(2, 2, last)], payoutKr);
    const slips = [won("B1", 600), won("B2", 650), won("B3", 300, "Annullerat"), won("B4", 420), plain];
    expect(payoutCheck(slips, () => 6)).toEqual({ won: 3, known: 3, hits: 2, low: 0, high: 1 });
    expect(payoutCheck(slips, () => null)).toEqual({ won: 3, known: 0, hits: 0, low: 0, high: 0 });
    expect(payoutCheck(slips, () => 2)).toMatchObject({ hits: 0, low: 3 });
  });
});

describe("writableOdds", () => {
  const at = (iso: string) => ({ ...stored(builder), updatedAt: new Date(iso) });
  const plan = (iso: string) => planComboOdds([builder, unknown], [at(iso), { ...stored(unknown), updatedAt: new Date(iso) }]);
  const limit = new Date("2026-02-01T12:00:00Z");

  it("tar bara byggen: förluster utan läsbart odds skulle annars lämna oddsspannen", () => {
    expect(writableOdds(plan("2026-01-31T12:00:00Z").changes, limit)).toEqual([{ id: "A1", from: 18, to: 6 }]);
  });

  it("lämnar rader som ändrats efter tidsgränsen", () => {
    expect(writableOdds(plan("2026-02-01T12:00:00Z").changes, limit)).toEqual([]);
    expect(writableOdds(plan("2026-02-01T12:00:00Z").changes)).toHaveLength(1);
  });
});

describe("ångra", () => {
  const edit: OddsEdit = { id: "a", from: 18, to: 6 };

  it("vänder ändringen men rör inte spel som ändrats eller tagits bort", () => {
    const done = [edit, { ...edit, id: "b" }, { ...edit, id: "c" }];
    expect(planOddsUndo(done, [{ id: "a", odds: 6 }, { id: "b", odds: 7 }])).toEqual({ edits: [{ id: "a", from: 6, to: 18 }], skipped: ["b", "c"] });
  });

  it("filen måste höra till kontot och bara innehålla odds", () => {
    expect(readOddsUndoFile(oddsUndoFile("test", [edit]), "test")).toEqual([edit]);
    expect(() => readOddsUndoFile(oddsUndoFile("test", [edit]), "annan")).toThrow(/konto/);
    expect(() => readOddsUndoFile(JSON.stringify({ user: "test" }), "test")).toThrow(/ändringar/);
    for (const bad of [{ ...edit, to: "6" }, { ...edit, to: 1 }, { ...edit, id: "" }, { ...edit, outcome: "win" }]) {
      expect(() => readOddsUndoFile(JSON.stringify({ user: "test", edits: [bad] }), "test")).toThrow(/odds/);
    }
  });
});

describe("applyOdds", () => {
  type Db = { id: string; userId: string; odds: number; stakeUnits: number; outcome: string; profitUnits: number | null; closingOdds: number | null };
  const dbRow = (over: Partial<Db> = {}): Db => ({ id: "a", userId: "u1", odds: 18, stakeUnits: 1, outcome: "win", profitUnits: 5, closingOdds: null, ...over });
  // Minnesdatabas som rullar tillbaka när transaktionen kastar.
  function memoryDb(initial: Db[], sideEffect?: (rows: Db[]) => void) {
    let rows = structuredClone(initial);
    const bet = {
      findMany: async ({ where }: { where: { userId: string } }) => structuredClone(rows.filter((r) => r.userId === where.userId)),
      updateMany: async ({ where, data }: { where: { id: { in: string[] }; userId: string; odds: number }; data: Partial<Db> }) => {
        const hit = rows.filter((r) => where.id.in.includes(r.id) && r.userId === where.userId && r.odds === where.odds);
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
  const start = [dbRow(), dbRow({ id: "b", odds: 12 }), dbRow({ id: "c" }), dbRow({ id: "z", userId: "u2" })];
  const edits: OddsEdit[] = [{ id: "a", from: 18, to: 6 }, { id: "b", from: 12, to: 4 }];

  it("ändrar bara oddset på de valda raderna, och ångra ger exakt utgångsläget", async () => {
    const db = memoryDb(start);
    expect(await applyOdds(db.prisma, "u1", edits)).toBe(2);
    expect(db.rows()).toEqual([{ ...start[0], odds: 6 }, { ...start[1], odds: 4 }, start[2], start[3]]);
    await applyOdds(db.prisma, "u1", planOddsUndo(edits, db.rows()).edits);
    expect(db.rows()).toEqual(start);
  });

  it("skriver ingenting när en rad har ändrats eller hör till ett annat konto", async () => {
    for (const bad of [{ id: "c", from: 17, to: 6 }, { id: "z", from: 18, to: 6 }]) {
      const db = memoryDb(start);
      await expect(applyOdds(db.prisma, "u1", [...edits, bad])).rejects.toThrow(/2 av 3/);
      expect(db.rows()).toEqual(start);
    }
  });

  it("rullar tillbaka om något annat på kontot ändras", async () => {
    for (const touch of [(r: Db[]) => { r[2].odds = 9; }, (r: Db[]) => { r[0].profitUnits = 0; }]) {
      const db = memoryDb(start, touch);
      await expect(applyOdds(db.prisma, "u1", edits)).rejects.toThrow(/Inget är skrivet/);
      expect(db.rows()).toEqual(start);
    }
  });
});
