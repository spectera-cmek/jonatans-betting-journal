// Egna odds mot marknadens slutpris, per speltyp och bolag. Allt är påhittat.
import { describe, it, expect } from "vitest";
import { ownPrices, type OwnPriceBet, type PriceRow } from "../lib/ownPrice";

const NOW = Date.parse("2026-12-20T12:00:00Z");

const bet = (over: Partial<OwnPriceBet> = {}): OwnPriceBet => ({
  placedAt: new Date("2026-12-01T10:00:00.000Z"),
  eventAt: new Date("2026-12-01T18:00:00.000Z"),
  sport: "Football",
  league: null,
  event: "Norrby Bears - Söder Hawks",
  homeTeam: "Norrby Bears",
  awayTeam: "Söder Hawks",
  market: "h2h",
  marketCategory: "Matchvinnare",
  marketScope: "match",
  eventKind: "match",
  selection: "Norrby Bears",
  selectionSide: null,
  line: null,
  betType: "single",
  odds: 2.2,
  closingOdds: 2,
  closingSource: "fair:pinnacle",
  boosted: false,
  bookmaker: "Coolbet",
  stakeUnits: 1,
  outcome: "win",
  profitUnits: 1.2,
  legs: null,
  ...over,
});

const prop = (side: "Över" | "Under", over: Partial<OwnPriceBet> = {}) =>
  bet({
    sport: "Basketball",
    league: "NBA",
    market: "player_points",
    marketCategory: "Spelarpoäng",
    marketScope: "player",
    selection: `Ola Påhittsson ${side} 20.5 poäng`,
    ...over,
  });

const many = (n: number, make: (i: number) => OwnPriceBet) => Array.from({ length: n }, (_, i) => make(i));
const views = (bets: OwnPriceBet[], period = "all") => ownPrices(bets, NOW)[period];
const names = (rows: PriceRow[]) => rows.map((r) => [r.label, r.kind, r.bets]);

describe("ownPrices", () => {
  it("snitt, felmarginal, andel över slutpriset, insats och utfall", () => {
    // Hälften +10 %, hälften −10 %, sista spelet förlust på dubbel insats.
    const bets = many(20, (i) => bet({ odds: i % 2 ? 1.8 : 2.2, profitUnits: 1, ...(i === 19 ? { outcome: "loss", stakeUnits: 2, profitUnits: -2 } : {}) }));
    const [row] = views(bets).type;
    expect(row).toMatchObject({ label: "Fotboll, lag", kind: "measured", bets: 20, stakeUnits: 21, beatPct: 50 });
    expect(row.pct).toBeCloseTo(0, 6);
    expect(row.moe).toBeCloseTo((1.96 * 10 * Math.sqrt(20 / 19)) / Math.sqrt(20), 6);
    expect(row.roiPct).toBeCloseTo((17 / 21) * 100, 6);
  });

  it("ROI visas först från 20 spel", () => {
    expect(views(many(19, () => bet())).type[0].roiPct).toBeNull();
    expect(views(many(20, () => bet())).type[0].roiPct).not.toBeNull();
  });

  it("uppmätt och uppskattat får var sin rad, uppmätt först", () => {
    const bets = [...many(10, () => bet({ closingSource: "est:svenskaspel" })), ...many(10, () => bet({ odds: 1.9 }))];
    expect(names(views(bets).type)).toEqual([
      ["Fotboll, lag", "measured", 10],
      ["Fotboll, lag", "estimated", 10],
    ]);
  });

  it("bara spel med ett rättvist pris räknas", () => {
    const out = [
      bet({ boosted: true }),
      bet({ closingOdds: null, closingSource: null }),
      bet({ closingSource: "legacy" }),
      bet({ closingSource: null }),
      bet({ closingSource: "manual" }),
      bet({ closingOdds: 1 }),
      bet({ outcome: "pending", profitUnits: null }),
      bet({ betType: "accumulator" }),
    ];
    expect(views(out)).toEqual({ type: [], book: [] });
  });

  it("spelare, lag och totaler hålls isär, med sidan", () => {
    const total = (selection: string) => bet({ market: "totals", marketCategory: "Totalt mål", selection });
    const bets = [
      ...many(10, () => prop("Över", { odds: 1.8 })),
      ...many(10, () => prop("Under")),
      ...many(10, () => total("Över 2.5 mål")),
      ...many(10, () => total("Under 2.5 mål")),
    ];
    expect(views(bets).type.map((r) => r.label).sort()).toEqual(["Fotboll, total över", "Fotboll, total under", "NBA, spelare under", "NBA, spelare över"].sort());
  });

  it("bäst pris först, och små grupper samlas sist så att inget spel försvinner", () => {
    const bets = [
      ...many(10, () => prop("Över", { odds: 1.8 })),
      ...many(10, () => bet()),
      ...many(9, () => prop("Under")),
      // Går inte att läsa till en marknad, men har ett pris.
      bet({ market: "other", marketCategory: null, selection: "Något helt annat" }),
    ];
    expect(names(views(bets).type)).toEqual([
      ["Fotboll, lag", "measured", 10],
      ["NBA, spelare över", "measured", 10],
      ["Övrigt", "measured", 10],
    ]);
  });

  it("per bolag, även spel vars marknad inte går att läsa", () => {
    const bets = [
      ...many(10, () => bet({ bookmaker: "Mr Green", odds: 1.8 })),
      ...many(9, () => bet()),
      bet({ market: "other", marketCategory: null, selection: "Något helt annat" }),
      ...many(2, () => bet({ bookmaker: null })),
    ];
    expect(names(views(bets).book)).toEqual([
      ["Coolbet", "measured", 10],
      ["Mr Green", "measured", 10],
      ["Övrigt", "measured", 2],
    ]);
  });

  it("ett ensamt spel har ingen felmarginal", () => {
    expect(views([bet()]).book).toEqual([expect.objectContaining({ label: "Övrigt", bets: 1, moe: null })]);
  });

  it("perioderna räknas var för sig", () => {
    const old = many(10, () => bet({ eventAt: new Date("2026-06-01T18:00:00.000Z") }));
    const all = ownPrices([...many(10, () => bet()), ...old], NOW);
    expect(Object.keys(all)).toEqual(["all", "12m", "6m", "3m"]);
    expect(Object.values(all).map((v) => v.type[0].bets)).toEqual([20, 20, 10, 10]);
  });
});
