import { describe, it, expect } from "vitest";
import { betsCsv, notFabricatedWhere, serializeBet, serializeBetList } from "../lib/types";

const row = {
  id: "1",
  placedAt: new Date("2026-08-24T18:10:00Z"),
  eventAt: null,
  sportKey: null,
  sport: null,
  league: null,
  event: "A - B",
  homeTeam: null,
  awayTeam: null,
  market: "h2h",
  marketCategory: null,
  marketScope: null,
  eventKind: "match",
  tournamentStage: null,
  selection: "A",
  selectionSide: "home",
  line: null,
  betType: "single",
  odds: 2,
  closingOdds: 1.8,
  closingSource: "est:coolbet",
  boosted: false,
  stakeUnits: 1,
  outcome: "pending",
  profitUnits: null,
  externalRef: null,
  resultProvider: null,
  resultEventRef: null,
  bookmaker: null,
  tipster: null,
  notes: null,
  legs: null,
  gradedAt: null,
  createdAt: new Date("2026-08-24T18:10:00Z"),
};

describe("serialisering av boostade spel", () => {
  it("skickar med flaggan och räknar aldrig CLV", () => {
    const boosted = { ...row, boosted: true };
    expect(serializeBet(boosted)).toMatchObject({ boosted: true, clvPct: null });
    expect(serializeBetList(boosted).clvPct).toBeNull();
    expect(serializeBet(row).clvPct).toBeCloseTo(11.11, 1);
  });
});

describe("stängningens källa i listan", () => {
  it("skickar med källan i båda formerna", () => {
    expect(serializeBet(row).closingSource).toBe("est:coolbet");
    expect(serializeBetList(row).closingSource).toBe("est:coolbet");
  });
  it("multiLeg följer servern och är annars falskt", () => {
    expect(serializeBetList(row, true).multiLeg).toBe(true);
    expect(serializeBetList(row).multiLeg).toBe(false);
  });
});

/** Utvärderar where-villkoret som Postgres gör: NOT på en jämförelse mot NULL
 *  är NULL, och raden faller bort. */
type Where = Record<string, unknown>;
function sql(where: Where, r: { notes: string | null }): boolean | null {
  if ("OR" in where) {
    const v = (where.OR as Where[]).map((w) => sql(w, r));
    return v.includes(true) ? true : v.includes(null) ? null : false;
  }
  if ("AND" in where) return (where.AND as Where[]).every((w) => sql(w, r) === true);
  if ("NOT" in where) {
    const v = sql(where.NOT as Where, r);
    return v === null ? null : !v;
  }
  const f = where.notes as null | { contains: string };
  if (f === null) return r.notes === null;
  return r.notes === null ? null : r.notes.includes(f.contains);
}

describe("fiktiva spel i listan och exporten", () => {
  const visible = (notes: string | null) => sql(notFabricatedWhere() as Where, { notes }) === true;

  it("filtrerar bort märkta spel", () => {
    expect(visible("FIKTIV 2026-06-11")).toBe(false);
    expect(visible("demo, FIKTIV")).toBe(false);
  });

  it("behåller spel utan anteckning och vanliga anteckningar", () => {
    expect(visible(null)).toBe(true);
    expect(visible("")).toBe(true);
    expect(visible("kollade laget")).toBe(true);
  });
});

describe("betsCsv", () => {
  const csvRow = {
    ...row,
    eventAt: new Date("2026-12-24T23:30:00Z"),
    event: "A - B",
    selection: "-1,5 A",
    odds: 1.95,
    closingOdds: null,
    stakeUnits: 1.5,
    profitUnits: -1.5,
    boosted: true,
    notes: '=HYPERLINK("x");y',
    tipster: "@någon",
  };
  const [bom, text] = [betsCsv([csvRow])[0], betsCsv([csvRow]).slice(1)];
  const [head, line] = text.split("\r\n");
  const cell = (name: string) => {
    const cells = line.match(/("(?:[^"]|"")*"|[^;]*)(;|$)/g)!.map((c) => c.replace(/;$/, ""));
    return cells[head.split(";").indexOf(name)];
  };

  it("har BOM och semikolon för svensk Excel", () => {
    expect(bom).toBe("\uFEFF");
    expect(head.split(";")).toEqual(expect.arrayContaining(["eventAt", "placedAt", "betType", "boosted", "notes"]));
  });

  it("skriver tal med decimalkomma och orörda minustecken", () => {
    expect(cell("odds")).toBe("1,95");
    expect(cell("profitUnits")).toBe("-1,5");
    expect(cell("closingOdds")).toBe("");
    expect(cell("closingSource")).toBe("est:coolbet");
  });

  it("skyddar textfält mot formler", () => {
    expect(cell("notes")).toBe('"\'=HYPERLINK(""x"");y"');
    expect(cell("tipster")).toBe("'@någon");
    expect(cell("selection")).toBe("'-1,5 A");
    expect(cell("event")).toBe("A - B");
  });

  it("daterar i svensk tid och tar med boost och speltyp", () => {
    expect(cell("eventAt")).toBe("2026-12-25");
    expect(cell("placedAt")).toBe("2026-08-24 20:10");
    expect(cell("boosted")).toBe("ja");
    expect(cell("betType")).toBe("single");
  });
});
