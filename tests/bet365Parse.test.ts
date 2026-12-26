import { describe, it, expect, vi } from "vitest";
import { combinedOdds, importSlips, parseSlips, slipToRecord, unknownBetTypes, type Row } from "../lib/bet365";

// Påhittade spel. x-värdena är utdragets kolumner.
const X = { date: 24, ref: 103, type: 185, selection: 235, event: 320, outcome: 409, stake: 482, payout: 535 };
const row = (cells: Partial<Record<keyof typeof X, string>>): Row => ({
  y: 0,
  cells: Object.entries(cells).map(([k, str]) => ({ x: X[k as keyof typeof X], str: str! })),
});
const start = (ref: string, type: string, n: number, stake = "100,00 kr", payout = "0,00 kr"): Row =>
  row({ date: "10/01/2026 18:00:00", ref, type, ...legCells(n), stake, payout });
const legCells = (n: number) => ({ selection: `Lag ${n} - 2.00`, event: `Lag ${n} v Motstånd ${n} (Fulltidsresultat)`, outcome: "Vinnande" });
const leg = (n: number): Row => row(legCells(n));

describe("parseSlips: kupongens typ", () => {
  it.each(["7-val", "14-val", "Trixie", "Påhittad typ"])("%s börjar en ny kupong", (type) => {
    const slips = parseSlips([
      start("AB1000000001F", "Singlar", 1, "50,00 kr", "100,00 kr"),
      start("AB1000000002F", type, 2, "1.250,00 kr", "2.500,50 kr"),
      leg(3),
      leg(4),
      start("AB1000000003F", "Dubblar", 5),
      leg(6),
    ]);
    expect(slips.map((s) => [s.ref, s.type, s.legs.length])).toEqual([
      ["AB1000000001F", "Singlar", 1],
      ["AB1000000002F", type, 3],
      ["AB1000000003F", "Dubblar", 2],
    ]);
    expect(slips[1]).toMatchObject({ stakeKr: 1250, payoutKr: 2500.5 });
  });

  it("två okända kuponger i rad blir två", () => {
    const slips = parseSlips([start("AB1000000001F", "Typ X", 1), leg(2), start("AB1000000002F", "Typ X", 3)]);
    expect(slips.map((s) => s.legs.length)).toEqual([2, 1]);
  });

  it("en kupong utan läsbar typ försvinner inte heller", () => {
    const slips = parseSlips([start("AB1000000001F", "Singlar", 1), start("AB1000000002F", "", 2)]);
    expect(slips.map((s) => s.ref)).toEqual(["AB1000000001F", "AB1000000002F"]);
    expect(unknownBetTypes(slips)).toEqual({ "(tom)": 1 });
  });

  it("ett placerat ben är ett eget ben", () => {
    const [slip] = parseSlips([start("AB1000000001F", "Trixie", 1), row({ ...legCells(2), outcome: "Placerat" }), leg(3)]);
    expect(slip.legs.map((l) => l.outcome)).toEqual(["Vinnande", "Placerat", "Vinnande"]);
    expect(combinedOdds(slip)).toBe(5);
  });

  it("insättningar, uttag och överföringar är inga spel och klistras inte på kupongen före", () => {
    const slips = parseSlips([
      start("AB1000000001F", "Singlar", 1),
      row({ date: "10/01/2026 17:00:00", ref: "1234567890", type: "Insättning", payout: "500,00 kr" }),
      row({ date: "10/01/2026 16:00:00", ref: "123456789", type: "Uttag", stake: "500,00 kr", payout: "0,00 kr" }),
      row({ selection: "Text som hör till uttaget" }),
      start("AB1000000002F", "Singlar", 2),
    ]);
    expect(slips.map((s) => [s.ref, s.legs.length])).toEqual([["AB1000000001F", 1], ["AB1000000002F", 1]]);
    expect(slips[0].legs[0].selection).toBe("Lag 1 - 2.00");
  });
});

describe("okända typer ger en varning", () => {
  const rows = [
    start("AB1000000001F", "Singlar", 1),
    start("AB1000000002F", "Typ X", 2),
    start("AB1000000003F", "Typ X", 3),
    start("AB1000000004F", "Typ Y", 4),
    start("AB1000000005F", "9-val", 5),
    start("AB1000000006F", "Trixie", 6),
  ];

  it("räknar bara typer parsern inte känner till", () => {
    expect(unknownBetTypes(parseSlips(rows))).toEqual({ "Typ X": 2, "Typ Y": 1 });
  });

  it("följer med i importens svar, även vid full återställning", async () => {
    const bet = {
      findMany: vi.fn(async () => []),
      create: vi.fn(async () => ({ id: "b1" })),
      deleteMany: vi.fn(async () => ({})),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
    };
    const tx = { bet, setting: { upsert: vi.fn(async () => ({})) } };
    const prisma = { ...tx, $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } as never;
    const pending = parseSlips(rows).map((s) => ({ ...s, legs: s.legs.map((l) => ({ ...l, outcome: "Pågående" })) }));
    const added = await importSlips(prisma, pending, { userId: "u1" });
    expect(added).toMatchObject({ added: 6, unknownTypes: { "Typ X": 2, "Typ Y": 1 } });
    const wiped = await importSlips(prisma, pending, { userId: "u1", wipe: true });
    expect(wiped.unknownTypes).toEqual({ "Typ X": 2, "Typ Y": 1 });
  });
});

describe("odds per typ", () => {
  const parse = (type: string, legs: number, payout?: string) =>
    parseSlips([start("AB1000000001F", type, 1, "100,00 kr", payout), ...Array.from({ length: legs - 1 }, (_, i) => leg(i + 2))])[0];

  it("7-val är benens produkt", () => {
    expect(combinedOdds(parse("7-val", 7))).toBe(128);
  });

  // Insatsen delas på tre dubblar och en trippel: (4 + 4 + 4 + 8) / 4.
  it("Trixie är snittet av tre dubblar och en trippel", () => {
    expect(combinedOdds(parse("Trixie", 3))).toBe(5);
  });

  it("en okänd typ gissar inget odds ur benen", () => {
    expect(combinedOdds(parse("Typ X", 3))).toBeNull();
    expect(slipToRecord(parse("Typ X", 3, "250,00 kr")).data).toMatchObject({ odds: 2.5, stakeUnits: 1, profitUnits: 1.5, outcome: "win" });
  });

  it("är en kombination, inte en singel", () => {
    for (const type of ["7-val", "Trixie", "Typ X"]) {
      expect(slipToRecord(parse(type, 3)).data).toMatchObject({ betType: "accumulator", market: "other" });
    }
  });
});
