import { describe, expect, it } from "vitest";
import type { FixtureRow } from "../lib/dataset/archive";
import { isTrueSingle, legCount, linkFixture, pairEvent, type OwnBet } from "../lib/dataset/link";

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
