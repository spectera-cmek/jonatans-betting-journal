import { describe, expect, it } from "vitest";
import { betMarket, type BetText } from "../lib/betMarket";
import { sameName } from "../lib/dataset/facit";

// Ett ord till i en tydlig speltext får aldrig ge en annan läsning.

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

type Case = [selection: string, fields?: Partial<BetText>];

const winner: Partial<BetText> = { market: "h2h", marketCategory: "Matchvinnare", marketScope: "match" };
const player: Partial<BetText> = { marketScope: "player" };
const points: Partial<BetText> = { marketScope: "player", marketCategory: "Spelarpoäng" };
const total: Partial<BetText> = { marketScope: "match", marketCategory: "Totalt" };
const kills: Partial<BetText> = { marketScope: "player", marketCategory: "Kills" };

const CASES: Record<string, Case[]> = {
  Football: [
    ["Norrby Bears", winner],
    ["Söder Hawks (Fulltid)", winner],
    ["Oavgjort", winner],
    ["Norrby Bears (DNB)"],
    ["Över 2.5 mål"],
    ["Under 3.5 mål"],
    ["Söder Hawks Över 0.5 mål"],
    ["Under 9.5 hörnor"],
    ["Norrby Bears Över 4.5 hörnor"],
    ["Under 5.5 kort"],
    ["Båda lagen gör mål: Nej"],
    ["Norrby Bears -1.5 (handikapp)"],
    ["Ola Norén - Över 0.5 skott på mål", player],
    ["Ola Norén Över 1.5 skott", player],
    ["Norén, Ola - 1+ Skott på mål", player],
    ["Ola Norén - Över 1.5 fouls", player],
    ["Ola Norén gör mål", player],
    ["Ola Norén gör mål: Nej", player],
    ["Ola Norén får ett kort", player],
    ["Gör mål: Ola Norén - Ja", player],
  ],
  Basketball: [
    ["Norrby Bears", winner],
    ["Söder Hawks (moneyline)", winner],
    ["Norrby Bears -4.5", { marketCategory: "Handikapp", marketScope: "match" }],
    ["Söder Hawks +7.5", { marketCategory: "Handikapp", marketScope: "match" }],
    ["Över 213.5", total],
    ["Under 228.5 poäng", total],
    ["Ola Norén - Över 14.5", points],
    ["Ola Norén - Under 22.5 poäng", points],
    ["Ola Norén Över 6.5 returer", points],
    ["Ola Norén Över 4.5 assists", points],
    ["Ola Norén: 3+ gjorda treor", points],
    ["Ola Norén 10+ poäng", points],
    ["Ola Norén minst 10 poäng", points],
    ["Ola Norén Över 28.5 PRA", points],
    ["Ola Norén Över 20.5 poäng och returer", points],
    ["Ola Norén över 21.5 poäng + assist", points],
    ["Ola Norén (SÖD Hawks) - Över 12.5 poäng", points],
    ["Ola Norén Over 8.5 returer (inkl. förlängning)", points],
    ["Norén, Ola - Över 9.5 poäng", points],
    ["Ola Norén - Över 7.5", { marketScope: "player", marketCategory: "Assists" }],
  ],
  Esports: [
    ["Norrby Bears", winner],
    ["Söder Hawks (matchvinnare)", winner],
    ["Norrby Bears vinner Karta 2", winner],
    ["Söder Hawks (Map 1 Winner)"],
    ["Norrby Bears -1.5 (karthandikapp)"],
    ["Söder Hawks +1.5"],
    ["Norrby Bears -3.5 (karta 1)"],
    ["Över 2.5 kartor"],
    ["Under 2.5 kartor"],
    ["Under 21.5 rundor (karta 1)"],
    ["ola Över 18.5 kills (karta 2)", kills],
    ["w0la - Över 12.5 totala kills (Karta 1)", kills],
    ["Karta 3: oLa över 13.5 kills", kills],
    ["Ola Över 5.5 huvudskott (karta 1)", kills],
    ["Ola Under 14.5 kills (Karta 1)", kills],
    ["Ola - Över 19.5 (Karta 2)", kills],
    ["Ola (Norrby Bears) Över 15.5 kills (karta 1)", kills],
    ["Ola Total Kills (Map 2) Över 14.5", kills],
    ["Ola Över 7.5 headshots (Karta 1)", kills],
    ["Ola Över 16.5 kills karta 1", kills],
  ],
};

const EXTRA = [
  "nej", "inte", "ej", "ingen", "inga", "inget", "aldrig", "not", "utan",
  "(HT)", "halvtid", "förlängning", "(0-30 min)", "(75-90 min)", "i förlängningen",
  "kort", "rött", "hörnor", "frisparkar", "vunna", "offensiva", "deaths", "ADR", "opening", "Pts", "Reb",
  "%", "meter", "procent", "vinner", "Vinner", "(Norrby Bears vinner)", "först", "Först", "sista",
  "nästa", "Nästa", "minst två", "två", "(3-väg)", "1X", "ordinarie tid", "1X2", "(Nej)", ": NO", "OT", "PR", "Blocked", "Fantasy", "Per Berg",
];

/**
 * Ord som får stå med, men då måste läsningen vara densamma: tillåtna i fotboll, vinnarord i
 * ett vinnarspel och ett ord som redan står i texten.
 */
function allowed(extra: string, sport: string, selection: string, fields: Partial<BetText>): boolean {
  if (sport === "Football" && ["ordinarie tid", "1X2"].includes(extra)) return true;
  if (/^vinner$/i.test(extra) && (fields === winner || /winner|vinnare|\(dnb\)/i.test(selection))) return true;
  return selection.toLowerCase().includes(extra.toLowerCase());
}

const read = (b: BetText) => {
  const r = betMarket(b);
  return r.ok ? r.m : null;
};

/** Ett nej sist vänder en ja-läsning: det är rätt, inte ett fel. */
const ANSWERS = ["(Nej)", ": NO"];

describe.each(Object.entries(CASES))("betMarket: ett ord till (%s)", (sport, cases) => {
  it.each(cases)("%s", (selection, fields = {}) => {
    const bet: BetText = { ...base, ...fields, sport, selection };
    const original = read(bet);
    expect(original).not.toBeNull();
    const words = selection.split(" ");
    const wrong: string[] = [];
    for (const extra of EXTRA) {
      for (let i = 0; i <= words.length; i++) {
        const changed = [...words.slice(0, i), extra, ...words.slice(i)].join(" ");
        const got = read({ ...bet, selection: changed });
        if (got === null) continue;
        if (allowed(extra, sport, selection, fields) && JSON.stringify(got) === JSON.stringify(original)) continue;
        if (ANSWERS.includes(extra) && i === words.length && (got.side === "under" || got.side === "no")) continue;
        // Ordet lästes som en spelares namn i ett matchspel. Ingen spelare heter så, så sameName stoppar det.
        if (got.name === extra && !original!.name && got.side === original!.side && got.line === original!.line) continue;
        // Ett ord som hamnat i namnet: sameName stoppar det innan ett pris skrivs.
        const { name, ...rest } = got;
        const { name: before, ...same } = original!;
        if (name && before && JSON.stringify(rest) === JSON.stringify(same) && !sameName(name, before)) continue;
        wrong.push(`${changed} => ${JSON.stringify(got)}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("statistiken i kupongens rubrik", () => {
  const nba: BetText = { ...base, sport: "Basketball", league: "NBA", marketScope: "player", marketCategory: "Spelarpoäng" };
  const slip = (market: string) => JSON.stringify([{ market }]);
  const read = (selection: string, market: string, over: Partial<BetText> = {}) => {
    const r = betMarket({ ...nba, selection, legs: slip(market), ...over });
    return r.ok ? r.m.row : r.reason;
  };

  it.each([
    ["Poäng och returer - Ö/U", "nba.pr.player"],
    ["Poäng och assists - Ö/U", "nba.pa.player"],
    ["Assists och returer - Ö/U", "nba.ra.player"],
    ["Poäng, assists och returer - Ö/U", "nba.pra.player"],
    ["Returer - Ö/U", "nba.rebounds.player"],
  ])("%s", (header, row) => {
    expect(read("Ola Norén - Över 31.5 - 1.93", header)).toBe(row);
  });

  it("rubriken går före kategorin", () => {
    expect(read("Ola Norén - Över 9.5 - 1.69", "Assists och returer - Ö/U", { marketCategory: "Assists" })).toBe("nba.ra.player");
  });

  it("en okänd rubrik ger ingen statistik", () => {
    expect(read("Ola Norén - Över 31.5 - 1.93", "Poäng och annat - Ö/U", { marketCategory: "Övrigt" })).toBe("statistiken går inte att läsa");
  });

  it.each([
    ["Över 3.5", "Spelare - Skott"],
    ["Norrby Bears Över 3.5", "Spelare - Fouls"],
    ["Under 4.5", "Spelare - Målgivande passning"],
  ])("ett lag- eller matchspel med spelarrubrik är inte kort: %s (%s)", (selection, header) => {
    const football = { sport: "Football", league: null, marketScope: null, marketCategory: "Övrigt" };
    expect(read(selection, header, football)).toBe("marknaden går inte att läsa");
    expect(read(selection, "Antal kort", { ...football, marketCategory: "Kort & fouls" })).toMatch(/^football\.cards/);
  });

  it("statistiken i texten läses som förut, också med en annan rubrik", () => {
    expect(read("Ola Norén Över 21.5 poäng", "Returer - Ö/U")).toBe("nba.points.player");
  });
});
