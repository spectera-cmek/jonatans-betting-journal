import { describe, expect, it } from "vitest";
import type { FixtureRow, Tick } from "../lib/dataset/archive";
import { cs2KillRows, isTrueSingle, legCount, linkFixture, pairEvent, priceBet, type Cs2LineInput, type MatchData, type OwnBet } from "../lib/dataset/link";
import type { PricedRow } from "../lib/dataset/rows";
import type { Side } from "../lib/marketKey";

const f = (id: string, start: string, home = "Norrby Bears", away = "Söder Hawks", extra: Partial<FixtureRow> = {}): FixtureRow => ({
  fixtureId: id,
  sport: "football",
  competition: "premier-league",
  homeId: idOf(home),
  home,
  awayId: idOf(away),
  away,
  start,
  startSource: "true",
  statusId: 2,
  ...extra,
});
const nba = (id: string, start: string) => f(id, start, "Norrby Bears", "Söder Hawks", { sport: "nba", competition: "nba" });

// Samma namn ger samma lag-id, som i arkivet.
const ids = new Map<string, number>();
function idOf(name: string): number {
  if (!ids.has(name)) ids.set(name, ids.size + 1);
  return ids.get(name)!;
}

type Over = Partial<Omit<OwnBet, "placedAt" | "eventAt">> & { placedAt?: string; eventAt?: string | null };
const bet = ({ placedAt = "2026-05-01T12:00:00Z", eventAt = null, ...over }: Over = {}): OwnBet => ({
  id: "b1",
  sport: "Football",
  league: null,
  event: "Norrby Bears vs Söder Hawks",
  homeTeam: null,
  awayTeam: null,
  market: "totals",
  marketCategory: null,
  marketScope: null,
  selection: "Över 2.5",
  selectionSide: "over",
  line: 2.5,
  betType: "single",
  eventKind: "match",
  odds: 1.9,
  closingOdds: null,
  boosted: false,
  legs: null,
  bookmaker: null,
  ...over,
  placedAt: new Date(placedAt),
  eventAt: eventAt ? new Date(eventAt) : null,
});

const linked = (b: OwnBet, fixtures: FixtureRow[]) => {
  const r = linkFixture(b, fixtures);
  return r.ok ? { id: r.fixture.fixtureId, swapped: r.swapped } : r.reason;
};

const NOT_FOUND = "matchen finns inte i arkivet";

describe("linkFixture: matchtid", () => {
  const two = [f("m1", "2026-05-02T18:00:00Z"), f("m2", "2026-05-05T18:00:00Z")];

  it("tar närmaste match när spelet har riktig matchtid", () => {
    expect(linked(bet({ eventAt: "2026-05-05T17:00:00Z" }), two)).toEqual({ id: "m2", swapped: false });
    expect(linked(bet({ eventAt: "2026-05-02T20:00:00Z" }), two)).toEqual({ id: "m1", swapped: false });
  });

  it("matchtiden får skilja högst 36 h", () => {
    const one = [f("m1", "2026-05-03T00:00:00Z")];
    expect(linked(bet({ eventAt: "2026-05-04T12:00:00Z" }), one)).toEqual({ id: "m1", swapped: false });
    expect(linked(bet({ eventAt: "2026-05-04T12:00:00.001Z" }), one)).toBe(NOT_FOUND);
  });

  it("två matcher lika långt från matchtiden ger inget", () => {
    expect(linked(bet({ eventAt: "2026-05-04T06:00:00Z" }), [f("m1", "2026-05-03T06:00:00Z"), f("m2", "2026-05-05T06:00:00Z")]))
      .toBe("lagen möts flera gånger");
  });

  it("lagt efter start ger inget", () => {
    const b = bet({ placedAt: "2026-05-02T18:00:00.001Z", eventAt: "2026-05-02T18:00:00Z" });
    expect(linked(b, two)).toBe("lagt efter start");
  });
});

describe("linkFixture: utan matchtid", () => {
  it("livespel i en serie paras inte med nästa möte", () => {
    const r = linkFixture(
      bet({ placedAt: "2026-05-10T01:30:00Z", eventAt: "2026-05-10T01:30:00Z", sport: "Basketball" }),
      [nba("g3", "2026-05-10T00:00:00Z"), nba("g4", "2026-05-12T00:00:00Z")],
    );
    expect(r).toEqual({ ok: false, reason: "kan vara lagt live" });
  });

  it("gränsen för live är 4 h efter start", () => {
    const fixtures = [f("m1", "2026-05-01T08:00:00Z"), f("m2", "2026-05-03T08:00:00Z")];
    expect(linked(bet(), fixtures)).toBe("kan vara lagt live");
    expect(linked(bet({ placedAt: "2026-05-01T12:00:00.001Z" }), fixtures)).toEqual({ id: "m2", swapped: false });
  });

  it("en match inom sju dagar tas, senare än så inte", () => {
    expect(linked(bet(), [f("m1", "2026-05-08T12:00:00Z")])).toEqual({ id: "m1", swapped: false });
    expect(linked(bet(), [f("m1", "2026-05-08T12:00:00.001Z")])).toBe(NOT_FOUND);
    expect(linked(bet(), [f("m1", "2026-04-28T12:00:00Z")])).toBe(NOT_FOUND);
  });

  it("två möten inom sju dagar utan matchtid ger inget", () => {
    expect(linked(bet(), [f("m1", "2026-05-02T18:00:00Z"), f("m2", "2026-05-05T18:00:00Z")])).toBe("lagen möts flera gånger");
  });

  it("inställda och borttagna matcher räknas inte", () => {
    const off = (statusId: number) => f("x", "2026-05-03T18:00:00Z", undefined, undefined, { statusId });
    for (const statusId of [3, 4]) {
      expect(linked(bet(), [f("m1", "2026-05-02T18:00:00Z"), off(statusId)])).toEqual({ id: "m1", swapped: false });
      expect(linked(bet(), [off(statusId)])).toBe(NOT_FOUND);
    }
  });
});

describe("linkFixture: lag och sport", () => {
  const start = "2026-05-02T18:00:00Z";

  it("omvänd lagordning hittas och märks swapped", () => {
    const m = [f("m1", start)];
    expect(linked(bet({ event: "Söder Hawks vs Norrby Bears" }), m)).toEqual({ id: "m1", swapped: true });
    expect(linked(bet({ homeTeam: "Söder Hawks", awayTeam: "Norrby Bears" }), m)).toEqual({ id: "m1", swapped: true });
  });

  it("borta @ hemma är rak ordning", () => {
    expect(linked(bet({ event: "Söder Hawks @ Norrby Bears" }), [f("m1", start)])).toEqual({ id: "m1", swapped: false });
  });

  it("lika bra åt båda håll räknas som rak", () => {
    expect(linked(bet({ event: "Norrby vs Norrby" }), [f("m1", start, "Norrby Bears", "Norrby Hawks")])).toEqual({
      id: "m1",
      swapped: false,
    });
  });

  it("lag som inte går att läsa", () => {
    expect(linked(bet({ event: "Vinnare av serien" }), [f("m1", start)])).toBe("lagen går inte att läsa");
  });

  it("båda lagen måste likna", () => {
    expect(linked(bet(), [f("m1", start, "Norrby Bears", "Vester Wolves")])).toBe(NOT_FOUND);
  });

  it("bara samma sport, och sport utan arkiv ger skäl", () => {
    expect(linked(bet({ sport: "Basketball" }), [f("m1", start)])).toBe(NOT_FOUND);
    expect(linked(bet({ sport: "Esports" }), [f("m1", start, undefined, undefined, { sport: "cs2" })])).toEqual({
      id: "m1",
      swapped: false,
    });
    for (const sport of ["Tennis", null]) {
      expect(linked(bet({ sport }), [f("m1", start)])).toBe("sporten finns inte i arkivet");
    }
  });

  it("U19 och dam blandas inte med A-laget", () => {
    const senior = [f("m1", start)];
    for (const mark of ["U19", "U-19", "Women", "Dam", "Damer", "(W)", "Female", "fe", "Academy", "Junior", "Youngsters", "Youth", "Reserves", "II", "B", "W", "(d)", "(f)", "(dam)", "(wom)", "Ladies", "NXT"]) {
      expect(linked(bet({ event: `Norrby Bears ${mark} vs Söder Hawks ${mark}` }), senior), mark).toBe(NOT_FOUND);
      expect(linked(bet(), [f("m2", start, `Norrby Bears ${mark}`, `Söder Hawks ${mark}`)]), mark).toBe(NOT_FOUND);
      expect(linked(bet({ event: `Norrby Bears ${mark} vs Söder Hawks` }), senior), mark).toBe(NOT_FOUND);
    }
  });

  it("samma markör skriven på olika sätt paras", () => {
    const women = [f("m1", start, "Norrby Women", "Söder (W)")];
    expect(linked(bet({ event: "Norrby Dam vs Söder Damer" }), women)).toEqual({ id: "m1", swapped: false });
    expect(linked(bet({ event: "Norrby W vs Söder W" }), women)).toEqual({ id: "m1", swapped: false });
    expect(linked(bet({ event: "Norrby U19 vs Söder U19" }), [f("m2", start, "Norrby U-19", "Söder U19")])).toEqual({
      id: "m2",
      swapped: false,
    });
  });

  it("markören följer laget, inte ordningen", () => {
    const m = [f("m1", start, "Norrby Bears II", "Söder Hawks")];
    expect(linked(bet({ event: "Söder Hawks vs Norrby Bears II" }), m)).toEqual({ id: "m1", swapped: true });
    expect(linked(bet({ event: "Norrby Bears vs Söder Hawks II" }), m)).toBe(NOT_FOUND);
  });

  it("w mitt i namnet är ingen markör", () => {
    expect(linked(bet({ event: "W Norrby vs Söder Hawks" }), [f("m1", start, "Norrby", "Söder Hawks")])).toEqual({
      id: "m1",
      swapped: false,
    });
  });

  it("b mitt i namnet är ingen markör", () => {
    expect(linked(bet({ event: "B Norrby vs Söder Hawks" }), [f("m1", start, "Norrby", "Söder Hawks")])).toEqual({
      id: "m1",
      swapped: false,
    });
  });
});

describe("linkFixture: damligor", () => {
  const start = "2026-05-02T18:00:00Z";
  const women = [f("m1", start, "Norrby Women", "Söder Women")];
  const men = [f("m2", start)];

  it("damliga ger båda lagen dammarkören", () => {
    const leagues = ["Women", "Women's Super League", "Womens League", "Dam", "SHL Damer", "Ladies Cup", "Frauen Bundesliga",
      "Liga Femenina", "Première Ligue Féminine", "WSL", "NWSL", "Damallsvenskan", "Kvindeligaen"];
    for (const league of leagues) {
      const b = bet({ league, event: "Norrby vs Söder" });
      expect(linked(b, women), league).toEqual({ id: "m1", swapped: false });
      expect(linked(b, men), league).toBe(NOT_FOUND);
    }
  });

  it("damligor på fler språk och med (W) eller (D) i namnet", () => {
    const leagues = ["Liga Femenino", "Liga MX Femenil", "Brasileiro Feminino", "Coupe Féminines", "Serie A Femminile", "Liga F", "Spain - Liga F",
      "Damallsvenskan", "Damettan", "England WSL", "Allsvenskan (W)", "Allsvenskan (D)", "2025-26-spanish-liga-f", "vrouwen-eredivisie"];
    for (const league of leagues) {
      expect(linked(bet({ league, event: "Norrby vs Söder" }), women), league).toEqual({ id: "m1", swapped: false });
    }
  });

  it("herrligor förblir herrligor", () => {
    for (const league of ["Premier League", "La Liga", "Liga FUTVE", "Liga Portugal", "Serie D", "Group D", "Damac League", "Frauenfeld Cup", "Liga 1 F.C."]) {
      expect(linked(bet({ league }), men), league).toEqual({ id: "m2", swapped: false });
    }
  });

  it("Copa Sudamericana är ingen damliga", () => {
    for (const league of ["Copa Sudamericana", "Amsterdam Cup", null]) {
      expect(linked(bet({ league }), men), String(league)).toEqual({ id: "m2", swapped: false });
    }
  });
});

describe("linkFixture: NBA-förkortningar och andra spel", () => {
  const start = "2026-05-02T18:00:00Z";
  const game = (id: string, home: string, away: string) => f(id, start, home, away, { sport: "nba", competition: "nba" });
  const games = [
    game("okc", "Oklahoma City Thunder", "San Antonio Spurs"),
    game("lal", "Los Angeles Lakers", "Boston Celtics"),
    game("lac", "LA Clippers", "New York Knicks"),
  ];
  const nbaBet = (event: string) => bet({ sport: "Basketball", league: "NBA", event });

  it("förkortningen först i namnet tas bort", () => {
    expect(linked(nbaBet("OKC Thunder vs SA Spurs"), games)).toEqual({ id: "okc", swapped: false });
    expect(linked(nbaBet("LA Lakers vs Boston Celtics"), games)).toEqual({ id: "lal", swapped: false });
    expect(linked(nbaBet("Los Angeles Clippers vs NY Knicks"), games)).toEqual({ id: "lac", swapped: false });
    expect(linked(nbaBet("LA Clippers vs Boston Celtics"), games)).toBe(NOT_FOUND);
  });

  it("utanför arkivet ger skälet först", () => {
    expect(linked(bet({ sport: "Basketball", league: "Euroleague", event: "Utan lag" }), games)).toBe("annan liga än NBA");
    expect(linked(bet({ sport: "Esports", league: "LEC" }), [f("m1", start, undefined, undefined, { sport: "cs2" })]))
      .toBe("annat spel än CS2");
  });
});

describe("linkFixture: flera lagpar", () => {
  const start = "2026-05-02T18:00:00Z";

  it("kortnamn som träffar två lagpar ger inget", () => {
    const fixtures = [f("m1", start, "Norrby Bears", "Söder Hawks"), f("m2", "2026-05-03T18:00:00Z", "Norrby Wolves", "Söder Hawks")];
    expect(linked(bet({ event: "Norrby vs Söder Hawks" }), fixtures)).toBe("flera möjliga matcher");
  });

  it("ett nästan lika lagpar två månader bort stoppar inte", () => {
    const fixtures = [f("m1", start, "Norrby Bears", "Söder Hawks"), f("m2", "2026-07-02T18:00:00Z", "Norrby Wolves", "Söder Hawks")];
    const event = "Norrby vs Söder Hawks";
    expect(linked(bet({ event }), fixtures)).toEqual({ id: "m1", swapped: false });
    expect(linked(bet({ event, eventAt: "2026-05-02T17:00:00Z" }), fixtures)).toEqual({ id: "m1", swapped: false });
  });

  it("ett lagpar minst marginalen bättre vinner", () => {
    const fixtures = [
      f("m1", start, "Norrby Bears Gamla Torg", "Söder Hawks Nya Kajen"),
      f("m2", "2026-05-03T18:00:00Z", "Norrby Bears Gamla Stan", "Söder Hawks Nya Hamnen"),
    ];
    // 1,0 mot 3 av 4 ord på båda sidor, 0,75.
    expect(linked(bet({ event: "Norrby Bears Gamla Stan vs Söder Hawks Nya Hamnen" }), fixtures)).toEqual({ id: "m2", swapped: false });
  });

  it("ett lagpar under marginalen stoppar", () => {
    const fixtures = [
      f("m1", start, "Norrby Bears Gamla Stan", "Söder Hawks"),
      f("m2", "2026-05-03T18:00:00Z", "Norrby Wolves Gamla Stan", "Söder Hawks"),
    ];
    // 1,0 mot (3/4 + 1) / 2 = 0,875 skiljer 0,125: under marginalen.
    expect(linked(bet({ event: "Norrby Bears Gamla Stan vs Söder Hawks" }), fixtures)).toBe("flera möjliga matcher");
    // "Norrby Wolves" når bara 0,5 mot "Norrby Bears Gamla": under tröskeln, alltså inget andra lagpar.
    expect(linked(bet({ event: "Norrby Bears Gamla vs Söder Hawks" }), [fixtures[0], f("m3", start, "Norrby Wolves", "Söder Hawks")]))
      .toEqual({ id: "m1", swapped: false });
  });
});

describe("singlar", () => {
  it("räknar benen, trasig JSON ger 0", () => {
    expect(legCount(null)).toBe(0);
    expect(legCount("[{")).toBe(0);
    expect(legCount('{"a":1}')).toBe(0);
    expect(legCount('[{"a":1},{"a":2}]')).toBe(2);
  });

  it("singel med två ben är ingen singel", () => {
    expect(isTrueSingle({ betType: "single", legs: null })).toBe(true);
    expect(isTrueSingle({ betType: "single", legs: '[{"a":1}]' })).toBe(true);
    expect(isTrueSingle({ betType: "single", legs: '[{"a":1},{"a":2}]' })).toBe(false);
    expect(isTrueSingle({ betType: "combo", legs: null })).toBe(false);
  });
});

describe("pairEvent", () => {
  const match = f("x", "2026-05-02T18:00:00Z");
  const ev = (id: string, start: string, home = "Norrby Bears", away = "Söder Hawks") => ({ id, start, home, away });

  it("parar på lag och tid, även med omvänd ordning", () => {
    expect(pairEvent(match, [ev("1", "2026-05-02T19:00:00Z")], 12)).toEqual({ id: "1", swapped: false });
    expect(pairEvent(match, [ev("1", "2026-05-02T19:00:00Z", "Söder Hawks", "Norrby Bears")], 12)).toEqual({ id: "1", swapped: true });
  });

  it("utanför tidsfönstret eller fel lag ger null", () => {
    expect(pairEvent(match, [ev("1", "2026-05-03T07:00:00Z")], 12)).toBeNull();
    expect(pairEvent(match, [ev("1", "2026-05-02T18:00:00Z", "Norrby Bears", "Västra Owls")], 12)).toBeNull();
  });

  it("annan markör är ett annat lag", () => {
    expect(pairEvent(match, [ev("1", "2026-05-02T18:00:00Z", "Norrby Bears Academy")], 12)).toBeNull();
  });

  it("samma lag två gånger: närmast i tid, lika nära ger null", () => {
    expect(pairEvent(match, [ev("1", "2026-05-02T09:00:00Z"), ev("2", "2026-05-02T18:30:00Z")], 12)).toEqual({ id: "2", swapped: false });
    expect(pairEvent(match, [ev("1", "2026-05-02T16:00:00Z"), ev("2", "2026-05-02T20:00:00Z")], 12)).toBeNull();
  });

  it("två lika bra lagpar ger null", () => {
    const events = [ev("1", "2026-05-02T18:00:00Z"), ev("2", "2026-05-02T18:00:00Z", "Norrby Bears FC", "Söder Hawks")];
    expect(pairEvent(match, events, 12)).toBeNull();
  });
});

/* ------------------------------- priceBet --------------------------------- */

const START = "2026-05-02T18:00:00.000Z";
const CLOSE_AT = "2026-05-02T17:58:00.000Z";
const match = f("m1", START);

type SideSpec = [Side, close: number | null, fair: number | null];
function priced(sides: SideSpec[], over: Partial<PricedRow> = {}): PricedRow {
  return {
    fixtureId: "m1",
    sport: "football",
    competition: "premier-league",
    start: START,
    home: "Norrby Bears",
    away: "Söder Hawks",
    book: "coolbet",
    row: "football.goals",
    period: "full",
    subject: null,
    name: null,
    line: 2.5,
    kind: "measured",
    costPct: 5,
    sides: sides.map(([side, close]) => ({ side, open: close, h24: close, h6: close, h2: close, close, closeAt: close === null ? null : CLOSE_AT })),
    fair: sides.map(([, , fair]) => fair),
    results: sides.map(() => null),
    ...over,
  };
}
const totals = (over: Partial<PricedRow> = {}) => priced([["over", 1.85, 1.95], ["under", 1.95, 2.05]], over);
const players = (...names: string[]) => names.map((name, i) => ({ id: String(i + 1), name }));
const playerRow = (name: string, over: Partial<PricedRow> = {}) =>
  totals({ row: "football.shots.player", subject: "player", name, line: 1.5, ...over });
// Ensidig linje med öppning och stängning, som spelarlinjerna hos Svenska Spel.
const sidesAt = (open: number, close: number): Partial<PricedRow> => ({
  kind: "estimated",
  sides: [{ side: "over", open, h24: null, h6: null, h2: null, close, closeAt: "2026-05-01T17:00:00.000Z" }],
  fair: [Math.round(close * 14) / 10],
});
const shots = (selection = "Ola Norén Över 1.5 skott") =>
  bet({ eventAt: START, selection, marketCategory: "Skott", marketScope: "player", line: 1.5 });
const goals = (over: Over = {}) => bet({ eventAt: START, marketCategory: "Totalt", ...over });

const price = (b: OwnBet, rows: PricedRow[], squad = players("Ola Norén", "Per Berg")) =>
  priceBet(b, [match], () => ({ rows, players: squad }));
const got = (r: ReturnType<typeof price>) => (r.ok ? [r.price.closingSource, r.price.closingOdds] : r.reason);

describe("priceBet: avvisas före matchning", () => {
  it.each([
    [{ betType: "accumulator" }, "inte en singel"],
    [{ legs: "[1,2]" }, "inte en singel"],
    [{ boosted: true }, "boostat spel"],
    [{ closingOdds: 1.8 }, "har redan stängningsodds"],
    [{ eventKind: "outright" }, "långtidsspel"],
    [{ odds: 1.01 }, "oddset är en platshållare (1,01)"],
  ] as [Over, string][])("%o", (over, reason) => {
    expect(got(price(goals(over), [totals()]))).toBe(reason);
  });

  it("marknaden och matchen har egna skäl", () => {
    expect(got(price(goals({ selection: "Norrby Bears går vidare" }), [totals()]))).toBe("marknaden ingår inte");
    expect(got(price(goals({ event: "Östra IF vs Västra BK" }), [totals()]))).toBe(NOT_FOUND);
  });
});

describe("priceBet", () => {
  it("ger rättvist odds, stängningen, bolaget och tiden", () => {
    expect(price(goals(), [totals()])).toMatchObject({
      ok: true,
      price: { closingOdds: 1.95, closingCapturedAt: CLOSE_AT, closingSource: "fair:coolbet", raw: 1.85, book: "coolbet" },
      hit: { fixtureId: "m1", row: "football.goals", period: "full", side: "over", line: 2.5, name: null },
    });
  });

  it("uppmätt hos Coolbet går före uppskattat hos Svenska Spel", () => {
    const rows = [priced([["over", 1.8, 2.1]], { book: "svenskaspel", kind: "estimated" }), totals()];
    expect(got(price(goals(), rows))).toEqual(["fair:coolbet", 1.95]);
    expect(got(price(goals(), [rows[0]]))).toEqual(["est:svenskaspel", 2.1]);
  });

  it("uppmätta bolag i FAIR_ORDER", () => {
    const rows = [totals({ book: "mrgreen" }), totals(), totals({ book: "pinnacle" })];
    expect(got(price(goals(), rows))).toEqual(["fair:pinnacle", 1.95]);
  });

  it("annan linje, sida, period eller lag ger inget pris", () => {
    expect(got(price(goals(), [totals({ line: 3.5 })]))).toBe("linjen saknas hos bolagen");
    expect(got(price(goals(), [priced([["under", 1.9, 2]])]))).toBe("sidan saknas hos bolagen");
    expect(got(price(goals(), [totals({ row: "football.corners" })]))).toBe("marknaden saknas hos bolagen");
    expect(got(price(goals(), [totals({ row: "football.goals.team", subject: "home" })]))).toBe("marknaden saknas hos bolagen");
  });

  it("ingen stängning, inget rättvist pris och odds utanför 10–90 % ger var sitt skäl", () => {
    expect(got(price(goals(), [priced([["over", null, null]])]))).toBe("ingen stängning på linjen");
    expect(got(price(goals(), [priced([["over", 1.8, null]], { kind: null })]))).toBe("priset går inte att räkna rättvist");
    expect(got(price(goals({ odds: 12 }), [priced([["over", 11, 12.5], ["under", 1.05, 1.09]])]))).toBe(
      "sannolikheten ligger utanför 10–90 %",
    );
    expect(got(price(goals({ odds: 1.07 }), [priced([["over", 1.05, 1.09], ["under", 11, 12.5]])]))).toBe(
      "sannolikheten ligger utanför 10–90 %",
    );
  });

  it("faktor över 1,7 skrivs inte och listas", () => {
    for (const odds of [3.2, 1.08]) {
      expect(price(goals({ odds }), [totals()])).toMatchObject({ ok: false, reason: "oddset skiljer över 1,7 gånger från bolagets", check: true });
    }
    // Kontrollistan visar bästa priset när spelet lades.
    expect(price(goals({ odds: 4, placedAt: PLACED }), [quoted([[DAY_BEFORE, 1.8, 1], [LATER, 1.9, 1]])])).toMatchObject({ check: true, raw: 1.9, best: 1.8 });
    expect(price(goals({ odds: 3.14 }), [totals()]).ok).toBe(true);
  });

  it("lagt efter den tid priserna räknas mot ger inget, fast arkivet säger senare start", () => {
    const early = [totals({ start: "2026-05-02T17:45:00.000Z" })];
    expect(got(price(goals({ placedAt: "2026-05-02T17:50:00Z" }), early))).toBe("lagt efter start");
  });

  it("match utan facit eller utan hämtade priser ger källans skäl", () => {
    expect(priceBet(goals(), [match], () => "resultat saknas för matchen")).toMatchObject({ ok: false, reason: "resultat saknas för matchen" });
    expect(got(price(goals(), []))).toBe("inga priser i matchen");
  });
});

describe("priceBet: omvänd lagordning", () => {
  const ah = priced([["home", 1.9, 2], ["away", 1.9, 2.01]], { row: "football.ah", line: -4.5 });
  const reversed = (over: Over) =>
    goals({ event: "Söder Hawks vs Norrby Bears", market: "spreads", marketCategory: "Handikapp", selectionSide: null, line: null, ...over });

  it("bortalaget först i spelet: +4,5 på bortalaget möter hemmalagets −4,5", () => {
    const r = price(reversed({ selection: "Söder Hawks +4.5" }), [ah]);
    expect(got(r)).toEqual(["fair:coolbet", 2.01]);
    expect(r).toMatchObject({ hit: { side: "away", line: -4.5 } });
  });

  it("och hemmalagets −4,5 står kvar som det är", () => {
    expect(got(price(reversed({ selection: "Norrby Bears -4.5" }), [ah]))).toEqual(["fair:coolbet", 2]);
    expect(got(price(reversed({ selection: "Norrby Bears +4.5" }), [ah]))).toBe("linjen saknas hos bolagen");
  });

  it("lagmål och vinnare följer laget", () => {
    const team = (subject: "home" | "away", fair: number) =>
      priced([["over", 1.9, fair], ["under", 1.9, 2]], { row: "football.goals.team", subject, line: 1.5 });
    const b = reversed({ selection: "Söder Hawks över 1.5 mål", market: "totals", marketCategory: "Lagmål", line: 1.5, selectionSide: "over" });
    expect(got(price(b, [team("home", 2.5), team("away", 2.2)]))).toEqual(["fair:coolbet", 2.2]);

    const h2h = priced([["home", 2.4, 2.6], ["draw", 3.3, 3.6], ["away", 2.8, 3]], { row: "football.h2h", line: null });
    const win = reversed({ selection: "Söder Hawks", market: "h2h", marketCategory: "Matchvinnare", odds: 3 });
    expect(got(price(win, [h2h]))).toEqual(["fair:coolbet", 3]);
  });
});

describe("priceBet: spelare", () => {
  it("träffar spelaren hur namnet än står hos bolaget", () => {
    expect(got(price(shots(), [playerRow("Norén, Ola")]))).toEqual(["fair:coolbet", 1.95]);
    expect(got(price(shots("O. Norén Över 1.5 skott"), [playerRow("Norén, Ola")]))).toEqual(["fair:coolbet", 1.95]);
  });

  it("två spelare med samma efternamn ger inget pris", () => {
    const squad = players("Ola Norén", "Olof Norén");
    const rows = [playerRow("Norén, Ola"), playerRow("Norén, Olof")];
    expect(got(price(shots("Norén Över 1.5 skott"), rows, squad))).toBe("flera spelare passar namnet");
    expect(got(price(shots("O. Norén Över 1.5 skott"), rows, squad))).toBe("flera spelare passar namnet");
  });

  it("räknar alla spelare i matchen, även utan odds på linjen", () => {
    expect(got(price(shots("O. Norén Över 1.5 skott"), [playerRow("Norén, Ola")], players("Ola Norén", "Olof Norén")))).toBe(
      "flera spelare passar namnet",
    );
    const rows = [playerRow("Norén, Ola"), playerRow("Norén, Olof", { row: "football.sot.player" })];
    expect(got(price(shots("O. Norén Över 1.5 skott"), rows, players("Per Berg")))).toBe("flera spelare passar namnet");
  });

  it("samma spelare men annan linje ger inget pris", () => {
    expect(got(price(shots(), [playerRow("Norén, Ola", { line: 0.5 })]))).toBe("linjen saknas hos bolagen");
  });

  it("övriga skäl för spelare", () => {
    expect(got(price(shots(), [playerRow("Berg, Per")]))).toBe("spelaren har inga odds på marknaden");
    expect(got(price(shots("Nils Ek Över 1.5 skott"), [playerRow("Norén, Ola")]))).toBe("spelaren hittas inte i matchen");
    expect(got(price(shots(), [playerRow("Norén, Ola")], []))).toBe("spelarlistan saknas för matchen");
  });
});

describe("priceBet: kupongens marknadsrubrik", () => {
  const slip = (market: string) => JSON.stringify([{ selection: "x", event: `Norrby Bears v Söder Hawks (${market})`, market }]);
  const WRONG = "kupongens marknadsrubrik säger något annat";
  const rows = [playerRow("Norén, Ola", { row: "football.sot.player" })];
  const sot = (market: string) =>
    got(price(goals({ selection: "Ola Norén Över 1.5 skott på mål", marketCategory: "Skott på mål", marketScope: "player", line: 1.5, legs: slip(market) }), rows));

  it.each(["Spelare - Skott på mål", "Skott på mål från spelaren (Opta)", "Spelarens antal skott på mål"])("%s går bra", (market) => {
    expect(sot(market)).toEqual(["fair:coolbet", 1.95]);
  });

  it.each(["Spelare - Nickade skott på mål", "1:a halvlek - Spelare - Skott på mål", "Skott på mål utanför straffområdet", "Spelare - Skott på"])(
    "%s är en annan marknad",
    (market) => {
      expect(sot(market)).toBe(WRONG);
    },
  );

  it("ersättarmarknaden och förstärkta odds har egna skäl", () => {
    expect(sot("Spelare eller deras ersättare - Skott på mål")).toBe("spelare eller ersättare");
    expect(sot("Spelare - Skott på mål – Förstärkta odds")).toBe("boostat spel");
  });

  it.each(["Bortalag - Totalt antal hörnor 3-vägs", "1:a halvlek - Hörnor - Asian", "Flest hörnor"])("matchens hörnor är inte %s", (market) => {
    const b = goals({ selection: "Över 9.5", marketCategory: "Hörnor", line: 9.5, legs: slip(market) });
    expect(got(price(b, [totals({ row: "football.corners", line: 9.5 })]))).toBe(WRONG);
  });

  it("2- vägs skrivs på flera sätt, kartvinnaren är inte matchvinnaren", () => {
    const cs2 = [f("m1", START, "Norrby Bears", "Söder Hawks", { sport: "cs2", competition: "cs2" })];
    const h2h = [priced([["home", 1.8, 1.9], ["away", 2, 2.11]], { row: "cs2.h2h", sport: "cs2", line: null })];
    const win = (market: string) =>
      got(
        priceBet(
          bet({ sport: "Esports", eventAt: START, selection: "Norrby Bears", market: "h2h", marketCategory: "Matchvinnare", line: null, selectionSide: null, legs: slip(market) }),
          cs2,
          () => ({ rows: h2h, players: [] }),
        ),
      );
    expect(win("Matchvinnare (2- vägs)")).toEqual(["fair:coolbet", 1.9]);
    expect(win("Matchvinnare (2 -vägs)")).toEqual(["fair:coolbet", 1.9]);
    expect(win("Karta 1 - Vinnare (2-vägs)")).toBe(WRONG);
  });

  it("en hel linje utan ordet asiatisk kan vara trevägs", () => {
    const rows = [quoted([["2026-05-01T08:00:00Z", 1.85, 1]], "over", { row: "football.corners", line: 10, fair: [1.95] })];
    const b = (selection: string, market: string) => goals({ selection, marketCategory: "Hörnor", line: 10, legs: slip(market) });
    expect(got(price(b("Över 10.0", "Hörnor"), rows))).toBe("heltalslinje, kan vara trevägs");
    expect(got(price(b("Över 10.0", "Antal hörnor - Asian"), rows))).toEqual(["fair:coolbet", 1.95]);
  });

  it("utan rubrik gäller spelets text", () => {
    expect(got(price(goals({ legs: "[]" }), [totals()]))).toEqual(["fair:coolbet", 1.95]);
    expect(got(price(goals({ legs: JSON.stringify([{ selection: "x", market: null }]) }), [totals()]))).toEqual(["fair:coolbet", 1.95]);
  });
});

describe("priceBet: skott och skott på mål förväxlade", () => {
  const WRONG = "oddset passar den andra skottmarknaden bättre";
  const sotBet = (odds: number) =>
    goals({ selection: "Ola Norén Över 1.5 skott på mål", marketCategory: "Skott på mål", marketScope: "player", line: 1.5, odds });
  it("flaggar spelet när oddset är skott totalt", () => {
    const rows = [
      playerRow("Norén, Ola", { row: "football.sot.player", ...sidesAt(9, 3.7) }),
      playerRow("Norén, Ola", { row: "football.shots.player", ...sidesAt(2.65, 1.42) }),
    ];
    const r = price(sotBet(2.45), rows);
    expect(r).toMatchObject({ ok: false, reason: WRONG, check: true });
    const own = { ...quoted([[DAY_BEFORE, 9, 1], [LATER, 3.7, 1]], "over", { row: "football.sot.player", subject: "player", name: "Norén, Ola", line: 1.5 }) };
    expect(price({ ...sotBet(2.45), placedAt: new Date(PLACED) }, [own, rows[1]])).toMatchObject({ reason: WRONG, check: true, best: 9 });
  });

  it("priset står kvar när oddset passar den egna marknaden", () => {
    const rows = [
      playerRow("Norén, Ola", { row: "football.sot.player", ...sidesAt(2.8, 2.3) }),
      playerRow("Norén, Ola", { row: "football.shots.player", ...sidesAt(1.37, 1.3) }),
    ];
    expect(price(sotBet(2.1), rows).ok).toBe(true);
  });
});

// Priserna före start som [tid, odds, aktiv], så som readMatch lämnar dem till priceBet.
type Ticks = [string, number, 0 | 1][];
const quoted = (ticks: Ticks, side: Side = "over", over: Partial<PricedRow> = {}): PricedRow => {
  const close = ticks.at(-1)![1];
  return totals({
    sides: [
      { side, open: ticks[0][1], h24: null, h6: null, h2: null, close, closeAt: CLOSE_AT, ticks: ticks.map(([at, odds, on]) => [Date.parse(at), odds, on]) },
    ],
    fair: [Math.round(close * 105) / 100],
    ...over,
  });
};
const DAY_BEFORE = "2026-05-01T08:00:00Z";
const PLACED = "2026-05-02T10:00:00Z";
const LATER = "2026-05-02T15:00:00Z";

describe("priceBet: oddset mot priset när spelet lades", () => {
  const HIGH = "oddset är högre än alla bolags pris";
  const at = (odds: number, rows: PricedRow[], over: Over = {}) => price(goals({ odds, placedAt: PLACED, ...over }), rows);

  it("mer än 10 % över bästa priset går till kontrollistan med priset", () => {
    const rows = [quoted([[DAY_BEFORE, 1.8, 1], [LATER, 2.4, 1]])];
    expect(at(2, rows)).toMatchObject({ ok: false, reason: HIGH, check: true, best: 1.8 });
    expect(at(1.98, rows).ok).toBe(true);
  });

  it("ett annat bolags högre pris räcker, lägre odds stoppas aldrig", () => {
    const rows = [quoted([[DAY_BEFORE, 1.8, 1]]), quoted([[DAY_BEFORE, 2.2, 1]], "over", { book: "mrgreen" })];
    expect(at(2.3, rows).ok).toBe(true);
    expect(at(1.5, rows).ok).toBe(true);
  });

  it("indraget vid läggningen: högsta aktiva priset från öppning till start gäller", () => {
    const rows = [quoted([["2026-05-02T11:00:00Z", 1.9, 1], [LATER, 2.1, 1]])];
    expect(at(2.3, rows).ok).toBe(true);
    expect(at(2.4, rows)).toMatchObject({ reason: HIGH, best: 2.1 });
  });

  it("samma bolags andra marknad på linjen räknas med, men bara spelets sida", () => {
    const ticks: Tick[] = [[Date.parse(DAY_BEFORE), 2.2, 1]];
    const rows = (side: Side) => [{ ...quoted([[DAY_BEFORE, 1.8, 1]]), parallel: [{ side, ticks }] }];
    expect(at(2.3, rows("over"))).toMatchObject({ ok: true, best: 2.2 });
    expect(at(2.3, rows("under"))).toMatchObject({ reason: HIGH, best: 1.8 });
  });

  it("Smarkets är en börs och prövas inte", () => {
    expect(at(2.4, [quoted([[DAY_BEFORE, 1.8, 1]])], { bookmaker: "Smarkets" }).ok).toBe(true);
  });
});

describe("priceBet: linjer som kastats som trasiga", () => {
  const THROWN = "bolagets linjer är kastade";
  const at = (b: OwnBet, rows: PricedRow[], broken: PricedRow[]) => priceBet(b, [match], () => ({ rows, broken, players: players("Ola Norén", "Per Berg") }));
  const high = goals({ odds: 2.3, placedAt: PLACED });
  const kept = [quoted([[DAY_BEFORE, 1.8, 1]])];

  it("bästa priset kan ha legat på en kastad linje: det sägs, i stället för att oddset är för högt", () => {
    expect(at(high, kept, [totals({ book: "nordicbet" })])).toMatchObject({ ok: false, reason: THROWN, check: true, best: 1.8 });
    expect(at(high, kept, [totals({ book: "nordicbet", line: 3.5 })])).toMatchObject({ reason: "oddset är högre än alla bolags pris" });
    expect(at(goals({ odds: 1.9, placedAt: PLACED }), kept, [totals({ book: "nordicbet" })]).ok).toBe(true);
  });

  it("finns linjen bara bland de kastade är det skälet", () => {
    const broken = [playerRow("Norén, Ola", { book: "nordicbet" })];
    expect(got(at(shots(), [totals()], broken))).toBe(THROWN);
    expect(got(at(shots(), [playerRow("Berg, Per")], broken))).toBe(THROWN);
    expect(got(at(shots(), [playerRow("Norén, Ola", { line: 0.5 })], broken))).toBe(THROWN);
    expect(got(at(shots(), [playerRow("Norén, Ola", { line: 0.5 })], [playerRow("Berg, Per")]))).toBe("linjen saknas hos bolagen");
  });
});

describe("priceBet: hela asiatiska linjer", () => {
  const corners = (odds: number) =>
    goals({ selection: "Över 10.0 (Asian Total)", marketCategory: "Hörnor", line: 10, odds, placedAt: PLACED });
  const line = (l: number, odds: number, over: Partial<PricedRow> = {}) =>
    quoted([[DAY_BEFORE, odds, 1]], "over", { row: "football.corners", line: l, ...over });
  const rows = [line(9.5, 1.6), line(9.75, 1.7), line(10, 1.85), line(10.5, 2.15)];

  it("oddset som passar linjen får pris", () => {
    expect(price(corners(1.85), rows).ok).toBe(true);
  });

  it("oddset som passar en grannlinje går till kontrollistan", () => {
    expect(price(corners(2), rows)).toMatchObject({ ok: false, reason: "oddset passar en annan linje bättre", check: true });
  });

  it("grannen räknas bara hos ett bolag som har linjen", () => {
    expect(price(corners(2), [line(10, 1.85), line(10.5, 2.15, { book: "mrgreen" })]).ok).toBe(true);
  });

  it("utan pris på linjen när spelet lades går det inte att kontrollera", () => {
    const late = [quoted([[LATER, 1.85, 1]], "over", { row: "football.corners", line: 10 })];
    expect(price(corners(1.85), late)).toMatchObject({ reason: "hela linjen går inte att kontrollera", check: true });
  });
});

describe("priceBet: täckning", () => {
  it("borttaget för hand prissätts inte igen", () => {
    expect(got(price(goals({ closingSource: "manual" }), [totals()]))).toBe("priset är borttaget för hand");
    expect(got(price(goals({ closingSource: "legacy" }), [totals()]))).toEqual(["fair:coolbet", 1.95]);
  });

  it("sporten Fotboll är fotboll, Amerikansk fotboll är det inte", () => {
    expect(got(price(goals({ sport: "Fotboll" }), [totals()]))).toEqual(["fair:coolbet", 1.95]);
    expect(got(price(goals({ sport: "Amerikansk fotboll" }), [totals()]))).toBe("sporten finns inte i arkivet");
  });

  it("antal kartor läses med kupongens rubrik", () => {
    const cs2 = [f("m1", START, "Norrby Bears", "Söder Hawks", { sport: "cs2", competition: "cs2" })];
    const b = bet({
      sport: "Esports",
      eventAt: START,
      selection: "Över 2.5",
      marketCategory: "Totalt",
      line: 2.5,
      selectionSide: "over",
      legs: JSON.stringify([{ market: "Antal kartor" }]),
    });
    const r = priceBet(b, cs2, () => ({ rows: [totals({ row: "cs2.maps", sport: "cs2" })], players: [] }));
    expect(got(r)).toEqual(["fair:coolbet", 1.95]);
  });
});

/* ------------------------------- CS2-kills -------------------------------- */

describe("cs2KillRows", () => {
  const cs2 = f("m1", START, "Norrby Bears", "Söder Hawks", { sport: "cs2", competition: "cs2" });
  const line = (createdAt: string, over: Partial<Cs2LineInput> = {}): Cs2LineInput => ({
    matchId: 1,
    market: "kills",
    scope: "map1",
    player: "w0la",
    line: 15.5,
    overOdds: 1.8,
    underOdds: 1.9,
    createdAt: new Date(createdAt),
    ...over,
  });
  const placed = new Date("2026-05-02T12:00:00Z");

  it("sista linjen före start, båda sidorna, märkt uppskattad", () => {
    const rows = cs2KillRows(cs2, [line("2026-05-02T13:00:00Z"), line("2026-05-02T14:00:00Z", { overOdds: 1.7, underOdds: 2 })], placed);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ book: "unibet", row: "cs2.kills.player", period: "map1", subject: "player", name: "w0la", line: 15.5, kind: "estimated", start: START });
    expect(rows[0].sides.map((s) => [s.side, s.close, s.closeAt])).toEqual([
      ["over", 1.7, "2026-05-02T14:00:00.000Z"],
      ["under", 2, "2026-05-02T14:00:00.000Z"],
    ]);
    expect(1 / rows[0].fair[0]! + 1 / rows[0].fair[1]!).toBeCloseTo(1, 2);
  });

  it("bara den senast sparade linjen per spelare, karta och marknad är sista pris", () => {
    const moved = [line("2026-05-02T13:00:00Z"), line("2026-05-02T14:00:00Z", { line: 16.5 })];
    expect(cs2KillRows(cs2, moved, placed).map((r) => r.line)).toEqual([16.5]);
    // Två linjer i samma hämtning gäller båda.
    const both = [line("2026-05-02T14:00:00Z"), line("2026-05-02T14:00:00Z", { line: 16.5 })];
    expect(cs2KillRows(cs2, both, placed).map((r) => r.line).sort()).toEqual([15.5, 16.5]);
  });

  const lines = (rows: PricedRow[]) => rows.map((r) => [r.line, r.sides[0].close, r.sides[0].closeAt]).sort();

  it("sparningar inom fem minuter är samma hämtning", () => {
    const save = [line("2026-05-02T14:00:00.000Z"), line("2026-05-02T14:04:59.000Z", { line: 16.5 })];
    expect(cs2KillRows(cs2, save, placed).map((r) => r.line).sort()).toEqual([15.5, 16.5]);
    const later = [line("2026-05-02T14:00:00.000Z"), line("2026-05-02T14:05:01.000Z", { line: 16.5 })];
    expect(cs2KillRows(cs2, later, placed).map((r) => r.line)).toEqual([16.5]);
  });

  it("en linje med oförändrade odds sparas inte om, men ligger kvar till nästa hämtning", () => {
    const at = "2026-05-02T14:00:00.000Z";
    const saves = [line("2026-05-02T11:00:00Z", { overOdds: 1.7 }), line("2026-05-02T11:00:00Z", { line: 16.5 }), line(at, { line: 16.5, overOdds: 2 })];
    // Båda är bekräftade efter att spelet lades, fast 15,5 bara sparades före.
    expect(lines(cs2KillRows(cs2, saves, placed))).toEqual([[15.5, 1.7, at], [16.5, 2, at]]);
  });

  it("en ny linje betyder att stegen flyttats: de gamla som inte sparades om är borta", () => {
    const saves = [
      line("2026-05-02T13:00:00Z", { line: 14.5 }),
      line("2026-05-02T13:00:00Z"),
      line("2026-05-02T14:00:00Z", { overOdds: 1.7 }),
      line("2026-05-02T14:00:00Z", { line: 16.5 }),
    ];
    expect(cs2KillRows(cs2, saves, placed).map((r) => r.line).sort()).toEqual([15.5, 16.5]);
  });

  it("alla sparade priser på linjen följer med till kontrollen mot oddset", () => {
    const rows = cs2KillRows(cs2, [line("2026-05-02T11:00:00Z", { overOdds: 2.1 }), line("2026-05-02T13:00:00Z")], placed);
    expect(rows[0].sides[0].ticks).toEqual([
      [Date.parse("2026-05-02T11:00:00Z"), 2.1, 1],
      [Date.parse("2026-05-02T13:00:00Z"), 1.8, 1],
    ]);
  });

  it("killslinje sparad före spelet används inte", () => {
    expect(cs2KillRows(cs2, [line("2026-05-02T11:59:00Z")], placed)).toEqual([]);
  });

  it("äldre än 12 h före start, efter start eller ensidig används inte", () => {
    const early = new Date("2026-05-02T01:00:00Z");
    expect(cs2KillRows(cs2, [line("2026-05-02T05:59:00Z")], early)).toEqual([]);
    expect(cs2KillRows(cs2, [line("2026-05-02T06:00:00Z")], early)).toHaveLength(1);
    expect(cs2KillRows(cs2, [line(START)], placed)).toEqual([]);
    expect(cs2KillRows(cs2, [line("2026-05-02T13:00:00Z", { underOdds: 0 })], placed)).toEqual([]);
  });

  it("priset går att slå upp för ett spel", () => {
    const rows = cs2KillRows(cs2, [line("2026-05-02T13:00:00Z")], placed);
    const b = bet({ sport: "Esports", eventAt: START, selection: "w0la Över 15.5 kills (karta 1)", marketCategory: "Kills", marketScope: "player", line: 15.5, odds: 1.85 });
    const r = priceBet(b, [cs2], () => ({ rows, players: players("w0la") }));
    expect(r).toMatchObject({ ok: true, price: { closingSource: "est:unibet", book: "unibet", raw: 1.8 } });
  });
});
