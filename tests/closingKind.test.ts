import { describe, it, expect } from "vitest";
import { closingBook, closingKind, closingTitle, clvText, isArchivePrice } from "../lib/closingKind";
import { computeMetrics, type BetLike } from "../lib/betting";

const b = (closingSource: string | null, odds: number, closingOdds: number | null): BetLike => ({
  odds,
  stakeUnits: 1,
  outcome: "win",
  closingSource,
  closingOdds,
});

describe("closingKind", () => {
  it("fair:* och bethero_fair är uppmätta", () => {
    expect(closingKind("fair:coolbet")).toBe("measured");
    expect(closingKind("bethero_fair")).toBe("measured");
  });
  it("est:* är uppskattade", () => {
    expect(closingKind("est:svenskaspel")).toBe("estimated");
  });
  it("allt annat, även tomt, okänt och trasigt, är äldre", () => {
    for (const s of [null, undefined, "", "legacy", "manual", "oddsportal", "nagot", "fair", "fair:", "est", "est:", "FAIR:coolbet", " fair:coolbet", "xfair:coolbet", "bethero_fair2"])
      expect(closingKind(s), String(s)).toBe("legacy");
  });
});

describe("closingBook", () => {
  it("alla sju bolag i arkivet", () => {
    const names = {
      svenskaspel: "Svenska Spel",
      coolbet: "Coolbet",
      "expekt.se": "Expekt",
      mrgreen: "Mr Green",
      nordicbet: "NordicBet",
      pinnacle: "Pinnacle",
      "unibet.se": "Unibet",
    };
    for (const [key, name] of Object.entries(names)) {
      expect(closingBook(`fair:${key}`)).toBe(name);
      expect(closingBook(`est:${key}`)).toBe(name);
    }
  });
  it("appens egna Unibet-linjer heter unibet", () => {
    expect(closingBook("est:unibet")).toBe("Unibet");
  });
  it("okända bolag och källor utan bolag ger null", () => {
    for (const s of [null, undefined, "", "legacy", "manual", "oddsportal", "bethero_fair", "fair:bet365", "fair:", "svenskaspel", "fair:toString"])
      expect(closingBook(s), String(s)).toBeNull();
  });
});

describe("isArchivePrice", () => {
  it("bara fair:* och est:*", () => {
    expect(isArchivePrice("fair:coolbet")).toBe(true);
    expect(isArchivePrice("est:coolbet")).toBe(true);
    for (const s of [null, "legacy", "manual", "oddsportal", "bethero_fair"]) expect(isArchivePrice(s)).toBe(false);
  });
});

describe("clvText", () => {
  it("uppmätt och äldre har en decimal och svenskt komma", () => {
    expect(clvText(3.14, "measured")).toBe("+3,1%");
    expect(clvText(5.4, "legacy")).toBe("+5,4%");
    expect(clvText(-2, "measured")).toBe("−2,0%");
  });
  it("uppskattat får ≈ och heltal", () => {
    expect(clvText(-18.2, "estimated")).toBe("≈ −18%");
    expect(clvText(4.6, "estimated")).toBe("≈ +5%");
    expect(clvText(-0.2, "estimated")).toBe("≈ 0%");
  });
});

describe("closingTitle", () => {
  it("visar sort, pris och bolag", () => {
    expect(closingTitle(1.9, "fair:coolbet")).toBe("Uppmätt: rättvist pris 1,90 från Coolbet");
    expect(closingTitle(2.4, "est:svenskaspel")).toBe("Uppskattat: rättvist pris 2,40 från Svenska Spel");
    expect(closingTitle(1.9, "bethero_fair")).toBe("Uppmätt: rättvist pris 1,90 från BetHero");
  });
  it("äldre säger att marginalen är kvar", () => {
    expect(closingTitle(1.8, "legacy")).toBe("Äldre, marginalen kvar: stängning 1,80");
    expect(closingTitle(1.8, null)).toBe("Äldre, marginalen kvar: stängning 1,80");
    expect(closingTitle(1.8, "oddsportal")).toBe("Äldre, marginalen kvar: stängning 1,80 från OddsPortal");
    expect(closingTitle(1.8, "manual")).toBe("Äldre, marginalen kvar: stängning 1,80, inlagd för hand");
  });
});

describe("computeMetrics — tre sorter", () => {
  const bets = [b("fair:coolbet", 2.0, 1.9), b("est:svenskaspel", 3.0, 2.0), b("legacy", 2.0, 1.0001), b(null, 2.0, 1.5)];

  it("snittet räknar bara uppmätta", () => {
    const m = computeMetrics(bets);
    expect(m.clvSampleSize).toBe(1);
    expect(m.clv.estimated.n).toBe(1);
    expect(m.clv.legacy.n).toBe(2);
    expect(m.clvBeatCount).toBe(1);
    expect(m.clvPct).toBeCloseTo((2 / 1.9 - 1) * 100);
  });
  it("varje sort har antal, snitt och antal över noll", () => {
    const m = computeMetrics([...bets, b("bethero_fair", 1.8, 2.0), b("est:coolbet", 1.5, 2.0)]);
    expect(m.clv.measured).toMatchObject({ n: 2, beat: 1 });
    expect(m.clv.estimated).toMatchObject({ n: 2, beat: 1 });
    expect(m.clv.estimated.pct).toBeCloseTo((50 - 25) / 2);
    expect(m.clvSampleSize).toBe(2);
  });
  it("utan uppmätta är snittet tomt", () => {
    const m = computeMetrics([b("est:coolbet", 2, 1.9)]);
    expect(m.clvPct).toBeNull();
    expect(m.clvSampleSize).toBe(0);
    expect(m.clv.measured).toEqual({ n: 0, pct: null, beat: 0 });
    expect(m.clv.legacy).toEqual({ n: 0, pct: null, beat: 0 });
  });
});
