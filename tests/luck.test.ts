import { describe, it, expect } from "vitest";
import { luckReport, matchKey, roundOneIn, MIN_EACH_WAY, type LuckBet } from "../lib/luck";
import { computeMetrics } from "../lib/betting";

let seq = 0;
function bet(outcome: LuckBet["outcome"], over: Partial<LuckBet> = {}): LuckBet {
  seq += 1;
  return {
    outcome,
    odds: 2,
    stakeUnits: 1,
    profitUnits: null,
    event: `Lag ${seq} - Motstånd ${seq}`,
    eventAt: "2026-11-01T18:00:00Z",
    sport: "Football",
    ...over,
  };
}

/** `wins` of `n` even-odds bets, each on a match of its own. */
function run(n: number, wins: number, over: Partial<LuckBet> = {}): LuckBet[] {
  return Array.from({ length: n }, (_, i) => bet(i < wins ? "win" : "loss", over));
}

describe("matchKey", () => {
  it("is the same however the receipt wrote the match", () => {
    const at = { eventAt: "2026-11-01T18:00:00Z" };
    const k = matchKey(bet("win", { event: "Malmö FF - AIK", ...at }));
    expect(matchKey(bet("win", { event: "Malmö FF vs AIK", ...at }))).toBe(k);
    expect(matchKey(bet("win", { event: "AIK v Malmo FF", ...at }))).toBe(k);
  });

  it("keeps two meetings of the same teams apart", () => {
    const a = bet("win", { event: "A - B", eventAt: "2026-11-01T18:00:00Z" });
    const b = bet("win", { event: "A - B", eventAt: "2026-11-08T18:00:00Z" });
    expect(matchKey(a)).not.toBe(matchKey(b));
  });

  it("goes by the Swedish day, so a late NBA game is not split in two", () => {
    // 00:30 in Stockholm, logged once from a receipt and once with a date only.
    const receipt = matchKey(bet("win", { event: "A - B", eventAt: "2026-11-01T23:30:00Z" }));
    expect(receipt).toBe("a b|2026-11-02");
    expect(matchKey(bet("win", { event: "A - B", eventAt: "2026-11-02T00:00:00Z" }))).toBe(receipt);
  });

  it("keeps a day's combos together, since they share legs", () => {
    const a = matchKey(bet("loss", { event: "Kombination (3 ben)" }));
    expect(matchKey(bet("loss", { event: "Kombination (3 ben)" }))).toBe(a);
  });

  it("falls back to placedAt and survives a missing or broken date", () => {
    expect(matchKey(bet("win", { event: "A - B", eventAt: null, placedAt: "2026-11-02T10:00:00Z" }))).toBe("a b|2026-11-02");
    expect(matchKey(bet("win", { event: "A - B", eventAt: null }))).toBe("a b|");
    expect(matchKey(bet("win", { event: "A - B", eventAt: "skräp" }))).toBe("a b|");
  });
});

describe("luckReport", () => {
  it("says nothing on too few matches", () => {
    expect(luckReport([], 15)).toBeNull();
    const n = MIN_EACH_WAY;
    expect(luckReport(run(2 * n, n), 15)).not.toBeNull();
    expect(luckReport(run(10 * n, n - 1), 15)).toBeNull();
    expect(luckReport(run(10 * n, 9 * n + 1), 15)).toBeNull();
  });

  it("counts bets on one match as one piece of evidence", () => {
    // 40 bets, but only four matches.
    const same = run(40, 30).map((b, i) => ({ ...b, event: `Match ${i % 4}` }));
    expect(luckReport(same, 15)).toBeNull();
  });

  it("gives a wider interval when wins come in clumps on the same match", () => {
    const spread = run(200, 120);
    const clumped = spread.map((b, i) => ({ ...b, event: `Match ${Math.floor(i / 4)}` }));
    const a = luckReport(spread, 15)!.overall;
    const c = luckReport(clumped, 15)!.overall;
    expect(c.roiPct).toBeCloseTo(a.roiPct, 9);
    expect(c.interval.hiPct - c.interval.loPct).toBeGreaterThan((a.interval.hiPct - a.interval.loPct) * 1.8);
  });

  it("matches the textbook interval for flat stakes at evens", () => {
    // 60 of 100 at 2.00: ROI 20 %, standard error 2·sqrt(0.6·0.4/99) = 9.85 pp.
    const r = luckReport(run(100, 60), 15)!.overall;
    expect(r.roiPct).toBeCloseTo(20, 9);
    expect(r.interval.loPct).toBeCloseTo(20 - 1.96 * 9.847, 1);
    expect(r.interval.hiPct).toBeCloseTo(20 + 1.96 * 9.847, 1);
    expect(r.interval.verdict).toBe("likely_plus");
  });

  it("uses the same ROI as the rest of the app, void stakes included", () => {
    const bets = [...run(60, 35), bet("void", { stakeUnits: 5 }), bet("push"), bet("pending", { stakeUnits: 50 })];
    expect(luckReport(bets, 15)!.overall.roiPct).toBeCloseTo(computeMetrics(bets).roiPct!, 9);
  });

  it("keeps losses stored at the 1.01 placeholder odds", () => {
    const bets = [...run(60, 35), ...run(20, 0, { odds: 1.01 })];
    expect(luckReport(bets, 15)!.overall.bets).toBe(80);
  });

  it("grades the verdict by how far the interval clears zero", () => {
    const v = (wins: number) => luckReport(run(400, wins), 15)!.overall.interval.verdict;
    expect(v(200)).toBe("unclear");
    expect(v(222)).toBe("likely_plus");
    expect(v(240)).toBe("sure_plus");
    expect(v(178)).toBe("likely_minus");
    expect(v(160)).toBe("sure_minus");
  });

  it("never says sure on a small sample, however good it looks", () => {
    // 78 % at evens: z is above 5 either side of the line.
    const v = (n: number, wins: number) => luckReport(run(n, wins), 15)!.overall.interval.verdict;
    expect(v(99, 78)).toBe("likely_plus");
    expect(v(100, 78)).toBe("sure_plus");
    expect(v(99, 21)).toBe("likely_minus");
    expect(v(100, 22)).toBe("sure_minus");
  });

  it("draws the line for sure at 99 %", () => {
    const s = (wins: number) => luckReport(run(400, wins), 15)!.overall.interval;
    expect(s(225).z).toBeLessThan(2.576);
    expect(s(225).verdict).toBe("likely_plus");
    expect(s(226).z).toBeGreaterThan(2.576);
    expect(s(226).verdict).toBe("sure_plus");
  });

  it("gives no interval when a few long-odds wins decide everything", () => {
    // 4 wins of 100 at 10.00 happens to a break-even bettor 1 time in 42.
    const long = run(100, 4, { odds: 10, sport: "Horse Racing" });
    expect(luckReport(long, 15)).toBeNull();
    const r = luckReport([...run(100, 55), ...long], 15)!;
    const horse = r.sports.find((s) => s.sport === "Horse Racing")!;
    expect(horse.roiPct).toBeCloseTo(-60, 9);
    expect(horse.interval).toBeNull();
  });

  it("groups by match inside a sport too", () => {
    const tennis = run(160, 90, { sport: "Tennis" }).map((b, i) => ({ ...b, event: `Match ${i % 20}` }));
    const s = luckReport([...run(100, 55), ...tennis], 15)!.sports.find((x) => x.sport === "Tennis")!;
    expect(s.matches).toBe(20);
    expect(s.interval).toBeNull();
  });

  it("the interval and the verdict never contradict each other", () => {
    for (let wins = 150; wins <= 250; wins += 5) {
      const s = luckReport(run(400, wins), 15)!.overall;
      const i = s.interval;
      expect(i.verdict === "unclear").toBe(i.loPct < 0 && i.hiPct > 0);
    }
  });

  it("drops the best matches, not the best bets", () => {
    const base = run(120, 60);
    const big = [1, 2, 3].map(() => bet("win", { event: "Drömmatchen", stakeUnits: 10 }));
    const r = luckReport([...base, ...big], 15)!;
    expect(r.overall.roiPct).toBeCloseTo((30 / 150) * 100, 9);
    expect(r.roiWithoutBest).toBeCloseTo(0, 9);
    // The ten best are the dream match and nine single wins.
    expect(r.roiWithoutTop10).toBeCloseTo((-9 / 111) * 100, 9);
  });

  it("skips the ten-best figure on a small sample", () => {
    expect(luckReport(run(60, 35), 15)!.roiWithoutTop10).toBeNull();
  });

  it("lists sports by size, never by result, and drops thin ones", () => {
    const bets = [
      ...run(80, 30, { sport: "Football" }),
      ...run(50, 40, { sport: "Tennis" }),
      ...run(10, 10, { sport: "MMA" }),
      ...run(45, 20, { sport: "" }),
    ];
    const r = luckReport(bets, 40)!;
    expect(r.sports.map((s) => s.sport)).toEqual(["Football", "Tennis", null]);
  });

  it("has no answer when nothing varied", () => {
    expect(luckReport(run(40, 0).map((b) => ({ ...b, outcome: "void" as const })), 15)).toBeNull();
    expect(luckReport(run(40, 0), 15)).toBeNull();
  });
});

describe("oneIn", () => {
  it("is symmetric around break-even and grows with the distance", () => {
    const near = luckReport(run(400, 205), 15)!;
    const up = luckReport(run(400, 240), 15)!;
    const down = luckReport(run(400, 160), 15)!;
    expect(up.oneIn).toBeCloseTo(down.oneIn, 3);
    expect(up.oneIn).toBeGreaterThan(near.oneIn);
    expect(luckReport(run(400, 200), 15)!.oneIn).toBeCloseTo(2, 3);
  });

  it("rounds to two figures and caps the rare end", () => {
    expect(roundOneIn(2.1)).toEqual({ value: 2, capped: false });
    expect(roundOneIn(47.3)).toEqual({ value: 47, capped: false });
    expect(roundOneIn(1698)).toEqual({ value: 1700, capped: false });
    expect(roundOneIn(9999)).toEqual({ value: 10000, capped: false });
    expect(roundOneIn(5e6)).toEqual({ value: 10000, capped: true });
  });
});
