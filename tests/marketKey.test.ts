import { describe, expect, it } from "vitest";
import { betMarket, type BetText } from "../lib/betMarket";
import { catalogLine, MARKET_ROWS } from "../lib/marketKey";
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
    expect(football("Söder Hawks +4.5")).toEqual({ row: "football.ah", period: "full", side: "away", line: -4.5, subject: null, name: null });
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

describe("betMarket: ord som byter sida eller marknad", () => {
  const card = { marketCategory: "Kort & fouls", marketScope: "player" };
  const assist = { marketCategory: "Assists", marketScope: "player" };
  const goals = { marketCategory: "Totalt", marketScope: "match" };

  it.each([
    ["Norrby Bears - Nej", winner],
    ["Norrby Bears vinner inte", winner],
    ["Norrby Bears 1X", winner],
    ["Norrby Bears (HT)", winner],
    ["Ola Norén får inget kort", card],
    ["Ola Norén ingen assist", assist],
    ["Ola Norén Över 1.5 skott: Nej", {}],
    ["Över 1.5 mål (HT)", goals],
    ["Över 1.5 mål (0-30 min)", goals],
    ["Söder Hawks -1 (3-väg)", {}],
    ["Söder Hawks -1 (3 vägs)", {}],
    ["Söder Hawks -1 1X2", {}],
    ["Oavgjort (Söder Hawks +1)", {}],
    ["Över 1.5 mål (Söder Hawks)", goals],
    ["Över 4.5 hörnor (Söder Hawks)", {}],
    ["Norrby Bears (inkl. förlängning)", winner],
    ["Norrby Bears - efter förlängning", winner],
    ["Över 2.5 mål (inkl. förlängning)", goals],
    ["Över 2.5 mål (förlängning)", goals],
    ["Norrby Bears -1.0 (extra time)", {}],
  ] as [string, Partial<BetText>][])("%s läses inte", (selection, over) => {
    expect(typeof football(selection, over)).toBe("string");
  });

  it("P+R i texten går före kategorin", () => {
    expect(nba("Ola Norén Över 25.5 (P+R)", { marketCategory: "Spelarpoäng" })).toMatchObject({ row: "nba.pr.player", line: 25.5 });
    expect(nba("Ola Norén Över 25.5 P+A", { marketCategory: "Spelarpoäng" })).toMatchObject({ row: "nba.pa.player" });
    expect(nba("Ola Norén Över 9.5 R+A", { marketCategory: "Returer" })).toMatchObject({ row: "nba.ra.player" });
  });

  it("en annan statistik än kategorins läses inte", () => {
    expect(typeof cs2("Ola Över 5.5 assists (Karta 1)", { marketCategory: "Kills", marketScope: "player" })).toBe("string");
  });

  it("tillåtna ord runt laget och linjen", () => {
    expect(football("Norrby Bears - Slutresultat (ord. speltid)", winner)).toMatchObject({ row: "football.h2h", side: "home" });
    expect(football("Matchodds: Norrby Bears", winner)).toMatchObject({ row: "football.h2h" });
    expect(football("Norrby Bears (hemmalag) hörnor - Över 5.5")).toMatchObject({ row: "football.corners.team", subject: "home" });
    expect(football("Ola Norén minst 1 skott på mål: Ja (Uniboost)")).toMatchObject({ row: "football.sot.player" });
    expect(football("Över 0.5 mål för Söder Hawks (Bet Boost)")).toMatchObject({ row: "football.goals.team", subject: "away" });
    expect(nba("Ola Norén (SÖD Hawks) - Över 12.5 poäng (inkl. förlängning)", { marketCategory: "Spelarpoäng" }))
      .toMatchObject({ row: "nba.points.player" });
  });
});

describe("betMarket: skrivsätt som är tydliga", () => {
  it("lagförkortning, avhugget odds och förkortad statistik för en spelare", () => {
    const event = "Norrby Wizards - Söder Celtics";
    expect(nba("Ola Norén (WAS) över 12.5 poäng", { event, marketCategory: "Spelarpoäng" })).toMatchObject({ row: "nba.points.player", line: 12.5 });
    expect(nba("Ola Norén (WAS) över 12.5 poäng", { event: "Norrby Wizards (ingen motståndare)", marketCategory: "Spelarpoäng" }))
      .toMatchObject({ row: "nba.points.player" });
    expect(nba("Ola Norén - Under 6.5 - 1", { marketCategory: "Assists" })).toMatchObject({ row: "nba.assists.player", line: 6.5 });
    expect(nba("Ola Norén: 7+ ret", { marketCategory: "Returer" })).toMatchObject({ row: "nba.rebounds.player", line: 6.5 });
  });

  it("lagord som också är en del av ett annat ord", () => {
    const b = { event: "Al Norrby vs Al Söder", marketCategory: "Hörnor", marketScope: "team" };
    expect(football("Över 3.5 - Antal hörnor för Al Norrby", b)).toMatchObject({ row: "football.corners.team", subject: "home" });
  });

  it("båda lagen i parentes, both score och kart-handikapp", () => {
    expect(football("Över 0.5 mål (Norrby Bears–Söder Hawks)")).toMatchObject({ row: "football.goals", subject: null });
    expect(football("Both Score: No")).toMatchObject({ row: "football.btts", side: "no" });
    for (const word of ["matchhandikap", "karthandikap", "map-handicap"]) {
      expect(cs2(`Norrby Bears -1.5 (${word})`)).toMatchObject({ row: "cs2.maphandicap", line: -1.5 });
    }
  });
});

describe("betMarket: text och fält måste säga samma sak", () => {
  const same = "texten och fälten säger olika";

  it("skott i texten med kategorin skott på mål", () => {
    expect(football("Ola Norén Över 1.5 skott", { marketCategory: "Skott på mål" })).toBe(same);
  });

  it("lag eller spelare enligt fälten men inte i texten", () => {
    for (const o of [{ marketScope: "team" }, { marketCategory: "Lagmål" }, { marketScope: "player" }]) {
      expect(football("Över 1.5 mål", o)).toBe("laget går inte att läsa");
    }
    expect(football("Antal hörnor: Under 9.5", { marketScope: "player" })).toMatchObject({ row: "football.corners", subject: null });
    expect(football("Totalt antal mål: Under 2.5", { marketScope: "team" })).toBe("laget går inte att läsa");
  });

  it("båda lagen eller ett kortnamn som passar båda är ingen spelare", () => {
    const derby = { event: "Norrby United - Söder United", marketCategory: "Skott på mål" };
    expect(football("United Över 1.5 skott på mål", derby)).toBe("laget går inte att läsa");
    expect(football("Norrby United Söder United Över 1.5 skott på mål", derby)).toBe("laget går inte att läsa");
    expect(football("Norrby Söder Över 1.5 skott på mål", derby)).toBe("laget går inte att läsa");
  });
});

describe("betMarket: delad linje", () => {
  it("bara när talet närmast noll står först", () => {
    expect(football("Över 2.0, 2.5 mål")).toMatchObject({ line: 2.25 });
    expect(football("Över 2, 2.5 mål")).toMatchObject({ line: 2.25 });
    expect(football("Norrby Bears -0.5,-1 (handikapp)")).toMatchObject({ line: -0.75 });
    expect(football("Över 2.5, 2.0 mål")).toBe("linjen går inte att läsa");
    expect(football("Över 2.0, 3.0 mål")).toBe("linjen går inte att läsa");
    expect(football("Norrby Bears +1.0,+0.5")).toBe("linjen går inte att läsa");
    expect(football("Över 2,5 mål")).toMatchObject({ line: 2.5 });
  });
});

const ola = { marketScope: "player" };
const card = { ...ola, marketCategory: "Kort & fouls" };
const ptsCat = { marketCategory: "Spelarpoäng" };
const killsCat = { marketCategory: "Kills", marketScope: "player" };

describe("betMarket: spelarens namn måste vara bevisat", () => {
  it.each([
    "Ola Norén får inga kort",
    "Ola Norén not to score",
    "Ola Norén gör mål (inte)",
    "Ola Norén aldrig 10+ poäng",
    "Ola Norén gör mål (0-30 min)",
    "Ola Norén gör mål (75-90 min)",
    "Ola Norén gör mål (i förlängningen)",
    "Ola Norén får kort (0-30 min)",
    "Nästa målskytt: Ola Norén",
    "Ola Norén gör mål först",
    "Ola Norén får kort (rött)",
    "Ola Norén fouls vunna Över 1.5",
    "Ola Norén Över 1.5 skott (Norrby Bears vinner)",
  ])("fotboll: %s läses inte", (selection) => {
    expect(typeof football(selection, card)).toBe("string");
    expect(typeof football(selection, ola)).toBe("string");
  });

  it.each([
    "Ola Norén aldrig 10+ poäng",
    "Ola Norén offensiva returer Över 2.5",
    "Ola Norén Pts Reb Över 25.5",
    "Ola Norén Över 12.5 poäng (Norrby Bears vinner)",
  ])("basket: %s läses inte", (selection) => {
    expect(typeof nba(selection, ptsCat)).toBe("string");
  });

  it.each([
    "Ola deaths Över 14.5 (Karta 1)",
    "Ola ADR Över 80.5 (Karta 1)",
    "Ola opening kills Över 2.5 (Karta 1)",
    "Ola Över 45.5 % headshots (Karta 1)",
    "Ola Över 14.5 kills (Karta 1) (Norrby Bears vinner)",
  ])("CS2: %s läses inte", (selection) => {
    expect(typeof cs2(selection, killsCat)).toBe("string");
  });

  it("två och minst två blir aldrig över 0,5", () => {
    for (const s of ["Ola Norén två assist", "Ola Norén gör mål (minst två)"]) {
      expect(typeof football(s, ola)).toBe("string");
    }
  });

  it("ensamt NO läses inte när New Orleans spelar: det kan vara laget", () => {
    const event = "New Orleans Pelicans - Söder Hawks";
    for (const selection of ["Ola Norén 10+ poäng - NO", "Ola Norén 10+ poäng: NO", "Ola Norén 10+ poäng (NO)", "NO"]) {
      expect(nba(selection, { ...ptsCat, event })).toBe("marknaden går inte att läsa");
    }
    // Nej utskrivet, och NO i en match utan New Orleans, är fortfarande svaret.
    expect(nba("Ola Norén 10+ poäng - Nej", { ...ptsCat, event })).toMatchObject({ side: "under", line: 9.5 });
    expect(nba("Ola Norén 10+ poäng - NO", ptsCat)).toMatchObject({ side: "under", line: 9.5 });
  });

  it("NO är ett lag, aldrig nej", () => {
    const event = "NO Pelicans - Söder Hawks";
    expect(nba("Ola Norén (NO Pelicans) 10+ poäng", { ...ptsCat, event })).toMatchObject({ row: "nba.points.player", side: "over", line: 9.5, name: "Ola Norén" });
    // Ensamt "(NO)" räknas som svaret nej.
    expect(nba("Ola Norén (NO) 10+ poäng", { ...ptsCat, event })).not.toMatchObject({ side: "over" });
  });

  it.each([
    ["Norrby Bears 1X2", winner],
    ["Norrby Bears (ordinarie tid)", winner],
    ["Över 213.5 poäng (ordinarie tid)", { marketCategory: "Totalt", marketScope: "match" }],
  ] as [string, Partial<BetText>][])("basket: %s räknar utan förlängning och läses inte", (selection, over) => {
    expect(typeof nba(selection, over)).toBe("string");
  });

  it("kategorin Totalt nämner ingen statistik för en spelare", () => {
    expect(football("Ola Norén Över 4.5", { ...ola, marketCategory: "Totalt" })).toBe("statistiken går inte att läsa");
  });

  it("en linje med kategorin Matchvinnare läses inte", () => {
    expect(football("Norrby Bears, Över 2.5 mål", winner)).toBe("texten och fälten säger olika");
  });

  it("namn som också är vardagsord, (Vinnare) och punkter i lagnamn", () => {
    for (const name of ["Max Norén", "Tre Norén"]) {
      expect(nba(`${name} Under 14.5 poäng+returer+assist (inkl. förlängning)`, { marketCategory: "Assists" }))
        .toMatchObject({ row: "nba.pra.player" });
    }
    for (const tail of ["(Vinnare)", "(Vinnare, ord. tid)"]) {
      expect(football(`Norén gör mål: Ja ${tail}`, ola)).toMatchObject({ row: "football.goals.player", side: "over" });
    }
    expect(typeof football("Ola Norén gör mål (Norrby Bears vinnare)", ola)).toBe("string");
    expect(football("S.S. Norrby (fulltid)", { ...winner, event: "S.S. Norrby - Söder Hawks" })).toMatchObject({ side: "home" });
  });

  it("vanliga namnformer", () => {
    for (const name of ["Ola Norén", "Norén, Ola", "Jan-Paul van der Norén", "Ola Norén Jr.", "O. Norén", "Ola al-Norén", "Norén"]) {
      expect(football(`${name} - Över 0.5 skott på mål`, ola)).toMatchObject({ row: "football.sot.player" });
    }
    for (const nick of ["w0la", "olA", "Ola"]) {
      expect(cs2(`Karta 1: ${nick} över 13.5 kills`, killsCat)).toMatchObject({ row: "cs2.kills.player" });
    }
  });
});

describe("betMarket: antal och totalt ersätter inte ett lagnamn", () => {
  it.each([
    ["Totalt antal mål Över 1.5", { marketCategory: "Lagmål" }],
    ["Totalt antal mål Över 1.5", { marketScope: "team" }],
    ["Totalt antal hörnor Över 3.5", { marketScope: "team" }],
    ["Totalt antal mål Över 0.5", { marketScope: "player" }],
    ["Totalt antal kort Över 0.5", { marketScope: "player" }],
  ] as [string, Partial<BetText>][])("%s med %o läses inte", (selection, over) => {
    expect(football(selection, over)).toBe("laget går inte att läsa");
  });

  it.each(["Över 4.5", "Över 2.5", "Över 2.5 kartor"])("CS2: %s blir inte antal kartor med kills eller spelare i fälten", (selection) => {
    expect(typeof cs2(selection, { marketCategory: "Kills" })).toBe("string");
    expect(typeof cs2(selection, { marketScope: "player" })).toBe("string");
  });
});

describe("betMarket: nej i parentes eller versaler", () => {
  it.each([
    ["Ola Norén gör mål (Nej)", "Football"],
    ["Ola Norén 2+ skott på mål (Nej)", "Football"],
    ["3+ mål (Nej)", "Football"],
    ["Norrby Bears 2+ mål (Nej)", "Football"],
    ["Ola Norén 10+ poäng (Nej)", "Basketball"],
    ["Ola 18+ kills Karta 1 (Nej)", "Esports"],
    ["3+ kartor (Nej)", "Esports"],
    ["Ola Norén gör mål: NO", "Football"],
    ["OLA NORÉN TO SCORE: NO", "Football"],
    ["3+ mål: NO", "Football"],
    ["OLA NORÉN 10+ POINTS: NO", "Basketball"],
    ["3+ kartor: NO", "Esports"],
  ])("%s är aldrig över", (selection, sport) => {
    const r = betMarket({ ...base, sport, selection, marketScope: sport === "Basketball" ? "player" : null });
    if (r.ok) expect(r.m.side).toBe("under");
  });

  it("spelarens nej blir under", () => {
    for (const s of ["Ola Norén gör mål (Nej)", "OLA NORÉN TO SCORE: NO", "Ola Norén 2+ skott på mål (Nej)"]) {
      expect(football(s)).toMatchObject({ side: "under", subject: "player" });
    }
    expect(football("Båda lagen gör mål (Nej)")).toMatchObject({ row: "football.btts", side: "no" });
  });

  it("ett ensamt nej gäller båda lagen gör mål", () => {
    for (const s of ["Nej", "Nej (BTTS)"]) expect(football(s, { marketCategory: "BTTS" })).toMatchObject({ row: "football.btts", side: "no" });
  });

  it.each(["Ola Norén gör mål - Ja (Nej)", "Ola Norén inte gör mål (Nej)", "Över 2.5 mål (Nej)", "Norrby Bears (Nej)", "Ola Norén no gör mål"])(
    "%s läses inte",
    (selection) => {
      expect(typeof football(selection, winner)).toBe("string");
      expect(typeof football(selection)).toBe("string");
    },
  );
});

describe("betMarket: namnet som lästes", () => {
  it("följer med för spelare, annars null", () => {
    expect(football("Norén, Ola - 1+ Skott på mål")).toMatchObject({ name: "Norén, Ola" });
    expect(football("Ola Norén gör mål: Nej")).toMatchObject({ name: "Ola Norén" });
    expect(cs2("Karta 1: w0la över 13.5 kills", killsCat)).toMatchObject({ name: "w0la" });
    expect(football("Över 2.5 mål")).toMatchObject({ name: null });
  });

  it.each([
    "Ola Norén PR Över 25.5 poäng",
    "Ola Norén PA Över 25.5 poäng",
    "Ola Norén Per Berg Över 25.5 poäng",
    "Ola Norén, Per Berg Över 25.5 poäng",
  ])("%s är inget namn", (selection) => {
    expect(typeof nba(selection, ptsCat)).toBe("string");
  });

  it("korta versaler först och romerska siffror sist går bra", () => {
    for (const name of ["AJ Norén", "OG Norén Norberg", "Ola Norén III"]) {
      expect(nba(`${name} Över 12.5 poäng`, ptsCat)).toMatchObject({ name });
    }
  });

  it.each(["(OT Bears)", "(ET Bears)", "(CT Bears)"])("%s är inte spelarens lag", (parenthesis) => {
    expect(typeof nba(`Ola Norén ${parenthesis} Över 12.5 poäng`, ptsCat)).toBe("string");
  });

  it("förkortningen av lagets namn går bra", () => {
    for (const [parenthesis, event] of [["(NB Bears)", "Norrby Bears - Söder Hawks"], ["(NOR Bears)", "Norrby Bears - Söder Hawks"], ["(NO Pelicans)", "New Orleans Pelicans - Söder Hawks"]]) {
      expect(nba(`Ola Norén ${parenthesis} Över 12.5 poäng`, { ...ptsCat, event })).toMatchObject({ row: "nba.points.player" });
    }
  });
});
