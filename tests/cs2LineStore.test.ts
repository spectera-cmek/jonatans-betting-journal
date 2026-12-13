import { describe, it, expect } from "vitest";
import { captureSummaryLine, changedLines, unmatchedEvents, type CaptureSummary } from "../lib/cs2/lineStore";
import { latestLineVersions, lineKey, matchHandicapProblem, maxMatchHandicap } from "../lib/cs2/lineInput";
import { latestPerLine } from "../lib/cs2/settle";

const kills = (line: number, overOdds: number | null, underOdds: number | null, playerId = 7) => ({
  market: "kills",
  scope: "map1",
  playerId,
  player2Id: null,
  teamId: null,
  line,
  overOdds,
  underOdds,
});

describe("automatiska linjer", () => {
  it("nyckeln skiljer på linje och spelare men inte på odds", () => {
    expect(lineKey(kills(15.5, 1.8, 2))).toBe(lineKey(kills(15.5, 1.9, 1.9)));
    expect(lineKey(kills(15.5, 1.8, 2))).not.toBe(lineKey(kills(16.5, 1.8, 2)));
    expect(lineKey(kills(15.5, 1.8, 2))).not.toBe(lineKey(kills(15.5, 1.8, 2, 8)));
  });

  it("sparar nya linjer och ändrade odds, inte oförändrade", () => {
    const saved = [
      { id: 1, ...kills(15.5, 1.8, 2) },
      { id: 2, ...kills(16.5, 2.1, 1.7) },
      // Senare version av 16,5 — den jämförs mot.
      { id: 3, ...kills(16.5, 2.2, 1.65) },
    ];
    const rows = [kills(15.5, 1.8, 2), kills(16.5, 2.1, 1.7), kills(17.5, 2.5, 1.5)];
    const out = changedLines(rows, saved);
    expect(out.map((r) => r.line)).toEqual([16.5, 17.5]);
  });

  it("samma linje två gånger i bokens svar sparas en gång", () => {
    expect(changedLines([kills(15.5, 1.8, 2), kills(15.5, 1.8, 2)], [])).toHaveLength(1);
  });
});

describe("facit per linje", () => {
  const proj = (id: number, bookmaker: string | null, line: number, matchId = 1, lineId: number | null = id) => ({
    id,
    matchId,
    lineId,
    bookmaker,
    ...kills(line, null, null),
  });

  it("räknar den senaste versionen per linje och bok", () => {
    const out = latestPerLine([proj(1, "Unibet", 15.5), proj(5, "Unibet", 15.5), proj(3, "Unibet", 15.5)]);
    expect(out.map((r) => r.id)).toEqual([5]);
  });

  it("håller isär böcker, matcher och linjer", () => {
    const out = latestPerLine([proj(1, "Unibet", 15.5), proj(2, "Bet365", 15.5), proj(3, "Unibet", 16.5), proj(4, "Unibet", 15.5, 2)]);
    expect(out).toHaveLength(4);
  });

  it("bokens namn jämförs utan skiftläge och mellanslag", () => {
    expect(latestPerLine([proj(1, "Svenskaspel ", 15.5), proj(2, "svenskaspel", 15.5)])).toHaveLength(1);
  });

  it("projektioner utan linje räknas var för sig", () => {
    expect(latestPerLine([proj(1, null, 15.5, 1, null), proj(2, null, 15.5, 1, null)])).toHaveLength(2);
  });
});

describe("karthandikapp per format", () => {
  it("högsta möjliga karthandikapp", () => {
    expect(maxMatchHandicap("bo1")).toBe(0);
    expect(maxMatchHandicap("bo3")).toBe(1.5);
    expect(maxMatchHandicap("bo5")).toBe(2.5);
  });
});

describe("spärr mot rundhandikapp som karthandikapp", () => {
  const h = (line: number, market = "match_handicap") => ({ market, line });
  it("Bo5 ±2,5 och Bo3 ±1,5 är riktiga karthandikapp", () => {
    expect(matchHandicapProblem(h(-2.5), "bo5")).toBeNull();
    expect(matchHandicapProblem(h(1.5), "bo3")).toBeNull();
  });
  it("större linjer och allt i Bo1 spärras", () => {
    expect(matchHandicapProblem(h(-2.5), "bo3")).toMatch(/rundhandikapp/);
    expect(matchHandicapProblem(h(-1.5), "bo1")).toMatch(/rundhandikapp/);
    expect(matchHandicapProblem(h(3.5), "bo5")).toMatch(/rundhandikapp/);
  });
  it("kartans rundhandikapp berörs inte", () => {
    expect(matchHandicapProblem(h(-6.5, "map_handicap"), "bo3")).toBeNull();
  });
});

describe("senaste versionen på matchsidan", () => {
  const base = { market: "kills", scope: "map1", playerId: 7, player2Id: null, teamId: null, line: 15.5 };
  it("en rad per linje och bok, den senaste", () => {
    const out = latestLineVersions([
      { ...base, id: 1, bookmaker: "Unibet" },
      { ...base, id: 5, bookmaker: "Unibet" },
      { ...base, id: 3, bookmaker: "unibet " },
    ]);
    expect(out.map((r) => r.id)).toEqual([5]);
  });
  it("olika böcker och linjer hålls isär", () => {
    const out = latestLineVersions([
      { ...base, id: 1, bookmaker: "Unibet" },
      { ...base, id: 2, bookmaker: "Bet365" },
      { ...base, id: 3, line: 16.5, bookmaker: "Unibet" },
      { ...base, id: 4, bookmaker: null },
    ]);
    expect(out.map((r) => r.id)).toEqual([4, 3, 2, 1]);
  });
});

describe("cs2:lines sammanfattning", () => {
  const sum: CaptureSummary = {
    matches: 4,
    found: 2,
    saved: 12,
    unchanged: 30,
    skipped: 2,
    errors: [],
    perMatch: [
      { name: "Vitality – MOUZ", status: "prissatt", lines: 42 },
      { name: "1win – FURIA", status: "saknas", lines: 0 },
      { name: "NaVi – Spirit", status: "prissatt", lines: 8 },
      { name: "Aurora – Liquid", status: "ingen data", lines: 0 },
    ],
    notInDb: ["G2 – Falcons"],
  };

  it("antalen först, sedan matcherna utan linjer och sist de prissatta", () => {
    expect(captureSummaryLine(sum, "Unibet")).toBe(
      "2/4 matcher hos Unibet, 12 linjer sparade, 30 oförändrade, 2 hoppade över · saknas hos Unibet: 1win–FURIA · utan lag/data: Aurora–Liquid · hos Unibet men saknas i databasen: G2–Falcons · prissatta: Vitality–MOUZ 42, NaVi–Spirit 8"
    );
  });

  it("tomma listor utelämnas", () => {
    expect(captureSummaryLine({ ...sum, matches: 0, found: 0, saved: 0, unchanged: 0, skipped: 0, perMatch: [], notInDb: [] }, "Unibet")).toBe(
      "0/0 matcher hos Unibet, 0 linjer sparade, 0 oförändrade, 0 hoppade över"
    );
  });

  it("Unibet-matcher med bevakat lag som ingen databasmatch kopplats till, inom fönstret", () => {
    const now = new Date("2026-12-12T08:00:00Z");
    const until = new Date("2026-12-19T08:00:00Z");
    const tracked = [
      { id: 1, name: "FURIA" },
      { id: 2, name: "1win" },
      { id: 3, name: "Vitality" },
      { id: 4, name: "Natus Vincere" },
    ];
    const events = [
      { id: 10, homeName: "Vitality", awayName: "MOUZ", start: "2026-12-12T12:00:00Z" }, // kopplad
      { id: 11, homeName: "1win", awayName: "FURIA", start: "2026-12-12T14:00:00Z" },
      { id: 12, homeName: "Okänt", awayName: "Andra", start: "2026-12-12T15:00:00Z" }, // inget bevakat lag
      { id: 13, homeName: "FURIA", awayName: "Vitality", start: "2026-12-12T07:00:00Z" }, // redan startad
      { id: 14, homeName: "FURIA", awayName: "MOUZ", start: "2026-12-12T13:00:00Z" },
      { id: 15, homeName: "Prestige Esport", awayName: "Natus Vincere Junior", start: "2026-12-12T16:00:00Z" }, // akademilag
      { id: 16, homeName: "Team Vitality", awayName: "Aurora", start: "2026-12-20T12:00:00Z" }, // efter fönstret
    ];
    expect(unmatchedEvents(events, new Set([10]), tracked, now, until)).toEqual(["FURIA – MOUZ", "1win – FURIA"]);
  });
});
