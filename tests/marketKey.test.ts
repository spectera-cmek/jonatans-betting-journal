import { describe, expect, it } from "vitest";
import { betMarket, catalogLine, MARKET_ROWS, type BetText } from "../lib/marketKey";
import type { OpMarket } from "../lib/oddspapi";

const base: BetText = {
  sport: "Football",
  league: null,
  event: "Norrby Bears vs Söder Hawks",
  homeTeam: null,
  awayTeam: null,
  market: "other",
  marketCategory: null,
  marketScope: null,
  selection: "",
  selectionSide: null,
  line: null,
  eventKind: "match",
};

const read = (b: BetText) => {
  const r = betMarket(b);
  return r.ok ? r.m : r.reason;
};
const football = (selection: string, o: Partial<BetText> = {}) => read({ ...base, selection, ...o });
const nba = (selection: string, o: Partial<BetText> = {}) =>
  read({ ...base, sport: "Basketball", marketScope: "player", selection, ...o });
const cs2 = (selection: string, o: Partial<BetText> = {}) => read({ ...base, sport: "Esports", selection, ...o });

const winner = { market: "h2h", marketCategory: "Matchvinnare", marketScope: "match" };

describe("betMarket: basket", () => {
  it.each([
    ["Ola Norén - Över 7.5 - 2.07", "Assists", { row: "nba.assists.player", side: "over", line: 7.5 }],
    ["Ola Norén Över 20.5 poäng och returer", "Returer", { row: "nba.pr.player", side: "over", line: 20.5 }],
    ["Ola Norén: 3+ gjorda treor - 3.67", "Trepoängare", { row: "nba.threes.player", side: "over", line: 2.5 }],
    ["Ola Norén - Under 28.5 PRA", "Assists", { row: "nba.pra.player", side: "under", line: 28.5 }],
    ["Ola Norén Över 14.5 poäng+returer+assist (inkl. förlängning)", "Assists", { row: "nba.pra.player", side: "over", line: 14.5 }],
    ["Ola Norén över 21.5 poäng + assist", "Assists", { row: "nba.pa.player", side: "over", line: 21.5 }],
    ["Ola Norén minst 10 poäng (inkl. förlängning) - Ja", "Spelarpoäng", { row: "nba.points.player", side: "over", line: 9.5 }],
    ["Ola Norén (SÖD Hawks) - Under 30.5 - 1.87", "Spelarpoäng", { row: "nba.points.player", side: "under", line: 30.5 }],
    ["Ola Norén Under 2.5 tremålsskott", "Övrigt", { row: "nba.threes.player", side: "under", line: 2.5 }],
  ])("%s", (selection, marketCategory, want) => {
    expect(nba(selection, { marketCategory })).toMatchObject({ ...want, period: "full", subject: "player" });
  });

  it("kategorin ensam räcker inte för returer och assist från 8: stora linjer där är kombinationer", () => {
    expect(nba("Ola Norén - Över 16.5 - 1.87", { marketCategory: "Returer" })).toBe("statistiken går inte att läsa");
    expect(nba("Ola Norén - Över 8.5 - 1.87", { marketCategory: "Assists" })).toBe("statistiken går inte att läsa");
    expect(nba("Ola Norén - Över 16.5 - 1.87", { marketCategory: "Spelarpoäng" })).toMatchObject({ row: "nba.points.player" });
    expect(nba("Ola Norén Över 12.5 returer", { marketCategory: "Returer" })).toMatchObject({ row: "nba.rebounds.player" });
  });

  it("avhuggen linje läses inte", () => {
    expect(nba("Ola Norén (SÖD Hawks) - Över 22.", { marketCategory: "Spelarpoäng" })).toBe("linjen går inte att läsa");
  });

  it("annan liga än NBA och andra spel avvisas", () => {
    expect(nba("Ola Norén Över 12.5 poäng", { league: "WNBA" })).toBe("annan liga än NBA");
    expect(cs2("Norrby Bears", { league: "LCK", ...winner })).toBe("annat spel än CS2");
  });

  it("matchtotal och handikapp", () => {
    const total = { marketCategory: "Totalt", marketScope: "match" };
    expect(nba("Över 213.5 - 1.93", total)).toMatchObject({ row: "nba.total", side: "over", line: 213.5, subject: null });
    expect(nba("Norrby Bears -6.5 - 1.87", { marketCategory: "Handikapp", marketScope: "match" }))
      .toMatchObject({ row: "nba.handicap", side: "home", line: -6.5 });
    expect(nba("Norrby Bears Över 110.5 poäng", total)).toBe("marknaden ingår inte");
  });
});

describe("betMarket: det som inte får ett pris", () => {
  it.each([
    ["Ola Norén/Ersättare Över 0.5", "spelare eller ersättare"],
    ["Ola Norén (el. ersättare) - Över 1.5 skott på mål", "spelare eller ersättare"],
    ["Ola Norén/Avbytare - Over 1.5 - 2.23", "spelare eller ersättare"],
    ["Ola Norén - 2+ skott på mål (Super Sub)", "spelare eller ersättare"],
    ["Norrby Bears och Över 2.5", "flera val"],
    ["Ola Norén & Per Berg Över 1.5 skott på mål tillsammans", "flera val"],
    ["Ola Norén eller Per Berg gör mål", "flera val"],
    ["Ola Norén gör mål eller assist", "flera val"],
    ["Norrby Bears flest hörnor", "marknaden ingår inte"],
    ["Söder Hawks (1:a halvlek)", "del av match"],
    ["Över 1.5 hörnor 1st Half", "del av match"],
    ["Norrby Bears går vidare", "marknaden ingår inte"],
    ["Ola Norén - Över 0.5 skott på mål utanför straffområdet", "marknaden ingår inte"],
    ["Norrby Bears (Early Payout)", "marknaden ingår inte"],
    ["Norrby Bears (Early Win 1X2)", "marknaden ingår inte"],
    ["Norrby Bears +4 hörnor", "marknaden ingår inte"],
    ["Norrby Bears Under 10.5 skott", "marknaden ingår inte"],
    ["Under 9.5 skott på mål", "marknaden ingår inte"],
    ["Norrby Bears gör mål", "marknaden ingår inte"],
  ])("%s ger inget pris: %s", (selection, reason) => {
    expect(football(selection)).toBe(reason);
  });

  it.each([
    "Norrby Bears - Över 4.5 mål totalt (Grupp E)",
    "Ola Norén - Under 2.5 (VM 2026 totalt antal mål)",
    "Ola Norén - Under 3.5 mål i turneringen",
    "Norrby Bears -2 (Trevägs-handikapp)",
    "Ola Norén: 10+ poäng i varje match i serien",
  ])("%s är inte en vanlig matchmarknad", (selection) => {
    expect(football(selection)).toBe("marknaden ingår inte");
  });

  it("långtidsspel och andra sporter", () => {
    expect(football("Norrby Bears", { eventKind: "outright", ...winner })).toBe("långtidsspel");
    expect(football("Norrby Bears", { sport: "Tennis", ...winner })).toBe("sporten finns inte i arkivet");
  });

  it("linje eller sida som säger emot fälten", () => {
    expect(football("Över 2.5 mål", { line: 3.5 })).toBe("texten och fälten säger olika");
    expect(football("Över 2.5 mål", { selectionSide: "under" })).toBe("texten och fälten säger olika");
  });

  it("bara ett lagnamn är matchvinnare endast när spelet är det", () => {
    expect(football("Norrby Bears - 2.05", { marketCategory: "Hörnor", marketScope: "team" })).not.toMatchObject({ row: "football.h2h" });
    expect(football("Norrby Bears - 2.05", { marketCategory: "Övrigt" })).toBe("marknaden går inte att läsa");
  });
});

describe("betMarket: fotboll", () => {
  it.each([
    ["Norrby Bears", winner, { row: "football.h2h", side: "home", line: null, subject: null }],
    ["Söder Hawks (Fulltid) - 2.30", winner, { row: "football.h2h", side: "away" }],
    ["Oavgjort", winner, { row: "football.h2h", side: "draw" }],
    ["Söder Hawks (DNB — pengarna tillbaka vid oavgjort)", {}, { row: "football.dnb", side: "away", line: null }],
    ["Över 2.5", { marketCategory: "Totalt", marketScope: "match" }, { row: "football.goals", side: "over", line: 2.5 }],
    ["Antal mål: Under 3,5", {}, { row: "football.goals", side: "under", line: 3.5 }],
    ["Söder Hawks Över 0.5 mål", {}, { row: "football.goals.team", side: "over", line: 0.5, subject: "away" }],
    ["Under 9.5 hörnor", {}, { row: "football.corners", side: "under", line: 9.5, subject: null }],
    ["Norrby Bears Över 4.5 hörnor", {}, { row: "football.corners.team", side: "over", line: 4.5, subject: "home" }],
    ["Under 5.5 kort", {}, { row: "football.cards", side: "under", line: 5.5 }],
    ["Norrby Bears Under 2.5 kort", { marketScope: "team" }, { row: "football.cards.team", subject: "home" }],
    ["Båda lagen gör mål: Nej", { marketCategory: "BTTS" }, { row: "football.btts", side: "no", line: null }],
    ["Ola Norén - Över 0.5 skott på mål", {}, { row: "football.sot.player", side: "over", line: 0.5, subject: "player" }],
    ["Ola Norén över 1.5 skott", {}, { row: "football.shots.player", line: 1.5 }],
    ["Norén, Ola - 1+ Skott på mål", {}, { row: "football.sot.player", side: "over", line: 0.5 }],
    ["Ola Norén - Över 1.5 fouls begångna", {}, { row: "football.fouls.player", line: 1.5 }],
    ["Ola Norén gör mål", {}, { row: "football.goals.player", side: "over", line: 0.5 }],
    ["Ola Norén gör mål: Nej", {}, { row: "football.goals.player", side: "under", line: 0.5 }],
    ["Ola Norén - Ja (målgivande passning)", {}, { row: "football.assists.player", side: "over", line: 0.5 }],
    ["Ola Norén får ett kort", {}, { row: "football.cards.player", side: "over", line: 0.5 }],
    ["Ola Norén - Över 0.5", { marketCategory: "Skott på mål", marketScope: "player" }, { row: "football.sot.player", line: 0.5 }],
  ])("%s", (selection, over, want) => {
    expect(football(selection, over)).toMatchObject({ period: "full", ...want });
  });

  it("kort eller foul utan ord i texten går inte att skilja", () => {
    expect(football("Ola Norén - Över 1.5", { marketCategory: "Kort & fouls", marketScope: "player" })).toBe("marknaden går inte att läsa");
  });

  it("handikapp på bortalaget vänds till hemmalagets linje", () => {
    expect(football("Söder Hawks +4.5")).toEqual({ row: "football.ah", period: "full", side: "away", line: -4.5, subject: null });
    expect(football("Norrby Bears -1.0 (asiatiskt handikapp)")).toMatchObject({ row: "football.ah", side: "home", line: -1 });
    expect(football("Söder Hawks 0", { marketCategory: "Handikapp", selectionSide: "away", line: 0 }))
      .toMatchObject({ row: "football.ah", side: "away", line: 0 });
    expect(football("Norrby Bears (3-vägshandicap, startar 0-2)")).toBe("marknaden ingår inte");
  });

  it("homeTeam och awayTeam går före event", () => {
    const b = { event: "Norrby Bears @ Söder Hawks", homeTeam: "Söder Hawks", awayTeam: "Norrby Bears", ...winner };
    expect(football("Norrby Bears", b)).toMatchObject({ side: "away" });
    expect(football("Norrby Bears", { ...b, homeTeam: null, awayTeam: null })).toMatchObject({ side: "away" });
  });

  it("och i ett lagnamn är inte flera val", () => {
    expect(football("Östra och Västra IF", { event: "Östra och Västra IF - Söder Hawks", ...winner })).toMatchObject({ side: "home" });
  });

  it("delad linje är snittet", () => {
    expect(football("Söder Hawks -1.5,-2.0 - 1.87", { marketCategory: "Handikapp" })).toMatchObject({ row: "football.ah", side: "away", line: 1.75 });
    expect(football("Norrby Bears AH 0.0,+0.5")).toMatchObject({ side: "home", line: 0.25 });
    expect(football("Över 2.0, 2.5 mål")).toMatchObject({ row: "football.goals", line: 2.25 });
    expect(football("Över 2,5 mål")).toMatchObject({ line: 2.5 });
  });

  it("\"Kort & fouls\" utan ord är kort för match och lag, men inte för spelare", () => {
    const o = { marketCategory: "Kort & fouls" };
    expect(football("Under 4.5", { ...o, marketScope: "match" })).toMatchObject({ row: "football.cards", line: 4.5 });
    expect(football("Norrby Bears - Under 3.5 - 1.87", { ...o, marketScope: "team" })).toMatchObject({ row: "football.cards.team", subject: "home" });
    expect(football("Under 24.5", { ...o, marketScope: "match" })).toBe("marknaden går inte att läsa");
  });

  it("kategorin \"Totalt\" med hög linje och utan ord är inte mål", () => {
    expect(football("Över 15.5 - 1.93", { marketCategory: "Totalt" })).toBe("statistiken går inte att läsa");
    expect(football("Över 7.5 mål", { marketCategory: "Totalt" })).toMatchObject({ row: "football.goals" });
  });

  it("asiatisk total är mål", () => {
    expect(football("Över 6 (Asian totalt)", { marketCategory: "Övrigt" })).toMatchObject({ row: "football.goals", line: 6 });
  });

  it("tidig utbetalning och tvåvägs ingår inte", () => {
    expect(football("Norrby Bears - Fulltid (tidig utbetalning)", winner)).toBe("marknaden ingår inte");
    expect(football("Norrby Bears (matchvinnare, 2-väg)", winner)).toBe("marknaden ingår inte");
    expect(football("Norrby Bears - Resultat efter fulltid", winner)).toMatchObject({ row: "football.h2h", side: "home" });
  });

  it("tecknet före ö klarar sig utan \\b", () => {
    for (const s of ["över 7.5 mål", "Över 7.5 mål", "OVER 7.5 mål", "o 7.5 mål"]) {
      expect(football(s)).toMatchObject({ side: "over", line: 7.5 });
    }
  });
});

describe("betMarket: CS2", () => {
  const kills = { marketCategory: "Kills", marketScope: "player" };

  it("karta läses ur (karta 2), Map 2 och Map 2 Winner", () => {
    expect(cs2("Ola Över 18.5 kills (karta 2)", kills)).toMatchObject({ row: "cs2.kills.player", period: "map2", line: 18.5 });
    expect(cs2("Ola Total Kills (Map 2) Över 14.5", kills)).toMatchObject({ row: "cs2.kills.player", period: "map2" });
    expect(cs2("Söder Hawks (Map 2 Winner)", { marketCategory: "Övrigt" }))
      .toMatchObject({ row: "cs2.mapwinner", period: "map2", side: "away" });
    expect(cs2("Norrby Bears vinner Karta 3", winner)).toMatchObject({ row: "cs2.mapwinner", period: "map3", side: "home" });
  });

  it.each([
    ["Norrby Bears - 2.00", winner, { row: "cs2.h2h", period: "full", side: "home" }],
    ["Söder Hawks -1.5 (karthandikapp)", {}, { row: "cs2.maphandicap", period: "full", side: "away", line: 1.5 }],
    ["Norrby Bears -3.5 (karta 1)", {}, { row: "cs2.roundhandicap", period: "map1", side: "home", line: -3.5 }],
    ["Över 2.5 kartor", {}, { row: "cs2.maps", period: "full", line: 2.5 }],
    ["Under 21.5 rundor (karta 1)", {}, { row: "cs2.rounds", period: "map1", line: 21.5 }],
    ["Ola - Över 19.5 (Karta 2)", kills, { row: "cs2.kills.player", period: "map2" }],
    ["Ola Över 5.5 huvudskott (karta 1)", kills, { row: "cs2.headshots.player", period: "map1" }],
  ])("%s", (selection, over, want) => {
    expect(cs2(selection, over)).toMatchObject(want);
  });

  it.each([
    ["Ola vinner kills-duellen (Karta 2)", "marknaden ingår inte"],
    ["Ola (Map 2 kills DNB vs Per)", "marknaden ingår inte"],
    ["Ola fler kills än Per (Map 1, DNB)", "marknaden ingår inte"],
    ["Över 31.5 kills (Karta 1)", "marknaden ingår inte"],
    ["Norrby Bears -5.5 kills (Karta 1)", "marknaden ingår inte"],
    ["Norrby Bears vinner minst en karta: Nej", "marknaden ingår inte"],
    ["Ola (Norrby Bears) - Under 17.5 - 2.03", "statistiken går inte att läsa"],
    ["Ola Över 33.5 kills", "kartan går inte att läsa"],
    ["Ola Över 33.5 kills (kartorna 1+2)", "del av match"],
  ])("%s ger inget pris: %s", (selection, reason) => {
    expect(cs2(selection, { marketCategory: "Totalt", marketScope: "match" })).toBe(reason);
  });
});

const op = (marketType: string, outcome: string, o: Partial<OpMarket> = {}) =>
  catalogLine(
    { marketId: 1, marketName: "x", playerProp: false, sportId: 10, handicap: 0, period: "fulltime", marketType, outcomes: [], ...o },
    outcome,
  );
const prop = { playerProp: true, period: "result" };

describe("catalogLine", () => {
  it("sidan läses ur namnet", () => {
    expect(op("1x2", "X")).toEqual({ row: "football.h2h", period: "full", subject: null, line: null, side: "draw", priority: 1 });
    expect(op("totals", "Under", { handicap: 2.5 })).toMatchObject({ row: "football.goals", side: "under", line: 2.5 });
    expect(op("spreads", "2", { handicap: -1.5 })).toMatchObject({ row: "football.ah", side: "away", line: -1.5 });
    expect(op("teamtotals-team2", "Over", { handicap: 0.5 })).toMatchObject({ row: "football.goals.team", subject: "away" });
    expect(op("teamtotals-corners-team1", "Over", { handicap: 4.5 })).toMatchObject({ row: "football.corners.team", subject: "home" });
    expect(op("bothteamsscore", "Yes")).toMatchObject({ row: "football.btts", side: "yes", line: null });
    expect(op("drawnobet", "1")).toMatchObject({ row: "football.dnb", side: "home" });
  });

  it("N+ är över N − 0,5, 0 är under 0,5 och tal utan plus läses inte", () => {
    expect(op("players-shots", "1+", prop)).toMatchObject({ row: "football.shots.player", side: "over", line: 0.5, priority: 1 });
    expect(op("players-shots", "3+", prop)).toMatchObject({ side: "over", line: 2.5 });
    expect(op("players-shots", "0", prop)).toMatchObject({ side: "under", line: 0.5 });
    expect(op("players-shots", "10", prop)).toBeNull();
    expect(op("players-anytimegoalscorer", "Yes", prop)).toMatchObject({ row: "football.goals.player", side: "over", line: 0.5 });
    expect(op("players-cards", "No", prop)).toMatchObject({ row: "football.cards.player", side: "under", line: 0.5 });
  });

  it("playertotals går före anytimegoalscorer före players", () => {
    const p = (type: string, name: string) => op(type, name, { ...prop, handicap: 0.5 })!.priority;
    expect(p("playertotals-goals", "Over")).toBeGreaterThan(p("players-anytimegoalscorer", "Yes"));
    expect(p("players-anytimegoalscorer", "Yes")).toBeGreaterThan(p("players-goals", "1+"));
  });

  it("basket och CS2", () => {
    const n = { sportId: 11, period: "result" };
    expect(op("moneyline", "1", n)).toMatchObject({ row: "nba.h2h", side: "home" });
    expect(op("playertotals-ptsassreb", "Over", { ...n, playerProp: true, handicap: 20.5 })).toMatchObject({ row: "nba.pra.player", subject: "player" });
    expect(op("1x2", "1", { sportId: 11 })).toBeNull();
    expect(op("teamtotals-team1", "Over", n)).toBeNull();
    const c = { sportId: 17, period: "p2" };
    expect(op("moneyline", "2", c)).toMatchObject({ row: "cs2.mapwinner", period: "map2", side: "away" });
    expect(op("playertotals-kills", "Over", { ...c, playerProp: true, handicap: 17.5 })).toMatchObject({ row: "cs2.kills.player", period: "map2" });
    expect(op("totals", "Over", { sportId: 17, period: "result", handicap: 2.5 })).toMatchObject({ row: "cs2.maps" });
    expect(op("playertotals-kills", "Over", { sportId: 17, period: "result", playerProp: true })).toBeNull();
    expect(op("totals-rounds", "Over", { sportId: 17, period: "result" })).toBeNull();
  });

  it("annat än designens lista ger null", () => {
    expect(op("spreads-european", "1")).toBeNull();
    expect(op("1x2-corners", "1")).toBeNull();
    expect(op("totals", "Over", { period: "p1" })).toBeNull();
    expect(op("totals-shots", "Over")).toBeNull();
    expect(op("players-firstgoalscorer", "Yes", prop)).toBeNull();
    expect(op("totals", "Over", { sportId: 12 })).toBeNull();
  });

  it("varje rad har ett eget namn i tabellen", () => {
    expect(new Set(MARKET_ROWS.map((r) => r.key)).size).toBe(MARKET_ROWS.length);
    expect(MARKET_ROWS.find((r) => r.key === "nba.points.player")?.bySide).toBe(true);
    expect(MARKET_ROWS.find((r) => r.key === "football.sot.player")?.bySide).toBe(false);
  });
});
