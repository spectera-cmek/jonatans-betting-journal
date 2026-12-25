import { describe, it, expect } from "vitest";
import {
  closingBook,
  closingDraft,
  closingKind,
  closingLine,
  closingPayload,
  closingTitle,
  clvTone,
  clvText,
  emptiedByHand,
  isArchivePrice,
  previewSource,
  protectsPrice,
} from "../lib/closingKind";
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
  it("noll efter avrundning har inget tecken", () => {
    for (const pct of [-0.04, 0, 0.04]) {
      expect(clvText(pct, "measured")).toBe("0,0%");
      expect(clvText(pct, "legacy")).toBe("0,0%");
    }
    expect(clvText(-0.06, "measured")).toBe("−0,1%");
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
  });
  it("ett pris inlagt för hand heter För hand", () => {
    expect(closingTitle(1.85, "manual")).toBe("För hand: stängning 1,85");
  });
});

describe("closingLine", () => {
  it("sort, pris och bolag på en rad", () => {
    expect(closingLine(1.9, "fair:coolbet")).toBe("Uppmätt · 1,90 · Coolbet");
    expect(closingLine(2.93, "est:svenskaspel")).toBe("Uppskattat · 2,93 · Svenska Spel");
    expect(closingLine(1.9, "bethero_fair")).toBe("Uppmätt · 1,90 · BetHero");
    expect(closingLine(1.9, "fair:okänt")).toBe("Uppmätt · 1,90");
    expect(closingLine(1.8, "legacy")).toBe("Äldre · 1,80");
    expect(closingLine(1.8, "oddsportal")).toBe("Äldre · 1,80");
    expect(closingLine(1.8, null)).toBe("Äldre · 1,80");
    expect(closingLine(1.85, "manual")).toBe("För hand · 1,85");
  });
});

describe("protectsPrice", () => {
  it("skyddar bara ett rättvist eller uppskattat pris som finns", () => {
    for (const s of ["fair:coolbet", "est:coolbet", "bethero_fair"]) {
      expect(protectsPrice(1.9, s)).toBe(true);
      expect(protectsPrice(null, s)).toBe(false);
    }
    for (const s of [null, "legacy", "manual", "oddsportal"]) expect(protectsPrice(1.9, s)).toBe(false);
  });
});

describe("emptiedByHand", () => {
  it("tomt pris med källan manual", () => {
    expect(emptiedByHand({ closingOdds: null, closingSource: "manual" })).toBe(true);
    expect(emptiedByHand({ closingOdds: 1.9, closingSource: "manual" })).toBe(false);
    expect(emptiedByHand({ closingOdds: null, closingSource: null })).toBe(false);
  });
});

describe("previewSource", () => {
  it("samma tal behåller källan, oavsett hur det skrivs", () => {
    for (const typed of ["1.9", "1.90", "1.900"]) expect(previewSource(typed, "1.9", "fair:coolbet")).toBe("fair:coolbet");
  });
  it("ändrat pris eller nytt spel blir manual", () => {
    expect(previewSource("2.0", "1.9", "fair:coolbet")).toBe("manual");
    expect(previewSource("1.9", "", undefined)).toBe("manual");
  });
});

describe("closingDraft — CLV-cellens fält", () => {
  it("tomt fält tömmer priset, komma går bra", () => {
    expect(closingDraft(" ", false)).toEqual({ value: null });
    expect(closingDraft("1,9", false)).toEqual({ value: 1.9 });
  });
  it("ogiltigt värde avbryter i stället för att tömma", () => {
    // type=number ger tom text och badInput för "1,,9".
    expect(closingDraft("", true)).toBeNull();
    for (const text of ["1", "0", "-2", "x"]) expect(closingDraft(text, false)).toBeNull();
  });
});

describe("computeMetrics — boost", () => {
  it("räknas aldrig som CLV, inte ens när anroparen skickar priset", () => {
    const m = computeMetrics([{ ...b("fair:coolbet", 5, 2), boosted: true }, { ...b("legacy", 3, 2), boosted: true }]);
    expect([m.clv.measured.n, m.clv.estimated.n, m.clv.legacy.n]).toEqual([0, 0, 0]);
    expect(m.totalBets).toBe(2);
    expect(m.settledBets).toBe(2);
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

describe("clvTone", () => {
  it("det som visas som noll är inte rött", () => {
    expect(clvTone(-0.04, "measured")).toBe("pos");
    expect(clvTone(-0.4, "estimated")).toBe("pos");
  });
  it("annars följer färgen tecknet, äldre är grå", () => {
    expect(clvTone(-0.06, "measured")).toBe("neg");
    expect(clvTone(-1, "estimated")).toBe("neg");
    expect(clvTone(2, "measured")).toBe("pos");
    expect(clvTone(2, "legacy")).toBe("is-legacy");
  });
});

describe("closingPayload", () => {
  it("skräp i rutan: fältet skickas inte, resten gör det", () => {
    expect(closingPayload({ closingOdds: null, odds: "2" }, "", true)).toEqual({ odds: "2" });
  });
  it("tömd eller ifylld ruta skickas som den är", () => {
    expect(closingPayload({ closingOdds: null }, "", false)).toEqual({ closingOdds: null });
    expect(closingPayload({ closingOdds: "1.9" }, "1.9", false)).toEqual({ closingOdds: "1.9" });
  });
});
