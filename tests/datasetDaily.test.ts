import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FixtureRow } from "../lib/dataset/archive";
import { dailyWindows, lastUntil, mayWritePrices, namesDue, ownMatches, pricedText, sortFixtures, weeklyDue } from "../lib/dataset/daily";
import type { OwnBet } from "../lib/dataset/link";
import type { OpFixture } from "../lib/oddspapi";

const HOUR = 3600_000;
const now = new Date("2026-11-20T10:00:00Z");
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);

describe("dailyWindows", () => {
  it("ett dygn ger ett fönster, tio dygn ger fem", () => {
    expect(dailyWindows(ago(24), now)).toHaveLength(1);
    expect(dailyWindows(ago(240), now)).toHaveLength(5);
  });

  it("inget fönster är över 47 h och inget glapp finns mellan dem", () => {
    for (const hours of [0, 1, 24, 35, 36, 60, 100, 240, 2000]) {
      const windows = dailyWindows(ago(hours), now);
      expect(windows.length).toBeGreaterThan(0);
      windows.forEach((w, i) => {
        expect(w.to.getTime()).toBeGreaterThan(w.from.getTime());
        expect(w.to.getTime() - w.from.getTime()).toBeLessThanOrEqual(47 * HOUR);
        if (i) expect(w.from).toEqual(windows[i - 1].to);
      });
      expect(windows[windows.length - 1].to.getTime()).toBeLessThanOrEqual(now.getTime());
    }
  });

  it("börjar ett halvt dygn före förra slutet: matcher som pågick då måste läsas igen", () => {
    expect(dailyWindows(ago(24), now)).toEqual([{ from: ago(36), to: now }]);
  });

  it("de äldsta fönstren tas först, resten nästa gång", () => {
    const [first, ...rest] = dailyWindows(ago(240), now);
    expect(first.from).toEqual(ago(252));
    expect(rest[rest.length - 1].to).toEqual(ago(252 - 5 * 47));
  });

  it("ett slut i framtiden (ändrad klocka) ger det senaste halva dygnet", () => {
    expect(dailyWindows(ago(-48), now)).toEqual([{ from: ago(12), to: now }]);
  });
});

describe("lastUntil", () => {
  it("senast.json gäller, annars den äldsta listan", () => {
    const lists = { nba: "2026-11-18", cs2: "2026-11-15", "la-liga": "2026-11-18" };
    expect(lastUntil({ until: "2026-11-19T09:30:00.000Z" }, lists)).toEqual(new Date("2026-11-19T09:30:00Z"));
    expect(lastUntil(null, lists)).toEqual(new Date("2026-11-15T00:00:00Z"));
  });

  it("utan listor går det inte att veta var man ska börja", () => {
    expect(() => lastUntil(null, null)).toThrow("--lists");
    expect(() => lastUntil(null, {})).toThrow("--lists");
    expect(() => lastUntil({ until: "skräp" }, {})).toThrow("senast.json");
  });
});

describe("mayWritePrices", () => {
  let root: string;
  beforeEach(() => void (root = mkdtempSync(path.join(os.tmpdir(), "odds-dag-"))));
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const put = (name: string) => {
    mkdirSync(path.join(root, "skrivet"), { recursive: true });
    writeFileSync(path.join(root, "skrivet", name), "{}");
  };

  it("priser skrivs inte förrän en första skrivning är gjord", () => {
    expect(mayWritePrices(root)).toBe(false);
    mkdirSync(path.join(root, "skrivet"));
    expect(mayWritePrices(root)).toBe(false);
    put("2026-11-01T10-00-00-000Z.json");
    expect(mayWritePrices(root)).toBe(true);
  });

  it("en ångrad skrivning räknas inte", () => {
    put("2026-11-01T10-00-00-000Z.angrad.json");
    expect(mayWritePrices(root)).toBe(false);
    put("2026-11-02T10-00-00-000Z.json.123.tmp");
    expect(mayWritePrices(root)).toBe(false);
    put("2026-11-03T10-00-00-000Z.json");
    expect(mayWritePrices(root)).toBe(true);
  });
});

describe("veckan och månaden", () => {
  // 2026-11-16 är en måndag.
  const at = (text: string) => new Date(`${text}:00`);

  it("tabellen räknas om vid veckans första körning, även när måndagen missades", () => {
    expect(weeklyDue(undefined, at("2026-11-18T11:00"))).toBe(true);
    expect(weeklyDue(at("2026-11-15T23:00").toISOString(), at("2026-11-16T11:00"))).toBe(true);
    expect(weeklyDue(at("2026-11-13T11:00").toISOString(), at("2026-11-18T11:00"))).toBe(true);
    expect(weeklyDue(at("2026-11-16T11:05").toISOString(), at("2026-11-18T11:00"))).toBe(false);
    expect(weeklyDue(at("2026-11-16T11:05").toISOString(), at("2026-11-22T23:00"))).toBe(false);
  });

  it("spelarnamnen förnyas vid månadens första körning", () => {
    expect(namesDue(null, at("2026-11-18T11:00"))).toBe(true);
    expect(namesDue(at("2026-10-31T11:00"), at("2026-11-01T11:00"))).toBe(true);
    expect(namesDue(at("2025-11-18T11:00"), at("2026-11-18T11:00"))).toBe(true);
    expect(namesDue(at("2026-11-01T11:00"), at("2026-11-30T11:00"))).toBe(false);
  });
});

describe("pricedText", () => {
  it("läser antalet ur sista raden från price-bets", () => {
    expect(pricedText("Torrkörning: inget skrivet. 12 spel skulle få pris med --confirm.")).toBe("12 spel kan få pris (inget skrivet)");
    expect(pricedText('Skrev 3 av 4 priser. Ångra: npm run dataset:price-bets -- --undo "x"')).toBe("3 spel fick pris");
    expect(pricedText("Körningen stoppades")).toBe("inga priser räknade");
  });
});

const op = (o: Partial<OpFixture>): OpFixture => ({
  fixtureId: "f1",
  participant1Id: 1,
  participant2Id: 2,
  participant1Name: "Norrby",
  participant2Name: "Sörby",
  sportId: 10,
  tournamentId: 900,
  statusId: 2,
  startTime: "2026-11-19T18:00:00Z",
  ...o,
});

describe("sortFixtures", () => {
  const ids = new Map([["la-liga", 8], ["nba", 132]]);

  it("tävlingarna får sina listor, all CS2 följer med, annan fotboll blir kandidater", () => {
    const lists = sortFixtures(
      [
        op({ fixtureId: "liga", tournamentId: 8 }),
        op({ fixtureId: "nba", sportId: 11, tournamentId: 132 }),
        op({ fixtureId: "cs", sportId: 17, tournamentId: 5 }),
        op({ fixtureId: "annan" }),
        // Samma turnerings-id i en annan sport, annan basket och en sport utanför arkivet.
        op({ fixtureId: "x1", sportId: 11, tournamentId: 8 }),
        op({ fixtureId: "x2", sportId: 12 }),
        op({ fixtureId: "namnlös", tournamentId: 8, participant1Name: undefined }),
      ],
      ids,
    );
    const seen = Object.fromEntries([...lists].map(([key, rows]) => [key, rows.map((r) => `${r.fixtureId} ${r.sport} ${r.competition}`)]));
    expect(seen).toEqual({
      "la-liga": ["liga football la-liga"],
      nba: ["nba nba nba"],
      cs2: ["cs cs2 cs2"],
      egen: ["annan football egen"],
    });
  });
});

describe("ownMatches", () => {
  const row = (fixtureId: string, home: string, away: string, competition = "egen"): FixtureRow => ({
    fixtureId,
    sport: "football",
    competition,
    homeId: home.length * 100 + home.charCodeAt(0),
    home,
    awayId: away.length * 100 + away.charCodeAt(0),
    away,
    start: "2026-11-19T18:00:00Z",
    startSource: "true",
    statusId: 2,
  });
  const bet: OwnBet = {
    id: "b1",
    sport: "Football",
    league: null,
    event: "Norrby - Sörby",
    homeTeam: null,
    awayTeam: null,
    eventAt: new Date("2026-11-19T18:00:00Z"),
    placedAt: new Date("2026-11-19T10:00:00Z"),
    market: "over_under",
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
  };

  it("bara matcher med eget spel behålls", () => {
    const candidates = [row("a", "Norrby", "Sörby"), row("b", "Västerhed", "Österlund")];
    expect(ownMatches([bet], [], candidates).map((f) => f.fixtureId)).toEqual(["a"]);
    expect(ownMatches([], [], candidates)).toEqual([]);
  });

  it("hör spelet till en match i tävlingarna behålls ingen annan", () => {
    const known = [row("liga", "Norrby", "Sörby", "la-liga")];
    expect(ownMatches([bet], known, [row("b", "Västerhed", "Österlund")])).toEqual([]);
  });
});
