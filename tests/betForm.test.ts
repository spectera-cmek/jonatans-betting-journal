import { describe, it, expect } from "vitest";
import {
  buildBetData,
  formDay,
  gradesManually,
  kickoffFor,
  resolveGrading,
  selectionPatch,
  swedishIso,
} from "../lib/betInput";

const base = { event: "Arsenal - Chelsea", odds: 2, stakeUnits: 1 };

describe("buildBetData — ingen förvald sida", () => {
  // Formulärets verkliga payload: avräkningstypen står på h2h och sidan är tom.
  const form = { ...base, market: "h2h", selectionSide: "", line: null };

  it("sparar ett otolkat spel som manuellt i stället för hemmaseger", () => {
    const data = buildBetData({ ...form, selection: "Båda lagen gör mål" });
    expect(data.market).toBe("other");
    expect(data.selectionSide).toBeNull();
  });

  it("gäller även när sidan inte skickas alls", () => {
    expect(buildBetData({ ...base, selection: "Båda lagen gör mål" }).market).toBe("other");
  });

  it("härleder sidan ur matchtexten när lagen inte skickats", () => {
    for (const event of ["Arsenal - Chelsea", "Arsenal vs Chelsea", "Arsenal – Chelsea"]) {
      const data = buildBetData({ ...form, event, homeTeam: "", awayTeam: "", selection: "Chelsea" });
      expect(data).toMatchObject({ market: "h2h", selectionSide: "away", homeTeam: "Arsenal", awayTeam: "Chelsea" });
    }
  });

  it("tolkar över/under ur spelet", () => {
    expect(buildBetData({ ...form, selection: "o2.5" })).toMatchObject({
      market: "totals",
      selectionSide: "over",
      line: 2.5,
    });
  });

  it("behåller en sida användaren valt", () => {
    const data = buildBetData({ ...form, selection: "Gunners", selectionSide: "home" });
    expect(data).toMatchObject({ market: "h2h", selectionSide: "home" });
  });

  it("sparar manuellt när sidan inte passar avräkningstypen", () => {
    expect(buildBetData({ ...form, market: "totals", selection: "x", selectionSide: "home" }).market).toBe("other");
  });
});

describe("buildBetData — PATCH skyddar sidan", () => {
  const existing = {
    odds: 2,
    stakeUnits: 1,
    outcome: "pending",
    event: "Arsenal - Chelsea",
    market: "h2h",
    selectionSide: "home",
    boosted: false,
  };
  const patch = (input: Record<string, unknown>, over: Partial<typeof existing> = {}) =>
    buildBetData(input, { partial: true, existing: { ...existing, ...over } });

  it("rensad sida ger manuell rättning", () => {
    expect(patch({ selectionSide: null }).market).toBe("other");
  });

  it("ny avräkningstyp utan passande sida ger manuell rättning", () => {
    expect(patch({ market: "totals" }).market).toBe("other");
  });

  it("rör varken marknad eller sida när patchen gäller annat", () => {
    const data = patch({ notes: "x" }, { selectionSide: null as unknown as string });
    expect(Object.keys(data)).toEqual(["notes"]);
  });

  it("låter lagen följa en ändrad matchtext", () => {
    expect(patch({ event: "Liverpool - Everton" })).toMatchObject({ homeTeam: "Liverpool", awayTeam: "Everton" });
  });

  it("rensar gamla lag när den nya texten inte går att dela", () => {
    expect(patch({ event: "Vinnare Premier League" })).toMatchObject({ homeTeam: null, awayTeam: null });
  });

  it("behåller uttryckligen angivna lag", () => {
    const data = patch({ event: "Liverpool - Everton", homeTeam: "LFC", awayTeam: "EFC" });
    expect(data).toMatchObject({ homeTeam: "LFC", awayTeam: "EFC" });
  });

  it("rör inte lagen när matchtexten är oförändrad", () => {
    expect(patch({ event: "Arsenal - Chelsea" })).not.toHaveProperty("homeTeam");
  });
});

describe("svensk tid", () => {
  it("läser en tid utan tidszon som svensk, sommar och vinter", () => {
    expect(swedishIso("2026-08-25T00:30:00")).toBe("2026-08-25T00:30:00+02:00");
    expect(swedishIso("2026-12-25 0:30")).toBe("2026-12-25T00:30:00+01:00");
  });

  it("lämnar tider med zon och rena datum orörda", () => {
    expect(swedishIso("2026-08-25T00:30:00Z")).toBe("2026-08-25T00:30:00Z");
    expect(swedishIso("2026-08-25T00:30:00+01:00")).toBe("2026-08-25T00:30:00+01:00");
    expect(swedishIso("2026-08-25")).toBe("2026-08-25");
  });

  it("används för eventAt i buildBetData", () => {
    const data = buildBetData({ ...base, eventAt: "2026-12-25T00:30:00" });
    expect(data.eventAt).toEqual(new Date("2026-12-24T23:30:00Z"));
  });

  it("visar en match 00:30 på rätt dag vid redigering", () => {
    expect(formDay("2026-12-24T23:30:00.000Z", "2026-12-01T10:00:00.000Z")).toBe("2026-12-25");
    expect(formDay(null, "2026-08-24T22:30:00.000Z")).toBe("2026-08-25");
  });

  it("behåller avsparkstiden bara när dagen står kvar", () => {
    expect(kickoffFor("2026-12-24T23:30:00Z", "2026-12-25")).toBe("2026-12-24T23:30:00Z");
    expect(kickoffFor("2026-12-24T23:30:00Z", "2026-12-26")).toBeNull();
    expect(kickoffFor(null, "2026-12-26")).toBeNull();
  });
});

describe("formulärets tolkning", () => {
  const fresh = { event: "", selection: "", market: "h2h", selectionSide: "", line: "", homeTeam: "", awayTeam: "" };
  const opts = { manual: false, editing: false };

  it("fyller i sidan ur matchtexten", () => {
    const form = { ...fresh, event: "Arsenal - Chelsea", selection: "Chelsea" };
    expect(selectionPatch(form, fresh, opts)).toMatchObject({ market: "h2h", selectionSide: "away" });
  });

  it("släpper en härledd sida när spelet inte längre går att tolka", () => {
    const form = { ...fresh, selection: "Båda lagen gör mål", market: "totals", selectionSide: "over", line: "2.5" };
    expect(selectionPatch(form, fresh, opts)).toEqual({ market: "h2h", selectionSide: "", line: "" });
  });

  it("rör inte ett val användaren gjort själv", () => {
    const form = { ...fresh, selection: "Gunners", selectionSide: "home" };
    expect(selectionPatch(form, fresh, { manual: true, editing: false })).toEqual({});
  });

  const stored = {
    event: "Arsenal - Chelsea",
    selection: "Över 9.5 hörnor",
    market: "other",
    selectionSide: "",
    line: "",
    homeTeam: "Arsenal",
    awayTeam: "Chelsea",
  };

  it("ändrar inget i ett gammalt spel vars text står kvar", () => {
    const old = { ...stored, selection: "o2.5", market: "h2h", selectionSide: "home" };
    expect(selectionPatch(old, old, { manual: false, editing: true })).toEqual({
      market: "h2h",
      selectionSide: "home",
      line: "",
    });
  });

  it("ändrad matchtext byter sida men aldrig marknad eller linje", () => {
    const old = { ...stored, selection: "Arsenal", market: "spreads", selectionSide: "home", line: "-1.5" };
    const opts = { manual: false, editing: true };
    expect(selectionPatch({ ...old, event: "Chelsea - Arsenal" }, old, opts)).toEqual({ selectionSide: "away" });
    expect(selectionPatch({ ...old, event: "Arsenal FC - Chelsea" }, old, opts)).toEqual({});
  });

  it("behåller manuell rättning när texten ändras", () => {
    const form = { ...stored, selection: "o2.5" };
    expect(selectionPatch(form, stored, { manual: false, editing: true })).not.toHaveProperty("market");
  });

  it("visar manuell rättning för otolkade spel och annat än matchmarknader", () => {
    const g = { event: "Arsenal - Chelsea", selection: "Arsenal", sport: "Football", market: "h2h", selectionSide: "home", line: null, marketCategory: "", marketScope: "" };
    expect(gradesManually({ ...g, betType: "accumulator" })).toBe(true);
    expect(gradesManually({ ...g, eventKind: "outright" })).toBe(true);
    expect(gradesManually({ ...g, selection: "Gunners" })).toBe(true);
    expect(gradesManually(g)).toBe(false);
    expect(gradesManually({ ...g, selectionSide: "" })).toBe(true);
    expect(gradesManually({ ...g, market: "totals", selectionSide: "over" })).toBe(true);
    expect(gradesManually({ ...g, marketCategory: "Hörnor" })).toBe(true);
    expect(gradesManually({ ...g, marketScope: "player" })).toBe(true);
  });

  it("förutser samma tolkning som servern gör", () => {
    expect(resolveGrading({ event: "Arsenal - Chelsea", selection: "Arsenal", market: "h2h" })).toEqual({
      market: "h2h",
      selectionSide: "home",
      line: null,
    });
  });
});

describe("oddsboost", () => {
  const bet = { ...base, selection: "Arsenal" };

  it("sparas vid skapande och ändring", () => {
    expect(buildBetData({ ...bet, boosted: true }).boosted).toBe(true);
    expect(buildBetData({ boosted: false }, { partial: true }).boosted).toBe(false);
    expect(buildBetData(bet)).not.toHaveProperty("boosted");
  });

  it("avvisar annat än sant/falskt", () => {
    expect(() => buildBetData({ ...bet, boosted: "ja" as unknown as boolean })).toThrow(/boosted/);
  });

  it("tar inte emot stängningsodds för ett boostat spel", () => {
    expect(buildBetData({ ...bet, boosted: true, closingOdds: 1.8 }).closingOdds).toBeNull();
    const existing = { odds: 2, stakeUnits: 1, outcome: "pending", boosted: true };
    expect(buildBetData({ closingOdds: 1.8 }, { partial: true, existing })).not.toHaveProperty("closingOdds");
  });

  it("raderar inte sparade stängningsodds när boost markeras", () => {
    const existing = { odds: 2, stakeUnits: 1, outcome: "pending", boosted: false };
    expect(buildBetData({ boosted: true }, { partial: true, existing })).toEqual({ boosted: true });
  });
});

describe("selectionPatch — eget val går före tolkningen", () => {
  const fresh = { event: "", selection: "", market: "h2h", selectionSide: "", line: "", homeTeam: "", awayTeam: "" };
  const manual = { manual: true, editing: false };
  const form = { ...fresh, event: "Arsenal - Chelsea", selection: "Arsenal" };

  it("fyller bara i det som saknas", () => {
    expect(selectionPatch({ ...form, market: "spreads" }, fresh, manual)).toEqual({ selectionSide: "home" });
    expect(selectionPatch({ ...form, selectionSide: "away" }, fresh, manual)).toEqual({});
  });

  it("sätter ingen sida som inte passar den valda avräkningen", () => {
    expect(selectionPatch({ ...form, market: "totals" }, fresh, manual)).toEqual({});
  });
});

describe("kvittot ger sidan, texten ger marknaden", () => {
  it("ett handikapp blir spreads även när sidan redan är ifylld", () => {
    const f = { market: "h2h", event: "Orlando Magic vs Washington Wizards", homeTeam: "Orlando Magic", awayTeam: "Washington Wizards" };
    expect(resolveGrading({ ...f, selection: "Washington Wizards +3.5 (inkl. förlängning)", selectionSide: "away" })).toEqual({ market: "spreads", selectionSide: "away", line: 3.5 });
    // Säger texten och valet olika saker gäller valet, och inget härleds.
    expect(resolveGrading({ ...f, selection: "Washington Wizards", selectionSide: "home" })).toEqual({ market: "h2h", selectionSide: "home", line: null });
  });
});

describe("buildBetData — källan för stängningsodds", () => {
  const existing = { odds: 2, stakeUnits: 1, outcome: "pending", boosted: false, closingOdds: 1.9 };
  const patch = (closingOdds: number | string | null, before: number | null = 1.9) =>
    buildBetData({ closingOdds }, { partial: true, existing: { ...existing, closingOdds: before } });

  it("ändrat för hand får källan manual", () => {
    expect(patch("2,1")).toMatchObject({ closingOdds: 2.1, closingSource: "manual" });
    expect(patch(2.05, null)).toMatchObject({ closingOdds: 2.05, closingSource: "manual" });
  });

  it("tömt pris får källan manual så att det inte fylls i igen", () => {
    expect(patch("")).toEqual({ closingOdds: null, closingSource: "manual" });
    expect(patch(null)).toEqual({ closingOdds: null, closingSource: "manual" });
  });

  it("sparat formulär med oförändrat pris behåller källan", () => {
    for (const value of [1.9, "1.90", "1,9"]) expect(patch(value)).not.toHaveProperty("closingSource");
  });

  it("aldrig haft pris och tomt fält: källan rörs inte", () => {
    expect(patch("", null)).not.toHaveProperty("closingSource");
    expect(patch(null, null)).not.toHaveProperty("closingSource");
  });

  it("patch utan stängningsfält rör inte källan", () => {
    expect(buildBetData({ notes: "x" }, { partial: true, existing })).not.toHaveProperty("closingSource");
  });

  it("nytt spel: ifyllt pris är manual, tomt får ingen källa", () => {
    expect(buildBetData({ ...base, closingOdds: "1,9" })).toMatchObject({ closingOdds: 1.9, closingSource: "manual" });
    expect(buildBetData({ ...base, closingOdds: "" })).not.toHaveProperty("closingSource");
  });

  it("boostat spel får varken pris eller källa", () => {
    expect(buildBetData({ ...base, boosted: true, closingOdds: "1,9" })).not.toHaveProperty("closingSource");
    const data = buildBetData({ closingOdds: "2,2" }, { partial: true, existing: { ...existing, boosted: true } });
    expect(data).not.toHaveProperty("closingOdds");
    expect(data).not.toHaveProperty("closingSource");
  });
});
