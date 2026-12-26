// Raden per eget spel i mina-spel.csv. Allt är påhittat.
import { describe, it, expect } from "vitest";
import { OWN_HEADER, ownRecord, type OwnResult } from "../lib/dataset/ownCsv";
import type { Priced } from "../lib/dataset/link";

const hit = { fixtureId: "f1", row: "football.corners.team", period: "full", side: "over", subject: "home", line: 5.5, name: null } as const;
const fresh: Priced = {
  ok: true,
  hit,
  best: 2.05,
  price: { closingOdds: 1.9, closingCapturedAt: "2026-12-01T18:00:00.000Z", closingSource: "fair:pinnacle", raw: 1.8, book: "pinnacle" },
};
const taken: Priced = { ok: false, reason: "har redan stängningsodds" };

const result = (over: Partial<OwnResult> = {}, bet: Partial<OwnResult["bet"]> = {}): OwnResult => ({
  bet: {
    id: "b1",
    placedAt: new Date("2026-12-01T10:00:00.000Z"),
    league: "Påhittsligan",
    event: "Norrby Bears - Söder Hawks",
    selection: "Norrby Bears hörnor över 5.5",
    odds: 2,
    bookmaker: "Coolbet",
    closingOdds: null,
    closingSource: null,
    closingCapturedAt: null,
    ...bet,
  },
  sport: "fotboll",
  fixtureId: "f1",
  priced: fresh,
  again: null,
  ...over,
});

const read = (r: OwnResult) => {
  const cells = ownRecord(r, "Norrby Bears").split(";");
  expect(cells).toHaveLength(OWN_HEADER.length);
  return Object.fromEntries(OWN_HEADER.map((name, i) => [name, cells[i]]));
};

const saved = { closingOdds: 1.95, closingSource: "fair:pinnacle", closingCapturedAt: new Date("2026-12-01T17:55:00.000Z") };

describe("ownRecord", () => {
  it("ett nytt pris", () => {
    expect(read(result())).toMatchObject({
      odds: "2", matchId: "f1", marknad: "football.corners.team", sida: "over", linje: "5,5", lag: "Norrby Bears",
      rättvist: "1,9", källa: "fair:pinnacle", stängning: "1,8", tid: "2026-12-01T18:00:00.000Z", "clv %": "5,3", skäl: "", "bästa pris vid läggning": "2,05",
    });
  });

  it("ett sparat arkivpris står kvar i filen, med marknaden från en ny uträkning", () => {
    expect(read(result({ priced: taken, again: fresh }, saved))).toMatchObject({
      marknad: "football.corners.team", linje: "5,5", lag: "Norrby Bears", rättvist: "1,95", källa: "fair:pinnacle", stängning: "1,8",
      tid: "2026-12-01T17:55:00.000Z", "clv %": "2,6", skäl: "", "bästa pris vid läggning": "2,05",
    });
  });

  it("det sparade priset visas även när det inte går att räkna om", () => {
    const again: Priced = { ok: false, reason: "linjen saknas hos bolagen", check: true };
    expect(read(result({ priced: taken, again }, saved))).toMatchObject({ marknad: "", rättvist: "1,95", "clv %": "2,6", skäl: "", kontrollera: "" });
  });

  it("ett äldre pris är inte rättvist: skälet står kvar och priset lämnas tomt", () => {
    for (const closingSource of ["legacy", null]) {
      expect(read(result({ priced: taken, again: fresh }, { closingOdds: 1.95, closingSource }))).toMatchObject({
        marknad: "", rättvist: "", källa: "", "clv %": "", skäl: "har redan stängningsodds",
      });
    }
  });

  it("utan pris: skälet, och ja när det ska kontrolleras för hand", () => {
    expect(read(result({ priced: { ok: false, reason: "oddset är högre än alla bolags pris", check: true, hit, raw: 1.4, best: 1.5 } }))).toMatchObject({
      marknad: "football.corners.team", rättvist: "", stängning: "1,4", skäl: "oddset är högre än alla bolags pris", kontrollera: "ja", "bästa pris vid läggning": "1,5",
    });
  });
});
