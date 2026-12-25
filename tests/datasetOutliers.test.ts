import { describe, expect, it } from "vitest";
import type { Result } from "../lib/dataset/facit";
import { dropBroken, dropOutliers } from "../lib/dataset/outliers";
import type { LineRow, SidePrice } from "../lib/dataset/rows";
import type { Side } from "../lib/marketKey";

const START = "2026-09-01T12:00:00.000Z";

function side(s: Side, close: number): SidePrice {
  return { side: s, open: close, h24: close, h6: close, h2: close, close, closeAt: START };
}

function row(sides: [Side, number][], over: Partial<LineRow> = {}): LineRow {
  return {
    fixtureId: "m1",
    sport: "football",
    competition: "premier-league",
    start: START,
    home: "Påhitt FC",
    away: "Låtsas BK",
    book: "svenskaspel",
    row: "football.sot.player",
    period: "full",
    subject: "player",
    name: "Testsson, Test",
    line: 0.5,
    sides: sides.map(([s, close]) => side(s, close)),
    results: sides.map((): Result | null => null),
    ...over,
  };
}

describe("dropOutliers", () => {
  const BOOKS = ["a", "b", "c"];
  const team = (book: string, line: number, over: number, under: number, over_: Partial<LineRow> = {}) =>
    row([["over", over], ["under", under]], { book, row: "football.corners.team", subject: "home", name: null, line, ...over_ });
  const agreed = (line: number) => BOOKS.map((book) => team(book, line, 1.9, 1.9));
  const books = (rows: LineRow[]) => [...new Set(rows.map((r) => r.book))].sort();

  it("bolaget kastas för marknaden och laget när minst hälften av linjerna avviker", () => {
    const rows = [
      ...agreed(2.5),
      ...agreed(4.5),
      team("x", 2.5, 4, 1.22),
      team("x", 4.5, 1.9, 1.9),
      // Andra laget och andra marknaden rörs inte.
      team("x", 2.5, 1.9, 1.9, { subject: "away" }),
      team("x", 2.5, 1.9, 1.9, { row: "football.goals.team" }),
    ];
    const out = dropOutliers(rows);
    expect(out.dropped).toEqual(["m1 x football.corners.team full home"]);
    expect(out.rows).toHaveLength(rows.length - 2);
  });

  it("en ensam avvikare bland tre jämförbara linjer kastar bara den linjen", () => {
    const rows = [...agreed(2.5), ...agreed(3.5), ...agreed(4.5), team("x", 2.5, 1.22, 4), team("x", 3.5, 1.9, 1.9), team("x", 4.5, 1.9, 1.9)];
    const out = dropOutliers(rows);
    expect(out.dropped).toEqual([]);
    expect(out.droppedLines).toEqual(["m1 x football.corners.team full home"]);
    expect(out.rows).toHaveLength(rows.length - 1);
    expect(out.rows.filter((r) => r.book === "x").map((r) => r.line)).toEqual([3.5, 4.5]);
  });

  it("med tre bolag kastas den avvikande, inte de två som är överens", () => {
    // Medianen av två är deras snitt, så ett grovt fel drar även de andra över tröskeln.
    const rows = [team("a", 2.5, 1.9, 1.9), team("b", 2.5, 1.9, 1.9), team("x", 2.5, 8, 1.05)];
    expect(books(dropOutliers(rows).rows)).toEqual(["a", "b"]);
  });

  it("tvåsidiga linjer tål 0,7 logit och ensidiga 1,0", () => {
    const only = (book: string, odds: number) => row([["over", odds]], { book });
    // 3,50 mot 2,00 är 0,92 logit, 4,00 mot 2,00 är 1,10.
    expect(dropOutliers([...BOOKS.map((book) => only(book, 2)), only("x", 3.5)]).droppedLines).toEqual([]);
    expect(books(dropOutliers([...BOOKS.map((book) => only(book, 2)), only("x", 4)]).rows)).toEqual(BOOKS);
    // Tvåsidigt 2,87/1,40 mot 1,90/1,90 är 0,72 logit.
    expect(books(dropOutliers([...agreed(2.5), team("x", 2.5, 2.87, 1.4)]).rows)).toEqual(BOOKS);
  });

  it("en linje med bara ett annat bolag går inte att jämföra", () => {
    expect(dropOutliers([team("a", 2.5, 1.9, 1.9), team("x", 2.5, 4, 1.22)]).dropped).toEqual([]);
  });

  it("ensidiga linjer jämförs bara med ensidiga", () => {
    const only = (book: string, odds: number) => row([["over", odds]], { book });
    const two = BOOKS.map((book) => row([["over", 1.9], ["under", 1.9]], { book }));
    expect(dropOutliers([...two, only("x", 6)]).dropped).toEqual([]);
    const ladder = [...BOOKS.map((book) => only(book, 2)), only("x", 6)];
    expect(books(dropOutliers(ladder).rows)).toEqual(BOOKS);
  });

  const prop = (name: string, line: number, over: number, under?: number) =>
    row(under ? [["over", over], ["under", under]] : [["over", over]], { book: "x", row: "nba.threes.player", name, line });

  it("bolagets egna linjer får inte säga emot varandra, även utan andra bolag", () => {
    // Över 0,5 kan inte vara mindre troligt än över 1,5: linjen är fel märkt.
    const rows = [prop("A", 0.5, 1.95, 1.75), prop("A", 1.5, 1.2), prop("B", 0.5, 2, 1.7), prop("B", 1.5, 1.3)];
    expect(dropOutliers(rows)).toMatchObject({ rows: [], dropped: ["m1 x nba.threes.player full"] });
  });

  it("en ensam motsägelse bland tre spelare kastar inget, och vanliga stegar går igenom", () => {
    const ladder = (name: string) => [prop(name, 1.5, 1.3), prop(name, 2.5, 1.9, 1.9), prop(name, 3.5, 3.4)];
    const rows = [prop("A", 0.5, 1.95, 1.75), prop("A", 1.5, 1.2), ...ladder("B"), ...ladder("C")];
    expect(dropOutliers(rows).dropped).toEqual([]);
  });

  const threes = (book: string, line: number, over: number, under: number, name = "A") =>
    row([["over", over], ["under", under]], { book, row: "nba.threes.player", name, line });

  it("jämnt pris på halva linjen mot de andras är fel märkt, även utan samma linje hos någon", () => {
    const others = BOOKS.map((book) => threes(book, 1.5, 1.9, 1.9));
    const out = dropOutliers([...others, threes("x", 0.5, 1.95, 1.75)]);
    expect(out.dropped).toEqual(["m1 x nba.threes.player full"]);
    expect(books(out.rows)).toEqual(BOOKS);
  });

  it("en lägre linje till klart kortare odds går igenom, liksom en punkt isär", () => {
    const others = BOOKS.map((book) => threes(book, 1.5, 1.9, 1.9));
    expect(dropOutliers([...others, threes("x", 0.5, 1.2, 4.2)]).dropped).toEqual([]);
    const points = [...BOOKS.map((book) => threes(book, 20.5, 1.9, 1.9)), threes("x", 19.5, 1.9, 1.9)];
    expect(dropOutliers(points).dropped).toEqual([]);
  });

  it("vanlig oenighet om priset kastar inget", () => {
    expect(dropOutliers([...agreed(2.5), team("x", 2.5, 2.3, 1.6)]).dropped).toEqual([]);
  });
});

describe("röster: Kambibolagen", () => {
  const EX = "expekt.se";
  const SS = "svenskaspel";
  const over = (book: string, odds: number) => row([["over", odds]], { book });
  const books = (rows: LineRow[]) => rows.map((r) => r.book).sort();
  const both = (rows: LineRow[]) => [books(dropOutliers(rows).rows), books(dropOutliers([...rows].reverse()).rows)];

  it("nästan samma pris är en röst: en mot en över tröskeln kastar allihop", () => {
    // Förut fällde de två kopiorna det tredje bolaget.
    expect(both([over(EX, 2), over(SS, 2.05), over("x", 6)])).toEqual([[], []]);
  });

  it("alla tre Kambibolagen blir en röst", () => {
    expect(both([over(EX, 2), over(SS, 2), over("unibet.se", 2), over("x", 6)])).toEqual([[], []]);
  });

  it("skiljer de mer än 5 % är de två röster", () => {
    expect(both([over(EX, 2), over(SS, 2.2), over("x", 6)])).toEqual([[EX, SS], [EX, SS]]);
  });

  it("andra bolag med samma pris är egna röster", () => {
    expect(both([over("a", 2), over("b", 2), over("x", 6)])).toEqual([["a", "b"], ["a", "b"]]);
  });

  it("en röst mot en inom tröskeln står kvar", () => {
    expect(both([over(EX, 2), over(SS, 2), over("x", 3)])[0]).toEqual([EX, SS, "x"].sort());
  });

  it("två mot två avgörs inte av radernas ordning: allihop kastas", () => {
    expect(both([over("a", 2), over("b", 2), over("x", 8), over("y", 8)])).toEqual([[], []]);
  });

  it("lika stora avstånd kastar båda ändarna", () => {
    expect(both([over("a", 1.25), over("m", 2), over("b", 5)])).toEqual([["m"], ["m"]]);
  });

  it("kopior räknas som en röst också mot högre linjer", () => {
    const threes = (book: string, line: number, o: number, u: number) =>
      row([["over", o], ["under", u]], { book, row: "nba.threes.player", line });
    const low = threes("x", 0.5, 1.95, 1.75);
    expect(dropOutliers([low, threes(EX, 1.5, 1.9, 1.9), threes(SS, 1.5, 1.9, 1.9)]).dropped).toEqual([]);
    expect(dropOutliers([low, threes(EX, 1.5, 1.9, 1.9), threes("y", 1.5, 1.9, 1.9)]).dropped).toEqual(["m1 x nba.threes.player full"]);
  });
});

describe("dropBroken, samma pris på flera spelare", () => {
  const line = (players: string[], price: number, o: Partial<LineRow> = {}) =>
    players.map((name) => row([["over", price], ["under", price]], { book: "nordicbet", name, ...o }));
  const fine = ["A", "B", "C"].map((name, i) => row([["over", 1.5 + i], ["under", 2.5 - i / 2]], { book: "nordicbet", row: "football.shots.player", name }));

  it("en grupp med tre spelare: bara den linjen kastas, fast båda sidorna delar priset", () => {
    const out = dropBroken([...line(["A", "B", "C"], 1.85), ...fine]);
    expect(out.dropped).toEqual(["m1 nordicbet football.sot.player full 0.5"]);
    expect(out.rows).toEqual(fine);
  });

  it("två grupper: bolagets alla spelarlinjer i matchen kastas", () => {
    const out = dropBroken([...line(["A", "B", "C"], 1.85), ...line(["A", "B", "C"], 1.9, { line: 1.5 }), ...fine]);
    expect(out.dropped).toEqual(["m1 nordicbet"]);
    expect(out.rows).toEqual([]);
  });

  it("fem spelare med samma pris räcker, fyra gör det inte", () => {
    expect(dropBroken([...line(["A", "B", "C", "D", "E"], 1.85), ...fine]).dropped).toEqual(["m1 nordicbet"]);
    expect(dropBroken([...line(["A", "B", "C", "D"], 1.85), ...fine]).rows).toEqual(fine);
  });

  it("en trasig linje och en med takpris är inte två grupper", () => {
    const out = dropBroken([...line(["A", "B", "C"], 1.85), ...line(["A", "B", "C"], 9, { line: 2.5 }), ...fine]);
    expect(out.rows).toEqual(fine);
    expect(out.dropped).toHaveLength(2);
  });
});

describe("dropBroken, hemmalagets sannolikhet faller när handikappet ökar", () => {
  const ah = (line: number, home: number, away: number, o: Partial<LineRow> = {}) =>
    row([["home", home], ["away", away]], { book: "coolbet", row: "football.ah", subject: null, name: null, line, ...o });
  const winner = (home: number, draw: number, away: number) =>
    row([["home", home], ["draw", draw], ["away", away]], { book: "coolbet", row: "football.h2h", subject: null, name: null, line: null });

  it("omvänt tecken mellan två linjer: hela handikappmarknaden i matchen kastas", () => {
    const out = dropBroken([ah(-1.5, 1.345, 3.1), ah(1.5, 8, 1.07), ah(0.5, 1.9, 1.9, { period: "map1" })]);
    expect(out.rows).toEqual([]);
    expect(out.handicaps).toEqual(["m1 coolbet football.ah"]);
  });

  it("en ensam linje prövas mot vinnarmarknaden som handikapp -0,5", () => {
    const w = winner(3.73, 3.5, 2);
    expect(dropBroken([w, ah(-1.5, 1.345, 3.1)]).rows).toEqual([w]);
    expect(dropBroken([w, ah(-0.5, 1.345, 3.1)]).rows).toEqual([w]);
  });

  it("stigande linjer och vanligt brus går igenom, liksom andra bolag", () => {
    const rows = [
      winner(2.5, 3.4, 2.8),
      ah(-1.5, 5, 1.15),
      ah(0.5, 1.45, 2.65),
      ah(1.5, 1.15, 5),
      // Fem procentenheter baklänges är brus.
      ah(2.5, 1.22, 4),
      ah(-1.5, 1.15, 5, { book: "annan", line: 1.5 }),
    ];
    expect(dropBroken(rows).handicaps).toEqual([]);
  });

  it("basket, med vinnaren som handikapp -0,5", () => {
    const nba = { sport: "nba" as const, competition: "nba" };
    const w = row([["home", 4], ["away", 1.25]], { ...nba, book: "coolbet", row: "nba.h2h", subject: null, name: null, line: null });
    expect(dropBroken([w, ah(-6.5, 1.3, 3.5, { ...nba, row: "nba.handicap" })]).rows).toEqual([w]);
  });

  it("en dubbelchans sparad som 1X2 fäller inte handikappet", () => {
    expect(dropBroken([winner(1.231, 1.271, 2.216), ah(-1.5, 5, 1.15)]).handicaps).toEqual([]);
  });
});
