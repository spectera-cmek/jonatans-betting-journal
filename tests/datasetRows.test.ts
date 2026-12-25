import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requireJson, writeJson, type FixtureRow, type RawBooks, type RawMatch, type Tick } from "../lib/dataset/archive";
import type { Facit, PlayerFacit } from "../lib/dataset/facit";
import { readMatch } from "../lib/dataset/match";
import {
  buildRows,
  closing,
  effectiveStart,
  fromCsv,
  mergeRaw,
  toCsv,
  type LineRow,
  type PricedRow,
} from "../lib/dataset/rows";
import { dropBroken } from "../lib/dataset/outliers";
import type { OpMarket } from "../lib/oddspapi";

const START = "2026-05-02T18:00:00.000Z";
const start = Date.parse(START);
const t = (minutes: number) => start + minutes * 60_000;

const fixture: FixtureRow = {
  fixtureId: "f1",
  sport: "football",
  competition: "premier-league",
  homeId: 1,
  home: "Norrby Bears",
  awayId: 2,
  away: "Söder Hawks",
  start: START,
  startSource: "true",
  statusId: 2,
};

const market = (marketId: number, marketType: string, outcomes: string[], o: Partial<OpMarket> = {}): [number, OpMarket] => [
  marketId,
  {
    marketId,
    marketName: marketType,
    playerProp: marketType.startsWith("player"),
    sportId: 10,
    handicap: 0,
    period: marketType.startsWith("player") ? "result" : "fulltime",
    marketType,
    outcomes: outcomes.map((outcomeName, i) => ({ outcomeId: marketId * 10 + i, outcomeName })),
    ...o,
  },
];

const catalog = new Map<number, OpMarket>([
  market(1, "1x2", ["1", "X", "2"]),
  market(2, "totals", ["Under", "Over"], { handicap: 2.5 }),
  market(3, "spreads", ["1", "2"], { handicap: -1.25 }),
  market(4, "playertotals-shotsongoal", ["Over", "Under"], { handicap: 0.5 }),
  market(5, "players-shotsongoal", ["0", "1+", "2+"]),
  market(6, "totals-bookings", ["Over", "Under"], { handicap: 3.5 }),
  market(7, "players-cards", ["Yes", "No"]),
  market(8, "totals-corners", ["Over", "Under"], { handicap: 9.5 }),
  market(9, "playertotals-shots", ["Over"], { handicap: 1.5 }),
  market(10, "playertotals-foulscommitted", ["Over"], { handicap: 1.5 }),
]);

/** bolag → marknad → utfallets namn → spelare → pris */
function books(spec: Record<string, Record<number, Record<string, Record<string, number | Tick[]>>>>): RawBooks {
  const out: RawBooks = {};
  for (const [book, markets] of Object.entries(spec)) {
    for (const [marketId, outcomes] of Object.entries(markets)) {
      for (const [name, players] of Object.entries(outcomes)) {
        const id = catalog.get(Number(marketId))!.outcomes.find((o) => o.outcomeName === name)!.outcomeId;
        for (const [player, price] of Object.entries(players)) {
          ((((out[book] ??= {})[marketId] ??= {})[String(id)] ??= {}))[player] =
            typeof price === "number" ? [[t(-60), price, 1]] : price;
        }
      }
    }
  }
  return out;
}

const raw = (b: RawBooks, group = 0, over: Partial<FixtureRow> = {}): RawMatch => ({
  v: 1,
  fixture: { ...fixture, ...over },
  group,
  fetchedAt: START,
  books: b,
});

const player = (name: string, stats: Record<string, number>, o: Partial<PlayerFacit> = {}): PlayerFacit => ({
  name,
  id: name,
  side: "home",
  started: true,
  played: true,
  stats,
  ...o,
});

const facit = (o: Partial<Facit> = {}): Facit => ({
  v: 1,
  fixtureId: "f1",
  source: "espn",
  sourceId: "1",
  sourceStart: START,
  skip: null,
  score: { home: 2, away: 1 },
  team: { corners: { home: 7, away: 2 }, yellow: { home: 3, away: 2 }, red: { home: 0, away: 0 } },
  players: [
    player("Ola Norén", { shotsOnTarget: 2, shots: 3, fouls: 1, yellow: 1, red: 0 }),
    player("Per Berg", { shotsOnTarget: 1, shots: 1, fouls: 0, yellow: 0, red: 0 }, { started: false }),
    player("Nils Ek", {}, { played: false }),
  ],
  maps: [],
  ...o,
});

const names = new Map([
  ["11", "Norén, Ola"],
  ["12", "Berg, Per"],
  ["13", "Ek, Nils"],
  ["14", "O. Norén"],
  ["15", "Ola Norén"],
]);

const build = (b: RawBooks, f: Facit | null = facit()) => buildRows(raw(b), catalog, names, f, null);
const only = (rows: LineRow[]) => {
  expect(rows).toHaveLength(1);
  return rows[0];
};

describe("closing", () => {
  it("stängning: öppen linje, linje som drogs 8 min före, linje som drogs 12 min före", () => {
    expect(closing([[t(-60), 1.9, 1]], start)?.price).toBe(1.9);
    expect(closing([[t(-60), 1.9, 1], [t(-8), 1.9, 0]], start)?.price).toBe(1.9);
    expect(closing([[t(-60), 1.9, 1], [t(-12), 1.9, 0]], start)).toBeNull();
  });

  it("räknar från när linjen drogs, inte från senaste raden, och aldrig priser efter start", () => {
    expect(closing([[t(-60), 1.9, 1], [t(-12), 1.9, 0], [t(-2), 1.9, 0]], start)).toBeNull();
    expect(closing([[t(-60), 1.9, 1], [t(-10), 1.002, 0]], start)).toEqual({ price: 1.9, at: t(-60) });
    expect(closing([[t(-60), 1.9, 1], [t(0), 3.5, 1]], start)?.price).toBe(1.9);
    expect(closing([[t(-60), 1.9, 0]], start)).toBeNull();
    expect(closing([], start)).toBeNull();
  });
});

describe("effectiveStart", () => {
  const cs2 = { ...fixture, sport: "cs2" as const };
  it("CS2 tar den tidigaste tiden", () => {
    const early = facit({ source: "cs2", sourceStart: "2026-05-02T17:00:00Z" });
    expect(effectiveStart(cs2, early, null)).toBe(t(-60));
    expect(effectiveStart(cs2, facit({ sourceStart: "2026-05-02T19:00:00Z" }), null)).toBe(start);
    expect(effectiveStart(cs2, null, "2026-05-02T17:30:00Z")).toBe(t(-30));
    expect(effectiveStart(cs2, null, null)).toBe(start);
  });

  it("fotboll tar också den tidigaste tiden", () => {
    expect(effectiveStart(fixture, facit({ sourceStart: "2026-05-02T17:59:00Z" }), null)).toBe(t(-1));
    expect(effectiveStart(fixture, facit({ sourceStart: "2026-05-02T20:00:00Z" }), null)).toBe(start);
    expect(effectiveStart(fixture, facit({ sourceStart: null }), null)).toBe(start);
    // CS2-databasens tid gäller bara CS2.
    expect(effectiveStart(fixture, null, "2026-05-02T17:00:00Z")).toBe(start);
  });

  it("NBA tar OddsPapis avkast, utom när den ligger mer än 30 minuter efter källans", () => {
    const nba = { ...fixture, sport: "nba" as const };
    const source = (sourceStart: string) => facit({ source: "nba", sourceStart });
    expect(effectiveStart(nba, source("2026-05-02T17:40:00Z"), null)).toBe(start);
    expect(effectiveStart(nba, source("2026-05-02T17:30:00Z"), null)).toBe(start);
    expect(effectiveStart(nba, source("2026-05-02T17:29:00Z"), null)).toBe(t(-31));
    expect(effectiveStart(nba, source("2026-05-02T19:00:00Z"), null)).toBe(start);
  });
});

describe("buildRows", () => {
  describe("linje som dras in på utsatt tid", () => {
    // Utsatt tid t(-11), avkast t(0): så ser NBA ut hos bolag som stänger på utsatt tid.
    const nba = { sport: "nba" as const };
    const scheduled = facit({ source: "nba", sourceStart: new Date(t(-11)).toISOString() });
    const close = (series: Tick[], over: Partial<FixtureRow> = nba, f: Facit = scheduled) =>
      only(buildRows(raw(books({ coolbet: { 2: { Over: { "0": series } } } }), 0, over), catalog, names, f, null)).sides[0].close;

    it("indragen på utsatt tid ger priset, fast avkasten kom 11 minuter senare", () => {
      expect(close([[t(-60), 2.0, 1], [t(-11), 2.0, 0]])).toBe(2.0);
    });

    it("indragen 15 minuter före utsatt tid ger ingen stängning", () => {
      expect(close([[t(-60), 2.0, 1], [t(-26), 2.0, 0]])).toBeNull();
    });

    it("ett pris mellan utsatt tid och avkast räknas när linjen ligger ute", () => {
      expect(close([[t(-60), 2.0, 1], [t(-5), 2.2, 1]])).toBe(2.2);
    });

    it("fotboll och CS2 räknar mot den tid priserna räknas mot, som förut", () => {
      for (const sport of ["football", "cs2"] as const) {
        const early = facit({ sourceStart: new Date(t(-11)).toISOString() });
        expect(close([[t(-60), 2.0, 1], [t(-23), 2.0, 0]], { sport }, early)).toBeNull();
        expect(close([[t(-60), 2.0, 1], [t(-20), 2.0, 0]], { sport }, early)).toBe(2.0);
      }
    });
  });

  it("en rad per linje och bolag med pris vid öppning, 24 h, 6 h, 2 h och stängning", () => {
    const series: Tick[] = [[t(-30 * 60), 2.0, 1], [t(-7 * 60), 2.1, 1], [t(-3 * 60), 2.2, 1], [t(-30), 2.3, 1]];
    const row = only(build(books({ coolbet: { 2: { Over: { "0": series }, Under: { "0": 1.7 } } } })));
    expect(row).toMatchObject({
      fixtureId: "f1",
      start: START,
      home: "Norrby Bears",
      book: "coolbet",
      row: "football.goals",
      period: "full",
      subject: null,
      name: null,
      line: 2.5,
    });
    expect(row.sides[0]).toEqual({ side: "over", open: 2.0, h24: 2.0, h6: 2.1, h2: 2.2, close: 2.3, closeAt: new Date(t(-30)).toISOString() });
    expect(row.sides[1]).toMatchObject({ side: "under", open: 1.7, h24: null, close: 1.7 });
    expect(row.results).toEqual(["win", "loss"]);
  });

  it("stängningen räknas mot källans tid när arkivet är för sent", () => {
    const series: Tick[] = [[t(-120), 2.0, 1], [t(-20), 1.2, 1]];
    const rows = build(books({ coolbet: { 2: { Over: { "0": series } } } }), facit({ sourceStart: "2026-05-02T17:00:00Z" }));
    expect(only(rows).sides[0].close).toBe(2.0);
    expect(rows[0].start).toBe("2026-05-02T17:00:00.000Z");
  });

  it("1X2, kvartshandikapp och hörnor rättas, kort får bara pris", () => {
    const rows = build(
      books({
        pinnacle: {
          1: { "1": { "0": 2 }, X: { "0": 3.5 }, "2": { "0": 4 } },
          3: { "1": { "0": 2.2 }, "2": { "0": 1.7 } },
          8: { Over: { "0": 1.9 }, Under: { "0": 1.9 } },
          6: { Over: { "0": 1.9 }, Under: { "0": 1.9 } },
        },
      }),
    );
    const by = (key: string) => rows.find((r) => r.row === key)!;
    expect(by("football.h2h").sides.map((s) => s.side)).toEqual(["home", "draw", "away"]);
    expect(by("football.h2h").results).toEqual(["win", "loss", "loss"]);
    // Ett måls seger mot -1,25.
    expect(by("football.ah")).toMatchObject({ line: -1.25, results: ["half_loss", "half_win"] });
    expect(by("football.corners").results).toEqual(["loss", "win"]);
    expect(by("football.cards").results).toEqual([null, null]);
  });

  it("utan facit eller utan värdet blir resultatet null, aldrig förlust", () => {
    const b = books({ coolbet: { 2: { Over: { "0": 1.9 } }, 8: { Over: { "0": 1.9 } } } });
    expect(build(b, null).map((r) => r.results)).toEqual([[null], [null]]);
    expect(build(b, facit({ team: {}, score: null, skip: "förlängning" })).map((r) => r.results)).toEqual([[null], [null]]);
  });

  it("samma linje i två marknadstyper: playertotals vinner", () => {
    const rows = build(
      books({ "expekt.se": { 4: { Over: { "11": 1.5 } }, 5: { "1+": { "11": 1.4 }, "0": { "11": 2.6 }, "2+": { "11": 4 } } } }),
    );
    const at = (line: number) => rows.find((r) => r.line === line)!;
    expect(rows).toHaveLength(2);
    expect(at(0.5).sides.map((s) => [s.side, s.close])).toEqual([["over", 1.5]]);
    expect(at(1.5).sides.map((s) => [s.side, s.close])).toEqual([["over", 4]]);
    expect(at(0.5)).toMatchObject({ name: "Norén, Ola", subject: "player", results: ["win"] });
  });

  it("bänkad fotbollsspelare och DNP i NBA får resultatet null", () => {
    const b = books({ "svenskaspel": { 4: { Over: { "11": 1.5, "12": 2.5, "13": 3 } } } });
    const results = Object.fromEntries(build(b).map((r) => [r.name, r.results]));
    expect(results).toEqual({ "Norén, Ola": ["win"], "Berg, Per": [null], "Ek, Nils": [null] });
  });

  it("två id för samma spelare hos ett bolag ger inget resultat, hos två bolag går det bra", () => {
    const same = build(books({ coolbet: { 4: { Over: { "11": 1.5, "14": 1.6 } } } }));
    expect(same.map((r) => r.results)).toEqual([[null], [null]]);
    const two = build(books({ coolbet: { 4: { Over: { "11": 1.5 } } }, mrgreen: { 4: { Over: { "14": 1.6 } } } }));
    expect(two.map((r) => r.results)).toEqual([["win"], ["win"]]);
  });

  it("samma namn två gånger på samma linje och sida tas inte med alls", () => {
    expect(build(books({ coolbet: { 4: { Over: { "11": 1.5, "15": 1.6 } } } }))).toEqual([]);
    const other = build(books({ coolbet: { 4: { Over: { "11": 1.5 } } }, mrgreen: { 4: { Over: { "15": 1.6 } } } }));
    expect(other).toHaveLength(2);
  });

  it("uttag med priset 1 eller 0 timmar före start ger ingen stängning", () => {
    for (const price of [1, 0]) {
      const series: Tick[] = [[t(-600), 2.0, 1], [t(-300), price, 0]];
      const row = only(build(books({ coolbet: { 2: { Over: { "0": series } } } })));
      expect(row.sides[0]).toMatchObject({ open: 2.0, h6: 2.0, h2: null, close: null, closeAt: null });
    }
    const back: Tick[] = [[t(-600), 2.0, 1], [t(-300), 1, 1], [t(-60), 2.2, 1]];
    expect(only(build(books({ coolbet: { 2: { Over: { "0": back } } } }))).sides[0].close).toBe(2.2);
  });

  it("kort: över 0,5 räknar gult eller rött", () => {
    const rows = build(books({ coolbet: { 7: { Yes: { "11": 4 }, No: { "11": 1.2 } } } }));
    expect(only(rows).results).toEqual(["win", "loss"]);
  });

  it("spelare utan namn tas inte med", () => {
    expect(build(books({ coolbet: { 4: { Over: { "99": 1.5 } } } }))).toEqual([]);
  });

  it("basket räknar summor, CS2 kartans kills", () => {
    const nbaCatalog = new Map([market(20, "playertotals-ptsassreb", ["Over", "Under"], { sportId: 11, handicap: 20.5 })]);
    const series = { "11": [[t(-60), 1.9, 1] as Tick] };
    const nbaRaw = raw({ unibet: { "20": { "200": series, "201": series } } }, 0, { sport: "nba" });
    const box = facit({ source: "nba", players: [player("Ola Norén", { pts: 15, reb: 4, ast: 2 }, { started: false })] });
    expect(only(buildRows(nbaRaw, nbaCatalog, names, box, null)).results).toEqual(["win", "loss"]);

    const cs2Catalog = new Map([market(30, "playertotals-kills", ["Over", "Under"], { sportId: 17, period: "p2", handicap: 15.5 })]);
    const cs2Raw = raw({ svenskaspel: { "30": { "300": series, "301": series } } }, 0, { sport: "cs2" });
    const maps = facit({ source: "cs2", players: [], maps: [{ n: 2, home: 13, away: 7, players: [player("Ola Norén", { kills: 17 })] }] });
    expect(only(buildRows(cs2Raw, cs2Catalog, names, maps, null))).toMatchObject({ period: "map2", results: ["win", "loss"] });
    expect(only(buildRows(cs2Raw, cs2Catalog, names, facit({ source: "cs2", maps: [] }), null)).results).toEqual([null, null]);
  });
});

describe("mergeRaw", () => {
  const one = (price: number) => books({ coolbet: { 2: { Over: { "0": price } } } });

  it("en hämtad grupp går före den inlästa för samma bolag", () => {
    const imported = raw({ ...one(1.5), ...books({ "unibet.se": { 2: { Over: { "0": 1.6 } } } }) }, -1);
    const merged = mergeRaw([imported, raw(one(1.9), 0)]);
    expect(Object.keys(merged.books).sort()).toEqual(["coolbet", "unibet.se"]);
    expect(Object.values(merged.books.coolbet["2"])[0]["0"][0][1]).toBe(1.9);
    expect(merged.group).toBe(0);
  });

  it("två hämtade grupper för samma bolag läggs ihop", () => {
    const merged = mergeRaw([raw(one(1.9), 0), raw(books({ coolbet: { 8: { Over: { "0": 1.8 } } } }), 1)]);
    expect(Object.keys(merged.books.coolbet).sort()).toEqual(["2", "8"]);
  });

  it("kräver samma match", () => {
    expect(() => mergeRaw([raw({}), raw({}, 1, { fixtureId: "f2" })])).toThrow();
    expect(() => mergeRaw([])).toThrow();
  });
});

describe("bolagets andra marknad med samma linje", () => {
  // Både "över 0,5" och "1+": den första blir raden, men spelet kan ha lagts på den andra.
  const both = books({ coolbet: { 4: { Over: { "11": 1.5 } }, 5: { "1+": { "11": 1.7 }, "0": { "11": 2.1 } } } });

  it("priserna följer med när de sparas", () => {
    const row = only(buildRows(raw(both), catalog, names, facit(), null, true));
    expect(row.sides.map((s) => [s.side, s.close])).toEqual([["over", 1.5]]);
    expect(row.parallel).toEqual([
      { side: "under", ticks: [[t(-60), 2.1, 1]] },
      { side: "over", ticks: [[t(-60), 1.7, 1]] },
    ]);
  });

  it("annars inte, och en ensam marknad har inga", () => {
    expect(only(build(both))).not.toHaveProperty("parallel");
    const alone = books({ coolbet: { 4: { Over: { "11": 1.5 } } } });
    expect(only(buildRows(raw(alone), catalog, names, facit(), null, true))).not.toHaveProperty("parallel");
  });
});

describe("readMatch", () => {
  it("de kastade linjerna följer med när priserna behövs, annars inte", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "odds-match-"));
    try {
      const file = path.join(dir, "f1.0.json.gz");
      writeJson(file, raw(books({ nordicbet: { 4: { Over: { "11": 1.85, "12": 1.85, "13": 1.85 } }, 2: { Over: { "0": 1.85 } } } })));
      const sources = { catalog, names: () => names, cs2Start: new Map<string, string>() };
      const match = { sport: "football" as const, id: "f1", raw: [file], facit: null, start: START };
      const read = readMatch(sources, match, null, catalog, true);
      expect(read.rows.map((x) => x.row)).toEqual(["football.goals"]);
      expect(read.broken.map((x) => [x.row, x.sides[0].ticks])).toEqual(Array(3).fill(["football.sot.player", [[t(-60), 1.85, 1]]]));
      expect(readMatch(sources, match, null).broken).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dropBroken", () => {
  const rows = () =>
    build(
      books({
        nordicbet: { 4: { Over: { "11": 1.85, "12": 1.85, "13": 1.85 } }, 2: { Over: { "0": 1.85 } } },
        coolbet: { 4: { Over: { "11": 1.5, "12": 2.5, "13": 3.5 } } },
      }),
    );

  it("samma pris på 70 % av minst tre spelare kastar linjen, inte lagmarknaderna eller andra bolag", () => {
    const r = dropBroken(rows());
    expect(r.dropped).toEqual(["f1 nordicbet football.sot.player full 0.5"]);
    expect(r.rows.map((x) => `${x.book} ${x.row}`).sort()).toEqual([
      "coolbet football.sot.player",
      "coolbet football.sot.player",
      "coolbet football.sot.player",
      "nordicbet football.goals",
    ]);
  });

  it("ett gemensamt pris från 8 är bolagets tak: bara de linjerna kastas", () => {
    const at = (price: number) => {
      const same = { "11": price, "12": price, "13": price };
      return build(books({ nordicbet: { 4: { Over: same }, 10: { Over: same }, 9: { Over: { "11": 1.5, "12": 2.5, "13": 3.5 } } } }));
    };
    const capped = dropBroken(at(8));
    expect(capped.dropped).toEqual(["f1 nordicbet football.fouls.player full 1.5", "f1 nordicbet football.sot.player full 0.5"]);
    expect(capped.rows.map((x) => x.row)).toEqual(["football.shots.player", "football.shots.player", "football.shots.player"]);
    const broken = dropBroken(at(7.9));
    expect(broken.dropped).toEqual(["f1 nordicbet"]);
    expect(broken.rows).toEqual([]);
  });

  it("två spelare räcker inte", () => {
    const two = build(books({ nordicbet: { 4: { Over: { "11": 1.85, "12": 1.85 } } } }));
    expect(dropBroken(two).rows).toHaveLength(2);
  });
});

describe("dropBroken, handikapp med fel tecken", () => {
  const cs2Catalog = new Map([
    market(40, "moneyline", ["1", "2"], { sportId: 17, period: "result" }),
    market(41, "spreads", ["1", "2"], { sportId: 17, period: "result", handicap: -1.5 }),
  ]);
  const at = (price: number) => ({ "0": [[t(-60), price, 1] as Tick] });
  const book = (home: number, handicapHome: number) => ({ "40": { "400": at(home), "401": at(1.6) }, "41": { "410": at(handicapHome), "411": at(handicapHome > 2 ? 1.2 : 2.6) } });
  const rows = (b: RawBooks) => buildRows(raw(b, 0, { sport: "cs2" }), cs2Catalog, names, null, null);

  it("-1,5 kan aldrig ge lägre odds än att vinna matchen", () => {
    const r = dropBroken(rows({ pinnacle: book(2.4, 1.45), coolbet: book(2.4, 4.4) }));
    expect(r.dropped).toEqual(["f1 pinnacle cs2.maphandicap full"]);
    expect(r.rows.map((x) => `${x.book} ${x.row}`).sort()).toEqual(["coolbet cs2.h2h", "coolbet cs2.maphandicap", "pinnacle cs2.h2h"]);
  });

  it("utan eget vinnarpris prövas mot de andras", () => {
    const b = { pinnacle: { "41": book(2.4, 1.45)["41"] }, coolbet: book(2.4, 4.4) };
    expect(dropBroken(rows(b)).dropped).toEqual(["f1 pinnacle cs2.maphandicap full"]);
  });
});

describe("csv", () => {
  it("csv tur och retur ger samma rader", () => {
    const rows: PricedRow[] = build(
      books({ coolbet: { 1: { "1": { "0": 2.05 }, X: { "0": 3.45 }, "2": { "0": 3.9 } }, 3: { "2": { "0": 1.72 } }, 4: { Over: { "11": 1.5 } } } }),
    ).map((r, i) => ({
      ...r,
      home: 'Norrby; "Bears"',
      kind: i ? "estimated" : null,
      costPct: i ? 12.345 : null,
      fair: r.sides.map(() => (i ? 0.1 + 0.2 : null)),
    }));
    const text = toCsv(rows);
    expect(text.startsWith("﻿fixtureId;")).toBe(true);
    expect(text).toContain(";-1,25;");
    expect(text).toContain('"Norrby; ""Bears"""');
    expect(text).toContain(";Norén, Ola;");
    expect(fromCsv(text)).toEqual(rows);
  });

  it("text som Excel skulle räkna får en apostrof, tal gör det inte", () => {
    const [row] = build(books({ coolbet: { 3: { "2": { "0": 1.72 } } } }));
    const rows: PricedRow[] = ["=1+1", "+Bears", "-Bears", "@Bears", "'=x", "O'Brien"].map((home) => ({
      ...row,
      home,
      kind: null,
      costPct: -2.5,
      fair: [null],
    }));
    const text = toCsv(rows);
    for (const home of ["'=1+1", "'+Bears", "'-Bears", "'@Bears", "''=x", "O'Brien"]) expect(text).toContain(`;${home};`);
    expect(text).toContain(";-1,25;");
    expect(text).toContain(";-2,5;");
    expect(fromCsv(text)).toEqual(rows);
  });
});

describe("requireJson", () => {
  it("stoppar på en fil som saknas eller är avhuggen", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ds-"));
    try {
      const file = path.join(dir, "namn.json");
      expect(() => requireJson(file)).toThrow("namn.json");
      writeFileSync(file, '{"1":{"namn":"Tes');
      expect(() => requireJson(file)).toThrow("namn.json");
      writeFileSync(file, '{"1":{"namn":"Testsson"}}');
      expect(requireJson(file)).toEqual({ "1": { namn: "Testsson" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
