import { describe, it, expect } from "vitest";
import { autoGradeBlocker, gradeBet, inferSelection, type AutoGradeBet } from "../lib/grading";

describe("gradeBet h2h", () => {
  it("home win", () => {
    expect(gradeBet({ market: "h2h", selectionSide: "home" }, { homeScore: 2, awayScore: 1 })).toBe("win");
    expect(gradeBet({ market: "h2h", selectionSide: "home" }, { homeScore: 0, awayScore: 1 })).toBe("loss");
  });
  it("away win", () => {
    expect(gradeBet({ market: "h2h", selectionSide: "away" }, { homeScore: 1, awayScore: 2 })).toBe("win");
  });
  it("draw selection", () => {
    expect(gradeBet({ market: "h2h", selectionSide: "draw" }, { homeScore: 1, awayScore: 1 })).toBe("win");
    expect(gradeBet({ market: "h2h", selectionSide: "draw" }, { homeScore: 2, awayScore: 1 })).toBe("loss");
  });
  it("home bet loses on a draw (no draw refund in h2h 2-way logic)", () => {
    expect(gradeBet({ market: "h2h", selectionSide: "home" }, { homeScore: 1, awayScore: 1 })).toBe("loss");
  });
});

describe("gradeBet totals", () => {
  it("over wins when total exceeds line", () => {
    expect(gradeBet({ market: "totals", selectionSide: "over", line: 2.5 }, { homeScore: 2, awayScore: 1 })).toBe("win");
  });
  it("over loses when total is under line", () => {
    expect(gradeBet({ market: "totals", selectionSide: "over", line: 2.5 }, { homeScore: 1, awayScore: 1 })).toBe("loss");
  });
  it("under wins when total below line", () => {
    expect(gradeBet({ market: "totals", selectionSide: "under", line: 2.5 }, { homeScore: 1, awayScore: 1 })).toBe("win");
  });
  it("exact line on a whole number is a push", () => {
    expect(gradeBet({ market: "totals", selectionSide: "over", line: 3 }, { homeScore: 2, awayScore: 1 })).toBe("push");
    expect(gradeBet({ market: "totals", selectionSide: "under", line: 3 }, { homeScore: 2, awayScore: 1 })).toBe("push");
  });
});

describe("gradeBet spreads", () => {
  it("half line never pushes", () => {
    // home -0.5, home wins by 1 -> covers
    expect(gradeBet({ market: "spreads", selectionSide: "home", line: -0.5 }, { homeScore: 1, awayScore: 0 })).toBe("win");
    // home -1.5, home wins by 1 -> does not cover
    expect(gradeBet({ market: "spreads", selectionSide: "home", line: -1.5 }, { homeScore: 1, awayScore: 0 })).toBe("loss");
  });
  it("whole line can push", () => {
    // home -1, home wins by exactly 1 -> push
    expect(gradeBet({ market: "spreads", selectionSide: "home", line: -1 }, { homeScore: 1, awayScore: 0 })).toBe("push");
  });
  it("away handicap", () => {
    // away +1.5, away loses by 1 -> covers
    expect(gradeBet({ market: "spreads", selectionSide: "away", line: 1.5 }, { homeScore: 2, awayScore: 1 })).toBe("win");
  });
});

describe("gradeBet manual fallthrough", () => {
  it("returns null for other markets", () => {
    expect(gradeBet({ market: "other", selectionSide: "home" }, { homeScore: 1, awayScore: 0 })).toBeNull();
  });
  it("returns null for missing line on totals", () => {
    expect(gradeBet({ market: "totals", selectionSide: "over" }, { homeScore: 1, awayScore: 0 })).toBeNull();
  });
});

describe("inferSelection", () => {
  it("detects over/under", () => {
    expect(inferSelection("Over 2.5")).toEqual({ market: "totals", side: "over", line: 2.5 });
    expect(inferSelection("u 1.5")).toEqual({ market: "totals", side: "under", line: 1.5 });
  });
  it("detects draw", () => {
    expect(inferSelection("Draw")).toEqual({ market: "h2h", side: "draw" });
  });
  it("matches team names to sides", () => {
    expect(inferSelection("Arsenal", "Arsenal", "Chelsea")).toEqual({ market: "h2h", side: "home" });
    expect(inferSelection("Chelsea", "Arsenal", "Chelsea")).toEqual({ market: "h2h", side: "away" });
  });
  it("returns empty when nothing matches", () => {
    expect(inferSelection("BTTS Yes")).toEqual({});
  });
});

describe("gradeBet kvartslinjer", () => {
  const totals = (side: string, line: number, h: number, a: number) =>
    gradeBet({ market: "totals", selectionSide: side, line }, { homeScore: h, awayScore: a });
  const spread = (side: string, line: number, h: number, a: number) =>
    gradeBet({ market: "spreads", selectionSide: side, line }, { homeScore: h, awayScore: a });

  it("delar totalen i två halvor", () => {
    expect(totals("over", 2.25, 1, 1)).toBe("half_loss");
    expect(totals("under", 2.25, 1, 1)).toBe("half_win");
    expect(totals("over", 2.75, 2, 1)).toBe("half_win");
    expect(totals("under", 2.75, 2, 1)).toBe("half_loss");
    expect(totals("over", 2.25, 2, 1)).toBe("win");
    expect(totals("over", 2.75, 1, 1)).toBe("loss");
  });
  it("delar handikappet i två halvor", () => {
    expect(spread("home", -0.25, 1, 1)).toBe("half_loss");
    expect(spread("away", 0.25, 1, 1)).toBe("half_win");
    expect(spread("home", -0.75, 2, 1)).toBe("half_win");
    expect(spread("away", 0.75, 2, 1)).toBe("half_loss");
    expect(spread("home", -0.25, 2, 1)).toBe("win");
    expect(spread("home", -0.75, 1, 1)).toBe("loss");
  });
  it("vägrar linjer som inte är jämna fjärdedelar", () => {
    expect(totals("over", 2.3, 2, 1)).toBeNull();
  });
});

describe("inferSelection svenska former", () => {
  it("klarar över/under och decimalkomma", () => {
    expect(inferSelection("Över 2.5")).toEqual({ market: "totals", side: "over", line: 2.5 });
    expect(inferSelection("Under 2,5")).toEqual({ market: "totals", side: "under", line: 2.5 });
    expect(inferSelection("ö2,75")).toEqual({ market: "totals", side: "over", line: 2.75 });
    expect(inferSelection("O 2,5 mål")).toEqual({ market: "totals", side: "over", line: 2.5 });
  });
  it("klarar lag med handikapp", () => {
    expect(inferSelection("Arsenal -0,5", "Arsenal", "Chelsea")).toEqual({ market: "spreads", side: "home", line: -0.5 });
    expect(inferSelection("Chelsea +1.5", "Arsenal", "Chelsea")).toEqual({ market: "spreads", side: "away", line: 1.5 });
    expect(inferSelection("Arsenal (−1)", "Arsenal", "Chelsea")).toEqual({ market: "spreads", side: "home", line: -1 });
  });
  it("ger tomt svar när det är ovisst", () => {
    expect(inferSelection("Arsenal -0,5", "", "")).toEqual({});
    expect(inferSelection("Arsenal -0,5")).toEqual({});
    expect(inferSelection("Spurs -0.5", "Arsenal", "Chelsea")).toEqual({});
    expect(inferSelection("Över 2,0, 2,5")).toEqual({});
    expect(inferSelection("Over 2/2.5")).toEqual({});
    expect(inferSelection("Över 2.5 & båda lagen gör mål")).toEqual({});
    expect(inferSelection("Arsenal", "", "")).toEqual({});
  });
});

describe("autoGradeBlocker", () => {
  const h2h: AutoGradeBet = {
    market: "h2h",
    selection: "Arsenal",
    selectionSide: "home",
    line: null,
    marketCategory: "Matchvinnare",
    marketScope: "match",
    betType: "single",
    eventKind: "match",
    sport: "Football",
    homeTeam: "Arsenal",
    awayTeam: "Chelsea",
    legs: null,
  };
  const totals: AutoGradeBet = {
    ...h2h, market: "totals", selection: "Över 2,5", selectionSide: "over", line: 2.5, marketCategory: "Totalt",
  };
  const spreads: AutoGradeBet = {
    ...h2h, market: "spreads", selection: "Arsenal -0,5", line: -0.5, marketCategory: "Handikapp",
  };

  it("släpper igenom matchvinnare, totalt och handikapp på matchnivå", () => {
    expect(autoGradeBlocker(h2h)).toBeNull();
    expect(autoGradeBlocker(totals)).toBeNull();
    expect(autoGradeBlocker(spreads)).toBeNull();
    expect(autoGradeBlocker({ ...h2h, selection: "Arsenal att vinna" })).toBeNull();
    expect(autoGradeBlocker({ ...h2h, selection: "Oavgjort", selectionSide: "draw" })).toBeNull();
    expect(autoGradeBlocker({ ...totals, selection: "Totalt antal mål: Över 2.5" })).toBeNull();
  });

  it("härleder kategorin ur texten på gamla rader", () => {
    expect(autoGradeBlocker({ ...h2h, marketCategory: null })).toBeNull();
    expect(autoGradeBlocker({ ...totals, marketCategory: null })).toBeNull();
    expect(autoGradeBlocker({ ...totals, marketCategory: null, selection: "Över 9.5 hörnor" })).not.toBeNull();
    expect(autoGradeBlocker({ ...h2h, marketCategory: null, selection: "Något helt annat" })).not.toBeNull();
  });

  it.each(["Hörnor", "Kort & fouls", "Skott", "Skott på mål", "Halvlek", "Avancemang", "Dubbelchans"])(
    "stoppar kategorin %s",
    (marketCategory) => {
      expect(autoGradeBlocker({ ...totals, marketCategory })).not.toBeNull();
    }
  );

  it.each([
    "Över 9.5 hörnor",
    "Över 0.5 1:a halvlek",
    "Över 1.5 period 1",
    "Karta 1 över 21.5",
    "Över 3.5 kort",
    "Över 8.5 skott på mål",
    "Arsenal över 1.5",
    "Över 2.5 & båda lagen gör mål",
    "Över 2.0, 2.5",
  ])("stoppar dold marknad bakom totals: %s", (selection) => {
    expect(autoGradeBlocker({ ...totals, selection, line: Number(/\d+\.?\d*/.exec(selection)?.[0]) })).not.toBeNull();
  });

  it.each([
    "Arsenal vidare",
    "Arsenal 1:a halvlek",
    "Arsenal ordinarie tid eller förlängning",
    "Arsenal -1,5",
    "Arsenal flest hörnor",
    "Chelsea",
    "Oavgjort",
    "Arsenal eller oavgjort",
  ])("stoppar h2h när texten säger något annat: %s", (selection) => {
    expect(autoGradeBlocker({ ...h2h, selection })).not.toBeNull();
  });

  it("oavgjort i NFL är ingen förlust på matchvinnare", () => {
    const tie = { homeScore: 40, awayScore: 40 };
    expect(gradeBet({ market: "h2h", selectionSide: "home", sport: "American Football" }, tie)).toBeNull();
    expect(gradeBet({ market: "h2h", selectionSide: "home", sport: "Football" }, tie)).toBe("loss");
  });

  it("inkl. förlängning är slutresultatet i basket men inte i fotboll", () => {
    const nba = (selection: string): AutoGradeBet => ({ ...spreads, sport: "Basketball", homeTeam: "Orlando Magic", awayTeam: "Washington Wizards", selection, selectionSide: "away", line: 3.5 });
    expect(autoGradeBlocker(nba("Washington Wizards +3.5 (inkl. förlängning)"))).toBeNull();
    expect(autoGradeBlocker(nba("Washington Wizards +3.5 inklusive övertid"))).toBeNull();
    expect(autoGradeBlocker(nba("Washington Wizards +3.5 (1:a halvlek)"))).not.toBeNull();
    expect(autoGradeBlocker({ ...h2h, selection: "Arsenal (inkl. förlängning)" })).not.toBeNull();
    expect(inferSelection("Washington Wizards +3.5 (inkl. förlängning)", "Orlando Magic", "Washington Wizards")).toEqual({ market: "spreads", side: "away", line: 3.5 });
  });

  it("läser marknaden i importerade ben", () => {
    const legs = (market: string) => JSON.stringify([{ selection: "Över 2.5", market }]);
    expect(autoGradeBlocker({ ...totals, legs: legs("Goals Over/Under") })).toBeNull();
    expect(autoGradeBlocker({ ...totals, legs: legs("1st Half Goals") })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, legs: legs("Arsenal Total Goals") })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, legs: legs("Corners") })).not.toBeNull();
  });

  it("stoppar kombi, spelare, lagtotal, outright och linje som inte stämmer", () => {
    expect(autoGradeBlocker({ ...h2h, betType: "accumulator" })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, marketScope: "player" })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, marketScope: "team" })).not.toBeNull();
    expect(autoGradeBlocker({ ...h2h, eventKind: "outright" })).not.toBeNull();
    expect(autoGradeBlocker({ ...h2h, market: "other" })).not.toBeNull();
    expect(autoGradeBlocker({ ...h2h, selectionSide: null })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, line: null })).not.toBeNull();
    expect(autoGradeBlocker({ ...totals, line: 3.5 })).not.toBeNull();
    expect(autoGradeBlocker({ ...spreads, line: 0.5 })).not.toBeNull();
  });
});

// Mr Green visar hela målhandikapp som "Lag (-2.0)" med oavgjort som eget val:
// exakt på linjen är förlust. Se kvittot Jordanien–Argentina 2026-06-27.
describe("trevägshandikapp", () => {
  const green = {
    sport: "Football", market: "spreads", marketCategory: "Handikapp", bookmaker: "Mr Green",
    homeTeam: "Jordanien", awayTeam: "Argentina", selection: "Argentina (-2.0)", selectionSide: "away", line: -2,
  };
  const at = (over: object, homeScore: number, awayScore: number) => gradeBet({ ...green, ...over }, { homeScore, awayScore });

  it("helt målhandikapp hos Mr Green: exakt på linjen är förlust", () => {
    expect(autoGradeBlocker(green)).toBeNull();
    expect(at({}, 0, 2)).toBe("loss");
    expect(at({}, 0, 3)).toBe("win");
    expect(at({}, 0, 1)).toBe("loss");
    expect(at({ bookmaker: "mr green", selection: "Jordanien (+2.0)", selectionSide: "home", line: 2 }, 0, 2)).toBe("loss");
  });

  it("benets marknad kan säga det hos andra bolag", () => {
    for (const market of ["3-Way Handicap", "Handikapp 3-vägs", "Trevägshandikapp", "Three-way handicap"]) {
      const legs = JSON.stringify([{ market, selection: "Argentina (-2.0)" }]);
      expect(at({ bookmaker: "Bet365", legs }, 0, 2)).toBe("loss");
    }
  });

  it("andra bolag, andra sporter och halva linjer är som förut", () => {
    expect(at({ bookmaker: "Interwetten" }, 0, 2)).toBe("push");
    expect(at({ bookmaker: null }, 0, 2)).toBe("push");
    expect(at({ sport: "Basketball" }, 0, 2)).toBe("push");
    expect(at({ line: -2.25 }, 0, 2)).toBe("half_loss");
    expect(at({ line: -1.5 }, 0, 2)).toBe("win");
    expect(at({ market: "totals", selectionSide: "over", line: 2 }, 0, 2)).toBe("push");
  });
});
