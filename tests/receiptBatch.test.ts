import { describe, it, expect } from "vitest";
import { answer, batchItems, markSaved, resolveBatch, runPool, type BatchItem, type LoggedBet } from "../lib/receiptBatch";
import { createPayload } from "../lib/betslipPrefill";
import { buildBetData } from "../lib/betInput";
import type { ParsedBetWithDupe } from "../lib/betslipExtract";

const parsed = (over: Partial<ParsedBetWithDupe> = {}): ParsedBetWithDupe => ({
  event: "Arsenal vs Chelsea", homeTeam: "Arsenal", awayTeam: "Chelsea", sport: "Football",
  league: "Premier League", market: "h2h", marketCategory: "Matchvinnare", marketScope: "match",
  selection: "Arsenal", selectionSide: "home", line: null, betType: "single", legs: null,
  odds: 1.95, stakeKr: 150, importRef: null, bookmaker: "Betsson",
  eventAt: "2026-12-22T20:45:00+01:00", placedAt: null, boosted: false, duplicate: null, ...over,
});
const items = (image: number, ...bets: Partial<ParsedBetWithDupe>[]) =>
  batchItems(bets.map(parsed), { image, unitValue: 100 });
const one = (over: Partial<ParsedBetWithDupe> = {}, bets: LoggedBet[] = []) => resolveBatch(items(0, over), bets)[0];
const logged = (over: Partial<LoggedBet> = {}): LoggedBet => ({
  event: "Arsenal vs Chelsea", selection: "Arsenal", odds: 1.95, stakeUnits: 1.5, bookmaker: "Betsson",
  eventAt: "2026-12-22T19:45:00.000Z", placedAt: "2026-12-22T10:00:00.000Z", outcome: "win", ...over,
});

describe("status", () => {
  it("är klar och förvald när allt gick att läsa", () => {
    expect(one()).toMatchObject({ kind: "ready", selected: true, canSave: true, missing: [], reasons: [] });
  });
  it.each([
    [{ bookmaker: null }, "bookmaker", "Bolag saknas"],
    [{ odds: null }, "odds", "Odds saknas"],
    [{ stakeKr: null }, "stakeUnits", "Insats saknas"],
    [{ event: " " }, "event", "Match saknas"],
    [{ selection: "" }, "selection", "Spel saknas"],
  ])("frågar efter det som saknas: %o", (over, field, reason) => {
    expect(one(over)).toMatchObject({ kind: "needs", canSave: false, selected: false, missing: [field], reasons: [reason] });
  });
  it("går inte att bocka i så länge något saknas", () => {
    const [it] = items(0, { bookmaker: null });
    expect(resolveBatch([{ ...it, override: true }], [])[0].selected).toBe(false);
  });
  it("blir klar när svaret fyllts i, och fältet står kvar medan man skriver", () => {
    let list = items(0, { odds: null });
    list = answer(list, list[0].id, "odds", "2,1");
    const [row] = resolveBatch(list, []);
    expect(row).toMatchObject({ kind: "ready", selected: true });
    expect(row.item.asked).toEqual(["odds"]);
    expect(row.item.prefill.form.odds).toBe("2.1");
  });
  it("tar inte emot odds under 1,01 eller insats noll", () => {
    expect(one({ odds: 1.005 }).missing).toEqual(["odds"]);
    let list = items(0, { stakeKr: null });
    list = answer(list, list[0].id, "stakeUnits", "0");
    expect(resolveBatch(list, [])[0].missing).toEqual(["stakeUnits"]);
  });
});

describe("osäker tolkning", () => {
  const legs = [{ selection: "A", event: "", odds: 2 }, { selection: "B", event: "", odds: 1.5 }];
  it("en kombination med färre än två ben måste godkännas", () => {
    const row = one({ betType: "accumulator", legs: [legs[0]] });
    expect(row).toMatchObject({ kind: "needs", canSave: true, selected: false, reasons: ["Ben saknas"] });
    expect(resolveBatch([{ ...row.item, override: true }], [])[0].selected).toBe(true);
  });
  it("odds som inte stämmer med benen måste godkännas, men inte vid boost", () => {
    expect(one({ betType: "accumulator", legs, odds: 3 }).kind).toBe("ready");
    expect(one({ betType: "accumulator", legs, odds: 2 }).reasons).toEqual(["Odds stämmer inte med benen"]);
    expect(one({ betType: "accumulator", legs, odds: 3.6, boosted: true }).kind).toBe("ready");
    expect(one({ betType: "betbuilder", legs, odds: 2.4 }).kind).toBe("ready");
  });
  it("säger till när datumet inte stod på kvittot", () => {
    expect(one({ eventAt: null }).notes).toContain("Datum saknas på kvittot");
    expect(one().notes).toEqual([]);
  });
});

describe("finns redan", () => {
  const dup = { betId: "x", event: "e", selection: "s" };
  it("är avbockad men går att välja ändå", () => {
    const row = one({ importRef: "R1", duplicate: dup });
    expect(row).toMatchObject({ kind: "dupe", selected: false, canSave: true });
    expect(resolveBatch([{ ...row.item, override: true }], [])[0].selected).toBe(true);
  });
  it("hittar ett redan loggat spel utan kvittonummer", () => {
    expect(one({}, [logged()]).kind).toBe("dupe");
    expect(one({}, [logged({ stakeUnits: 2 })]).kind).toBe("ready");
    expect(one({}, [logged({ bookmaker: "Unibet" })]).kind).toBe("ready");
    expect(one({}, [logged({ eventAt: "2026-12-21T19:45:00.000Z" })]).kind).toBe("ready");
  });
  it("samma spel i två bilder: det andra är dubbletten", () => {
    expect(resolveBatch([...items(0, {}), ...items(1, {})], []).map((r) => r.kind)).toEqual(["ready", "dupe"]);
    expect(resolveBatch([...items(0, { importRef: "R1" }), ...items(1, { importRef: "R1", odds: 1.9 })], []).map((r) => r.kind)).toEqual(["ready", "dupe"]);
  });
  it("olika kvittonummer är olika spel, och två spel på samma kvitto också", () => {
    expect(resolveBatch([...items(0, { importRef: "R1" }), ...items(1, { importRef: "R2" })], []).map((r) => r.kind)).toEqual(["ready", "ready"]);
    expect(resolveBatch(items(0, { importRef: "R1" }, { importRef: "R1", selection: "X" }), []).map((r) => r.kind)).toEqual(["ready", "ready"]);
  });
  it("dubbletten är kvar som dubblett när det första sparats", () => {
    const list = [...items(0, { importRef: "R1" }), ...items(1, { importRef: "R1", odds: 1.9 })];
    const left = markSaved(list, list[0].id);
    expect(resolveBatch(left, []).map((r) => [r.kind, r.selected])).toEqual([["dupe", false]]);
  });
});

describe("många på samma match", () => {
  it("visar antalet öppna från två och uppåt", () => {
    const open = (n: number) => Array.from({ length: n }, () => logged({ outcome: "pending", selection: "annat" }));
    expect(one({}, open(1)).notes).toEqual([]);
    expect(one({}, open(3)).notes).toEqual(["3 öppna på matchen"]);
  });
});

describe("det som sparas", () => {
  it("är samma sak som formuläret skickar, med klockslag och kvittonummer", () => {
    const [it] = items(0, { importRef: "R1" });
    const p = createPayload(it.prefill.form, it.prefill);
    expect(p).toMatchObject({ importRef: "R1", eventAt: "2026-12-22T20:45:00+01:00", bookmaker: "Betsson", odds: "1.95", stakeUnits: "1.5", line: null });
    expect(buildBetData(p as never, { partial: false })).toMatchObject({ outcome: "pending", profitUnits: null, stakeUnits: 1.5, market: "h2h", selectionSide: "home" });
  });
  it("hittar inte på en sport", () => {
    // Servern läser annars varje "A vs B" utan sport som MMA.
    let list = items(0, { sport: null, league: null, event: "Kim vs Lee", homeTeam: null, awayTeam: null });
    expect(resolveBatch(list, [])[0]).toMatchObject({ canSave: false, reasons: ["Sport saknas"] });
    list = answer(list, list[0].id, "sport", "Tennis");
    const { form } = list[0].prefill;
    expect(resolveBatch(list, [])[0].kind).toBe("ready");
    expect(buildBetData(createPayload(form, list[0].prefill) as never, { partial: false }).sport).toBe("Tennis");
  });
});

describe("runPool", () => {
  it("kör högst så många samtidigt och tappar ingen", async () => {
    let now = 0, max = 0;
    const done: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      max = Math.max(max, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      done.push(n);
    });
    expect(max).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
