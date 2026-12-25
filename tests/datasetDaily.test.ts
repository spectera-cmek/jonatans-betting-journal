import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeJson, type FixtureRow } from "../lib/dataset/archive";
import {
  CANDIDATES,
  dailyWindows,
  dayOutcome,
  diskProblem,
  freeBytes,
  keepCandidates,
  lastUntil,
  mayWritePrices,
  namesDue,
  ownList,
  pricedText,
  sortFixtures,
  weeklyDue,
} from "../lib/dataset/daily";
import type { OwnBet } from "../lib/dataset/link";
import { readFixtures } from "../lib/dataset/match";
import type { WriteLog } from "../lib/dataset/writePrices";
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

let root: string;
beforeEach(() => void (root = mkdtempSync(path.join(os.tmpdir(), "odds-dag-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("mayWritePrices", () => {
  const day = (n: number) => `2026-11-0${n}T10:00:00.000Z`;
  const put = (by: WriteLog["by"], at: number, undone?: number) => {
    const log: WriteLog = {
      at: day(at),
      by,
      userId: "u1",
      items: [{ id: "b1", closingOdds: 1.9, closingSource: "fair:coolbet", oldSource: null }],
      ...(undone && { undoneAt: day(undone) }),
    };
    writeJson(path.join(root, "skrivet", `${at}-${by}${undone ? ".angrad" : ""}.json`), log);
  };

  it("priser skrivs inte förrän en första skrivning är gjord för hand", () => {
    expect(mayWritePrices(root)).toBe(false);
    mkdirSync(path.join(root, "skrivet"));
    expect(mayWritePrices(root)).toBe(false);
    put("hand", 1);
    expect(mayWritePrices(root)).toBe(true);
    put("dag", 2);
    expect(mayWritePrices(root)).toBe(true);
  });

  it("jobbets egna loggar räcker inte", () => {
    put("dag", 1);
    put("dag", 2);
    expect(mayWritePrices(root)).toBe(false);
  });

  it("ångras skrivningen för hand skriver inte jobbet tillbaka priserna", () => {
    put("hand", 1, 3);
    put("dag", 2);
    expect(mayWritePrices(root)).toBe(false);
  });

  it("ångras en av jobbets skrivningar stannar jobbet också", () => {
    put("hand", 1);
    put("dag", 2, 3);
    expect(mayWritePrices(root)).toBe(false);
  });

  it("en ny skrivning för hand efter ångringen slår på det igen", () => {
    put("hand", 1, 3);
    put("dag", 2);
    put("hand", 4);
    expect(mayWritePrices(root)).toBe(true);
  });

  it("en logg utan priser räknas inte", () => {
    writeJson(path.join(root, "skrivet", "a.json"), { at: day(1), by: "hand", userId: "u1", items: [] });
    expect(mayWritePrices(root)).toBe(false);
  });

  it("en logg som inte går att läsa stoppar i stället för att hoppas över", () => {
    put("hand", 1);
    writeFileSync(path.join(root, "skrivet", "2.json.123.tmp"), "{");
    expect(mayWritePrices(root)).toBe(true);
    for (const bad of ["{", "{}", JSON.stringify({ at: day(1), userId: "u1", items: [] }), JSON.stringify({ at: "x", by: "hand", userId: "u1", items: [] })]) {
      writeFileSync(path.join(root, "skrivet", "2.json"), bad);
      expect(() => mayWritePrices(root)).toThrow("2.json");
    }
  });
});

describe("ledigt utrymme", () => {
  const GB = 1024 ** 3;

  it("under 2 GB stoppar jobbet och säger hur mycket som är ledigt", () => {
    expect(diskProblem(2 * GB)).toBeNull();
    expect(diskProblem(50 * GB)).toBeNull();
    expect(diskProblem(1.25 * GB)).toContain("1,2 GB ledigt");
    // Avrundas nedåt: "2,0 GB ledigt, 2 GB behövs" säger ingenting.
    expect(diskProblem(2 * GB - 1)).toContain("1,9 GB ledigt");
    expect(diskProblem(0)).toContain("0,0 GB ledigt");
  });

  it("läser disken även när arkivet inte finns än", () => {
    const free = freeBytes(path.join(root, "saknas", "odds"));
    expect(Number.isFinite(free)).toBe(true);
    expect(free).toBeGreaterThanOrEqual(0);
  });
});

describe("pricedText", () => {
  it("läser sista raden från price-bets, även när skrivningen avbröts", () => {
    expect(pricedText("Skrev 12 av 14 priser. Ångra: npm run x")).toBe("12 spel fick pris");
    expect(pricedText("Skrev högst 12 av 40 priser, sedan avbröts det: databasfel (X).")).toBe("högst 12 spel fick pris");
    expect(pricedText("Torrkörning: inget skrivet. 9 spel skulle få pris med --confirm.")).toBe("9 spel kan få pris (inget skrivet)");
    expect(pricedText("något annat")).toBe("inga priser räknade");
  });
});

describe("dayOutcome", () => {
  const list = (until: string, code: number | null = 0) => ({ name: "matchlista", code, last: "sista raden", until });
  const part = (name: string, code: number | null) => ({ name, code, last: `${name} sa` });

  it("allt klart: tiden är slutet på sista fönstret", () => {
    expect(dayOutcome([list("a"), list("b"), part("facit", 0)])).toEqual({ exitCode: 0, until: "b", problems: [] });
  });

  it("ett fel senare ger slutkod 1, men matchlistan är sparad och tiden flyttas", () => {
    expect(dayOutcome([list("a"), part("facit", 1), part("priser", 0)])).toEqual({ exitCode: 1, until: "a", problems: ["Fel i facit (facit sa)"] });
  });

  it("tiden går inte förbi ett fönster som misslyckades", () => {
    expect(dayOutcome([list("a"), list("b", 1), list("c")])).toMatchObject({ exitCode: 1, until: "a" });
    expect(dayOutcome([list("a", 1)])).toMatchObject({ exitCode: 1, until: null });
    expect(dayOutcome([part("facit", 0)])).toMatchObject({ exitCode: 0, until: null });
  });

  it("låst eller för få anrop ger 75, men ett fel väger tyngre", () => {
    expect(dayOutcome([list("a"), list("b", 75), part("facit", 0)])).toEqual({ exitCode: 75, until: "a", problems: ["Hoppade över matchlista (sista raden)"] });
    const both = dayOutcome([list("a", 75), part("facit", 1)]);
    expect(both.exitCode).toBe(1);
    expect(both.problems).toEqual(["Fel i facit (facit sa)", "Hoppade över matchlista (sista raden)"]);
  });

  it("filer som hoppats över av fel i historiken tas nästa gång och är inget fel", () => {
    expect(dayOutcome([list("a"), part("prishistorik", 3)])).toEqual({ exitCode: 0, until: "a", problems: [] });
  });

  it("en process som dog utan slutkod är ett fel", () => {
    expect(dayOutcome([{ name: "facit", code: null, last: "" }])).toMatchObject({ exitCode: 1, problems: ["Fel i facit (ingen slutkod)"] });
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

describe("andra ligor", () => {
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

  const ids = (rows: FixtureRow[]) => rows.map((f) => f.fixtureId);

  it("bara matcher med eget spel behålls", () => {
    const candidates = [row("a", "Norrby", "Sörby"), row("b", "Västerhed", "Österlund")];
    expect(ids(ownList([bet], [], [], candidates))).toEqual(["a"]);
    expect(ownList([], [], [], candidates)).toEqual([]);
  });

  it("ett spel som loggas dagar efter matchen hittar den bland de sparade kandidaterna", () => {
    const late = { ...bet, eventAt: new Date("2026-11-19T18:00:00Z"), placedAt: new Date("2026-11-19T17:00:00Z") };
    const saved = keepCandidates([row("a", "Norrby", "Sörby")], [], new Date("2026-11-29T10:00:00Z"));
    expect(ids(ownList([late], [], [], saved))).toEqual(["a"]);
  });

  it("hör spelet till en match i tävlingarna behålls ingen annan", () => {
    const known = [row("liga", "Norrby", "Sörby", "la-liga")];
    expect(ownList([bet], known, [], [row("b", "Västerhed", "Österlund")])).toEqual([]);
  });

  it("en sparad match ligger kvar utan spel, och får nya uppgifter", () => {
    const saved = [{ ...row("a", "Norrby", "Sörby"), statusId: 0 }, row("gammal", "Väster", "Öster")];
    expect(ownList([], [], saved, [row("a", "Norrby", "Sörby")]).map((f) => `${f.fixtureId} ${f.statusId}`)).toEqual(["a 2", "gammal 2"]);
  });

  it("kandidaterna sparas i 14 dagar, och en ny uppgift om samma match vinner", () => {
    const old = { ...row("gammal", "Norrby", "Sörby"), start: "2026-11-05T09:59:00Z" };
    const edge = { ...row("kant", "Norrby", "Sörby"), start: "2026-11-06T10:01:00Z", statusId: 0 };
    const kept = keepCandidates([old, edge], [{ ...edge, statusId: 2 }, row("ny", "Väster", "Öster")], now);
    expect(kept.map((f) => `${f.fixtureId} ${f.statusId}`)).toEqual(["kant 2", "ny 2"]);
  });

  it("efter ett långt uppehåll gallras mot fönstrets slut, så att matcherna i det hinner prövas", () => {
    const [first] = dailyWindows(ago(20 * 24), now);
    const played = { ...row("a", "Norrby", "Sörby"), start: first.from.toISOString() };
    expect(ids(keepCandidates([], [played], first.to))).toEqual(["a"]);
    expect(keepCandidates([], [played], now)).toEqual([]);
  });

  it("kandidatfilen läses aldrig som en matchlista", () => {
    writeJson(path.join(root, "matcher", `${CANDIDATES}.json`), [row("a", "Norrby", "Sörby")]);
    expect(readFixtures(root, "football")).toEqual([]);
    writeJson(path.join(root, "matcher", "egen.json"), [row("b", "Norrby", "Sörby")]);
    expect(ids(readFixtures(root, "football"))).toEqual(["b"]);
  });

  it("en matchlista som är trasig stoppar, i stället för att räknas som tom", () => {
    mkdirSync(path.join(root, "matcher"));
    writeFileSync(path.join(root, "matcher", "la-liga.json"), "[{");
    expect(() => readFixtures(root, "football")).toThrow("la-liga.json");
  });
});
