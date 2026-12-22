import { describe, it, expect } from "vitest";
import { betDay, dayTotals, groupByDay, type DayListBet } from "../lib/betDays";
import { dayLabel, profitTone, signedUnits, stakeFmt } from "../lib/format";

let n = 0;
const bet = (over: Partial<DayListBet> = {}): DayListBet & { id: string } => ({
  id: `b${++n}`, eventAt: "2026-12-22T17:30:00.000Z", placedAt: "2026-12-20T09:00:00.000Z",
  outcome: "win", odds: 2, stakeUnits: 1, profitUnits: 1, ...over,
});

describe("betDay", () => {
  it("är den svenska kalenderdagen, som datumfiltret och kalendern", () => {
    expect(betDay(bet({ eventAt: "2026-12-22T22:59:00.000Z" }))).toBe("2026-12-22");
    expect(betDay(bet({ eventAt: "2026-12-22T23:00:00.000Z" }))).toBe("2026-12-23");
    expect(betDay(bet({ eventAt: "2026-06-22T22:00:00.000Z" }))).toBe("2026-06-23");
  });
  it("går på när spelet lades om start saknas", () => {
    expect(betDay(bet({ eventAt: null }))).toBe("2026-12-20");
  });
});

describe("dayTotals", () => {
  it("summerar resultat och räknar öppna för sig", () => {
    const t = dayTotals([
      bet({ profitUnits: 1.7 }), bet({ outcome: "loss", profitUnits: -2 }),
      bet({ outcome: "pending", profitUnits: null, stakeUnits: 5 }),
      bet({ eventAt: "2026-12-21T17:00:00.000Z", profitUnits: 3 }),
    ]);
    expect(t.get("2026-12-22")).toMatchObject({ bets: 3, open: 1 });
    expect(t.get("2026-12-22")!.profitUnits).toBeCloseTo(-0.3);
    expect(t.get("2026-12-21")).toMatchObject({ bets: 1, open: 0, profitUnits: 3 });
  });
  it("räknar ut resultatet när inget sparat finns", () => {
    expect(dayTotals([bet({ outcome: "half_win", profitUnits: null, odds: 3, stakeUnits: 2 })]).get("2026-12-22")!.profitUnits).toBeCloseTo(2);
  });
});

describe("groupByDay", () => {
  it("behåller ordningen och delar bara vid ny dag", () => {
    const a = bet(), b = bet({ eventAt: "2026-12-22T12:00:00.000Z" }), c = bet({ eventAt: "2026-12-21T12:00:00.000Z" });
    expect(groupByDay([a, b, c]).map((g) => [g.day, g.bets.map((x) => x.id)])).toEqual([
      ["2026-12-22", [a.id, b.id]], ["2026-12-21", [c.id]],
    ]);
    expect(groupByDay([])).toEqual([]);
  });
  it("ger dagens hela summa fast bara en del av dagen visas", () => {
    const all = [bet(), bet(), bet()];
    const shown = groupByDay(all.slice(0, 1));
    expect(shown[0].bets).toHaveLength(1);
    expect(dayTotals(all).get(shown[0].day)!.bets).toBe(3);
  });
});

describe("format", () => {
  it("skriver veckodag och datum, med år bara när det inte är i år", () => {
    expect(dayLabel("2026-12-22", 2026)).toBe("tis 22 dec");
    expect(dayLabel("2025-01-01", 2026)).toBe("ons 1 jan 2025");
  });
  it("behåller insatsens andra decimal", () => {
    expect([1.25, 0.25, 2, 1.5].map(stakeFmt)).toEqual(["1,25u", "0,25u", "2,0u", "1,5u"]);
  });
  it("ger noll varken tecken eller färg", () => {
    expect([signedUnits(-0.04), profitTone(-0.04)]).toEqual(["0,0u", ""]);
    expect([signedUnits(1.7), profitTone(1.7)]).toEqual(["+1,7u", "pos"]);
    expect([signedUnits(-2), profitTone(-2)]).toEqual(["−2,0u", "neg"]);
  });
});
