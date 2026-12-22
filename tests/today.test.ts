import { describe, it, expect } from "vitest";
import {
  bettingDay, bettingDayOf, buildDay, groupByMatch, lastBettingDay, selectDayBets, type DayBet,
} from "../lib/today";

let n = 0;
const bet = (over: Partial<DayBet> = {}): DayBet => ({
  id: `b${++n}`, event: `Lag ${n} vs Motstånd ${n}`, selection: "Över 2,5", sport: "Football",
  league: null, bookmaker: null, eventKind: "match", betType: "single", odds: 2, stakeUnits: 1,
  outcome: "pending", profitUnits: null, eventAt: "2026-12-22T17:30:00.000Z",
  placedAt: "2026-12-22T09:00:00.000Z", ...over,
});
const at = (iso: string) => Date.parse(iso);
// 16:20 svensk tid.
const NOW = at("2026-12-22T15:20:00Z");

describe("speldagen går 06 till 06 svensk tid", () => {
  it("lägger natten på kvällen före", () => {
    expect(bettingDayOf(at("2026-12-23T04:59:00Z"))).toBe("2026-12-22"); // 05:59
    expect(bettingDayOf(at("2026-12-23T05:00:00Z"))).toBe("2026-12-23"); // 06:00
    expect(bettingDay(bet({ eventAt: "2026-12-23T02:30:00.000Z" }))).toBe("2026-12-22");
  });
  it("håller gränsen de nätter klockan ställs om", () => {
    expect(bettingDayOf(at("2026-03-29T03:59:00Z"))).toBe("2026-03-28"); // 05:59 sommartid
    expect(bettingDayOf(at("2026-03-29T04:00:00Z"))).toBe("2026-03-29"); // 06:00 sommartid
    expect(bettingDayOf(at("2026-10-25T04:59:00Z"))).toBe("2026-10-24"); // 05:59 vintertid
    expect(bettingDayOf(at("2026-10-25T05:00:00Z"))).toBe("2026-10-25");
  });
  it("lägger spel utan klockslag på sitt eget datum", () => {
    expect(bettingDay(bet({ eventAt: "2026-12-22T00:00:00.000Z" }))).toBe("2026-12-22");
    expect(bettingDay(bet({ eventAt: "2026-12-21T23:00:00.000Z" }))).toBe("2026-12-22"); // svensk midnatt
  });
  it("tolkar 00:00 UTC som 01:00 för basket och hockey", () => {
    for (const sport of ["Basketball", "Basket", "Ice Hockey", "Ishockey", "Hockey"])
      expect(bettingDay(bet({ sport, eventAt: "2026-12-23T00:00:00.000Z" }))).toBe("2026-12-22");
  });
  it("tolkar svensk midnatt som en riktig start för basket och hockey", () => {
    const b = bet({ sport: "Basketball", eventAt: "2026-12-22T23:00:00.000Z" }); // 00:00
    expect(bettingDay(b)).toBe("2026-12-22");
    expect(buildDay([b], NOW).upcoming).toHaveLength(1);
  });
  it("tolkar 00:00 som enbart datum när spelet lades långt efteråt", () => {
    // Formuläret sparar bara datum: loggat 16:00 för matchen samma dag.
    const b = bet({ sport: "Basketball", eventAt: "2026-12-22T00:00:00.000Z", placedAt: "2026-12-22T15:00:00.000Z" });
    expect(bettingDay(b)).toBe("2026-12-22");
    const v = buildDay([b], NOW);
    expect(v.untimed).toHaveLength(1);
    expect(v.overdue).toHaveLength(0);
  });
  it("låter ett livespel på nattmatchen behålla sin start", () => {
    expect(bettingDay(bet({ sport: "Basketball", eventAt: "2026-12-23T00:00:00.000Z", placedAt: "2026-12-23T02:30:00.000Z" }))).toBe("2026-12-22");
  });
  it("faller tillbaka på när spelet lades om start saknas", () => {
    expect(bettingDay(bet({ eventAt: null }))).toBe("2026-12-22");
  });
});

describe("buildDay", () => {
  it("räknar resultat, lägsta och högsta möjliga", () => {
    const v = buildDay([
      bet({ outcome: "win", profitUnits: 1.7, eventAt: "2026-12-22T12:00:00.000Z" }),
      bet({ outcome: "win", profitUnits: 1.7, eventAt: "2026-12-22T13:00:00.000Z" }),
      bet({ odds: 2.1, stakeUnits: 2 }),
      bet({ odds: 1.95, stakeUnits: 1.5, eventAt: "2026-12-22T19:45:00.000Z" }),
      bet({ odds: 1.9, stakeUnits: 2, sport: "Basketball", eventAt: "2026-12-23T00:30:00.000Z" }),
    ], NOW);
    expect(v.day).toBe("2026-12-22");
    expect(v.resultUnits).toBeCloseTo(3.4);
    expect(v.floorUnits).toBeCloseTo(-2.1);
    expect(v.ceilUnits).toBeCloseTo(8.825);
    expect(v.openStakeUnits).toBeCloseTo(5.5);
    expect(v.done).toHaveLength(2);
    expect(v.upcoming.map((b) => b.odds)).toEqual([2.1, 1.95, 1.9]);
  });
  it("räknar ut resultatet när inget sparat finns, även halva utfall", () => {
    const v = buildDay([
      bet({ outcome: "half_loss", odds: 1.9, stakeUnits: 2 }),
      bet({ outcome: "push", odds: 1.9, stakeUnits: 2 }),
    ], NOW);
    expect(v.resultUnits).toBeCloseTo(-1);
    expect(v.floorUnits).toBe(v.ceilUnits);
  });
  it("vill ha rättning först tre timmar efter start", () => {
    const b = bet({ eventAt: "2026-12-22T15:20:00.000Z" });
    expect(buildDay([b], NOW).started).toHaveLength(1);
    expect(buildDay([b], NOW).overdue).toHaveLength(0);
    expect(buildDay([b], NOW + 3 * 36e5).overdue).toHaveLength(0);
    const later = buildDay([b], NOW + 3 * 36e5 + 1);
    expect(later.overdue).toHaveLength(1);
    expect(later.started).toHaveLength(1);
    expect(later.floorUnits).toBe(-1);
  });
  it("räknar inte gamla orättade spel i dagens mätare", () => {
    const v = buildDay([bet({ eventAt: "2026-12-20T17:30:00.000Z" })], NOW);
    expect(v.overdue).toHaveLength(1);
    expect(v.started).toHaveLength(0);
    expect([v.floorUnits, v.ceilUnits, v.openStakeUnits]).toEqual([0, 0, 0]);
  });
  it("låter en match från i natt ligga kvar tills den kan rättas", () => {
    const b = bet({ eventAt: "2026-12-22T04:30:00.000Z" }); // 05:30
    const early = buildDay([b], at("2026-12-22T05:10:00Z")); // 06:10
    expect(early.started).toHaveLength(1);
    expect(early.openStakeUnits).toBe(0);
    const late = buildDay([b], at("2026-12-22T07:31:00Z"));
    expect(late.started).toHaveLength(0);
    expect(late.overdue).toHaveLength(1);
  });
  it("vill ha spel utan klockslag rättade först när datumet passerat", () => {
    const b = bet({ eventAt: "2026-12-22T00:00:00.000Z" });
    const today = buildDay([b], NOW);
    expect(today.untimed).toHaveLength(1);
    expect(today.overdue).toHaveLength(0);
    expect(buildDay([b], at("2026-12-23T05:00:00Z")).overdue).toHaveLength(1);
  });
  it("visar ett spel som avgjorts före start bland de klara", () => {
    const v = buildDay([bet({ outcome: "win", profitUnits: 0.4 })], NOW);
    expect(v.done).toHaveLength(1);
    expect(v.upcoming).toHaveLength(0);
  });
  it("skiljer ut långtidsspel och senare spel, närmast först", () => {
    const v = buildDay([
      bet({ id: "lang", eventKind: "outright", eventAt: "2026-12-20T12:00:00.000Z" }),
      bet({ id: "s2", eventAt: "2026-12-27T17:00:00.000Z" }),
      bet({ id: "s1", eventAt: "2026-12-26T17:00:00.000Z" }),
    ], NOW);
    expect(v.longTerm.map((b) => b.id)).toEqual(["lang"]);
    expect(v.later.map((b) => b.id)).toEqual(["s1", "s2"]);
    expect(v.overdue).toHaveLength(0);
    expect(v.isEmpty).toBe(true);
  });
  it("räknar en kombi på dagens matcher som dagens, även när den märkts som långtidsspel", () => {
    const v = buildDay([
      bet({ id: "trippel", event: "Trippel: Arsenal / Real / Bayern", betType: "accumulator", eventKind: "outright", odds: 5 }),
      bet({ id: "helg", betType: "accumulator", eventKind: "outright", eventAt: "2026-12-26T17:00:00.000Z" }),
      bet({ id: "sasong", betType: "accumulator", eventKind: "outright", eventAt: "2027-05-31T20:00:00.000Z" }),
    ], NOW);
    expect(v.upcoming.map((b) => b.id)).toEqual(["trippel"]);
    expect(v.ceilUnits).toBeCloseTo(4);
    expect(v.later.map((b) => b.id)).toEqual(["helg"]);
    expect(v.longTerm.map((b) => b.id)).toEqual(["sasong"]);
  });
  it("klarar 61 spel utan att tappa något", () => {
    const many = Array.from({ length: 61 }, (_, i) =>
      bet({ outcome: i % 2 ? "win" : "pending", eventAt: new Date(at("2026-12-22T06:05:00Z") + i * 12e5).toISOString() }));
    const v = buildDay(many, NOW);
    expect(v.done.length + v.started.length + v.untimed.length + v.upcoming.length).toBe(61);
  });
});

describe("groupByMatch", () => {
  it("samlar spel på samma match men aldrig kombispel", () => {
    const g = groupByMatch([
      bet({ id: "a", event: "Roma vs Pisa" }), bet({ id: "b", event: "Lund vs Kalmar" }),
      bet({ id: "c", event: " roma vs pisa " }),
      bet({ id: "d", event: "Trippel", betType: "accumulator" }),
      bet({ id: "e", event: "Trippel", betType: "accumulator" }),
    ]);
    expect(g.map((x) => x.map((b) => b.id))).toEqual([["a", "c"], ["b"], ["d"], ["e"]]);
  });
});

describe("groupByMatch över flera dagar", () => {
  it("håller isär två möten mellan samma lag", () => {
    const g = groupByMatch([
      bet({ event: "Lakers - Celtics", eventAt: "2026-12-26T19:00:00.000Z" }),
      bet({ event: "Lakers - Celtics", eventAt: "2026-12-28T19:00:00.000Z" }),
    ]);
    expect(g).toHaveLength(2);
  });
});

describe("serverns urval", () => {
  const row = (over: Partial<DayBet>) => {
    const b = bet(over);
    return { ...b, eventAt: b.eventAt ? new Date(b.eventAt) : null, placedAt: new Date(b.placedAt) };
  };
  it("tar alla öppna och dagens avgjorda", () => {
    const rows = [
      row({ id: "oppen", eventAt: "2026-12-10T17:00:00.000Z" }),
      row({ id: "idag", outcome: "win", eventAt: "2026-12-22T12:00:00.000Z" }),
      row({ id: "natt", outcome: "win", eventAt: "2026-12-23T03:00:00.000Z" }),
      row({ id: "igar", outcome: "win", eventAt: "2026-12-22T03:00:00.000Z" }),
    ];
    expect(selectDayBets(rows, NOW).map((b) => b.id)).toEqual(["oppen", "idag", "natt"]);
  });
  it("hittar senaste speldagen före i dag", () => {
    const rows = [
      row({ outcome: "win", profitUnits: 1, eventAt: "2026-12-20T12:00:00.000Z" }),
      row({ outcome: "loss", profitUnits: -2, eventAt: "2026-12-21T03:00:00.000Z" }), // natten till den 21:a
      row({ outcome: "win", profitUnits: 9, eventAt: "2026-12-19T12:00:00.000Z" }),
      row({ outcome: "win", profitUnits: 9, eventAt: "2026-12-22T12:00:00.000Z" }),
    ];
    expect(lastBettingDay(rows, NOW)).toEqual({ day: "2026-12-20", bets: 2, profitUnits: -1 });
    expect(lastBettingDay([], NOW)).toBeNull();
  });
});
