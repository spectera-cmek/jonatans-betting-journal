import { describe, it, expect } from "vitest";
import { RECEIPT_SPORTS, SPORTS, normalizeSport } from "../lib/constants";
import { buildBetData, type BetInput } from "../lib/betInput";
import { categorizeBet, inferSport } from "../lib/categorize";
import { betslipPrefill } from "../lib/betslipPrefill";
import { slipToRecord } from "../lib/bet365";
import { oddsPortalSportSlug } from "../lib/oddsPortal/mapping";
import { SCRAPEABLE_SPORTS } from "../lib/clvOddsPortalBatch";
import { espnPath } from "../lib/scores";

const bet = (over: Partial<BetInput>): BetInput => ({
  event: "Arsenal vs Chelsea",
  selection: "Arsenal",
  odds: 2,
  stakeUnits: 1,
  ...over,
});
const sportOf = (over: Partial<BetInput>) => buildBetData(bet(over)).sport ?? null;

describe("normalizeSport", () => {
  it.each([
    ["Fotboll", "Football"],
    ["Soccer", "Football"],
    ["Basket", "Basketball"],
    ["Ishockey", "Ice Hockey"],
    ["Hockey", "Ice Hockey"],
    ["ice-hockey", "Ice Hockey"],
    ["American football", "American Football"],
    ["Amerikansk fotboll", "American Football"],
    ["Boxning", "Boxing"],
    ["Baseboll", "Baseball"],
    ["Table Tennis", "Bordtennis"],
    ["Handboll", "Handball"],
    ["Volleyboll", "Volleyball"],
    ["E-sport", "Esports"],
    ["CS2", "Esports"],
    ["UFC", "MMA"],
    ["Trav", "Horse Racing"],
    ["Övrigt", "Other"],
  ])("%s → %s", (raw, canonical) => {
    expect(normalizeSport(raw)).toBe(canonical);
  });

  it("lämnar varje kanoniskt namn orört", () => {
    for (const s of [...SPORTS, ...RECEIPT_SPORTS]) expect(normalizeSport(s)).toBe(s);
  });

  it("bryr sig inte om skiftläge och mellanslag", () => {
    expect(normalizeSport("  fotboll ")).toBe("Football");
    expect(normalizeSport("BORDTENNIS")).toBe("Bordtennis");
  });

  it("behåller en okänd sport som den skrevs", () => {
    expect(normalizeSport("Beach Volleyball")).toBe("Beach Volleyball");
    expect(normalizeSport("Mixed")).toBe("Mixed");
    expect(normalizeSport("Landhockey")).toBe("Landhockey");
  });

  it("ger null när sporten saknas", () => {
    expect(normalizeSport(null)).toBeNull();
    expect(normalizeSport(undefined)).toBeNull();
    expect(normalizeSport("  ")).toBeNull();
  });
});

describe("sporten på vägen in i loggen", () => {
  it("nya spel får det kanoniska namnet", () => {
    expect(sportOf({ sport: "Fotboll" })).toBe("Football");
    expect(sportOf({ sport: "Hockey", event: "Rangers - Devils" })).toBe("Ice Hockey");
  });

  it("ändrade spel får det kanoniska namnet", () => {
    expect(buildBetData({ sport: "Basket" }, { partial: true }).sport).toBe("Basketball");
    expect(buildBetData({ sport: "" }, { partial: true }).sport).toBeNull();
    expect(buildBetData({ notes: "x" }, { partial: true })).not.toHaveProperty("sport");
  });

  it("kvittot fyller i det kanoniska namnet i formuläret", () => {
    const parsed = {
      event: "Arsenal vs Chelsea", homeTeam: "Arsenal", awayTeam: "Chelsea", sport: "Fotboll",
      league: null, market: "h2h", marketCategory: null, marketScope: null, selection: "Arsenal",
      selectionSide: "home", line: null, betType: "single", legs: null, odds: 2, boosted: false,
      stakeKr: 100, importRef: null, bookmaker: "Bet365", eventAt: null, placedAt: null, duplicate: null,
    } as const;
    expect(betslipPrefill(parsed, { unitValue: 100 }).form.sport).toBe("Football");
  });

  it("ett svenskt namn når både CLV-skrapan och ESPN-rättningen", () => {
    const sport = sportOf({ sport: "Fotboll", league: "Premier League" }) as string;
    expect(SCRAPEABLE_SPORTS as readonly string[]).toContain(sport);
    expect(espnPath(sport, "Premier League")).toBe("soccer/eng.1");
  });

  it("bordtennis söks som bordtennis på OddsPortal", () => {
    expect(oddsPortalSportSlug("Bordtennis", null)).toBe("table-tennis");
  });
});

describe("'A vs B' är inte MMA i sig", () => {
  it("Other och tom sport blir inte MMA", () => {
    expect(sportOf({ sport: "Other", event: "Kim vs Lee", selection: "Kim" })).toBe("Other");
    expect(sportOf({ sport: "Övrigt", event: "Kim vs Lee", selection: "Kim" })).toBe("Other");
    expect(sportOf({ sport: null, event: "Kim vs Lee", selection: "Kim" })).toBeNull();
  });

  it("en känd fotbollsliga gäller fortfarande", () => {
    expect(sportOf({ sport: "Other", league: "Allsvenskan" })).toBe("Football");
  });

  it("MMA-marknader gäller fortfarande", () => {
    expect(inferSport("Kim vs Lee", [{ market: "Vinstmetod" }]).sport).toBe("MMA");
  });

  it("bet365-utdraget skriver bara 'vs' i MMA och får läsas så", () => {
    expect(inferSport("Kim vs Lee", [], { vsIsMma: true }).sport).toBe("MMA");
    expect(categorizeBet("Kim vs Lee", [], { vsIsMma: true }).sport).toBe("MMA");
    expect(categorizeBet("Kim vs Lee").sport).toBe("Other");
    const leg = { selection: "Kim", event: "Kim vs Lee", market: null, odds: 2, outcome: "Vinst" };
    const slip = { date: "2026-01-10", ref: "X1", type: "Singlar", stakeKr: 100, payoutKr: 200, legs: [leg] };
    expect(slipToRecord(slip).data.sport).toBe("MMA");
  });
});
