import { describe, it, expect } from "vitest";
import { answer, batchItems, markFailed, markSaved, resolveBatch, runPool, saveItems, type BatchItem, type LoggedBet } from "../lib/receiptBatch";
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
});

describe("datum som inte stod på kvittot", () => {
  it("sparas aldrig som dagens datum utan att någon sagt ja", () => {
    const row = one({ eventAt: null });
    expect(row).toMatchObject({ kind: "needs", selected: false, canSave: true, reasons: ["Rätt datum?"] });
    expect(row.item.asked).toEqual(["eventAt"]);
    expect(resolveBatch([{ ...row.item, override: true }], [])[0].selected).toBe(true);
  });
  it("blir klar när datumet väljs, och går inte att tömma", () => {
    const list = items(0, { eventAt: null });
    expect(resolveBatch(answer(list, 0, "eventAt", "2026-12-23"), [])[0]).toMatchObject({ kind: "ready", selected: true });
    expect(resolveBatch(answer(list, 0, "eventAt", ""), [])[0]).toMatchObject({ canSave: false, reasons: ["Datum saknas"] });
  });
  it("speldagen duger när den stod där, med en anmärkning", () => {
    expect(one({ eventAt: null, placedAt: "2026-12-22T10:00:00" })).toMatchObject({ kind: "ready", notes: ["Matchdatum saknas"] });
    expect(one().notes).toEqual([]);
  });
  it("känner igen ett spel som loggades en annan dag", () => {
    expect(one({ eventAt: null }, [logged({ eventAt: "2026-12-10T19:45:00.000Z" })]).kind).toBe("dupe");
  });
  it("känner igen samma spel när bara den ena bilden visar datum", () => {
    expect(resolveBatch([...items(0, { eventAt: "2026-12-26T18:00:00" }), ...items(1, { eventAt: null })], []).map((r) => r.kind)).toEqual(["ready", "dupe"]);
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
    expect(one({}, open(3)).notes).toEqual(["3 andra på matchen"]);
  });
  it("räknar med de andra kvittona, men inte dubbletter", () => {
    const list = [...items(0, { selection: "A" }), ...items(1, { selection: "B" }), ...items(2, { selection: "C" }), ...items(3, { selection: "C" })];
    expect(resolveBatch(list, []).map((r) => r.notes[0])).toEqual(["2 andra på matchen", "2 andra på matchen", "2 andra på matchen", "3 andra på matchen"]);
  });
});

describe("det som sparas", () => {
  it("är samma sak som formuläret skickar, med klockslag och kvittonummer", () => {
    const [it] = items(0, { importRef: "R1" });
    const p = createPayload(it.prefill.form, it.prefill);
    expect(p).toMatchObject({ importRef: "R1", eventAt: "2026-12-22T20:45:00+01:00", bookmaker: "Betsson", odds: "1.95", stakeUnits: "1.5", line: null });
    expect(buildBetData(p as never, { partial: false })).toMatchObject({ outcome: "pending", profitUnits: null, stakeUnits: 1.5, market: "h2h", selectionSide: "home" });
  });
  it("en kombination får aldrig ett bens marknad, vad tolkningen än svarade", () => {
    const legs = [{ selection: "Spelare A 2+ skott", event: "Lag A vs Lag B", odds: 1.5 }, { selection: "Lag C", event: "Lag C vs Lag D", odds: 1.3 }];
    for (const tags of [{ marketCategory: "Skott", marketScope: "player" as const }, { marketCategory: null, marketScope: null }]) {
      const [it] = items(0, { betType: "accumulator", event: "Dubbel: Lag A / Lag C", selection: "Spelare A 2+ skott + Lag C", market: "other", legs, ...tags });
      expect(buildBetData(createPayload(it.prefill.form, it.prefill) as never, { partial: false })).toMatchObject({
        betType: "accumulator", marketCategory: "Kombination", marketScope: "match",
      });
    }
  });
  it("hittar inte på en sport", () => {
    // "A vs B" säger inte vilken sport det är, så raden måste besvaras.
    let list = items(0, { sport: null, league: null, event: "Kim vs Lee", homeTeam: null, awayTeam: null });
    expect(resolveBatch(list, [])[0]).toMatchObject({ canSave: false, reasons: ["Sport saknas"] });
    list = answer(list, list[0].id, "sport", "Tennis");
    const { form } = list[0].prefill;
    expect(resolveBatch(list, [])[0].kind).toBe("ready");
    expect(buildBetData(createPayload(form, list[0].prefill) as never, { partial: false }).sport).toBe("Tennis");
  });
});

describe("saveItems", () => {
  const run = async (list: BatchItem[], post: (it: BatchItem) => Promise<unknown>) => {
    let state = list;
    const saved = await saveItems(list, post, (fn) => (state = fn(state)));
    return { saved, state };
  };
  it("det som inte sparas ligger kvar med orsak, resten går vidare", async () => {
    const list = items(0, { selection: "A" }, { selection: "B" }, { selection: "C" });
    const { saved, state } = await run(list, async (it) => {
      if (it.prefill.form.selection === "B") throw new Error("för många");
    });
    expect(saved).toBe(2);
    expect(state.map((it) => [it.prefill.form.selection, it.error])).toEqual([["B", "Inte sparad: för många"]]);
  });
  it("säger att svaret uteblev när nätet bröts", async () => {
    const { state } = await run(items(0, {}), async () => { throw new TypeError("Failed to fetch"); });
    expect(state[0].error).toBe("Inget svar, försök igen");
  });
  it("skickar samma spar-id vid varje försök, och olika för olika spel", async () => {
    const list = items(0, { selection: "A" }, { selection: "B" });
    const sent: unknown[] = [];
    const post = async (it: BatchItem) => {
      sent.push(createPayload(it.prefill.form, it.prefill).saveId);
      throw new Error("tappat svar");
    };
    const { state } = await run(list, post);
    await run(state, post);
    expect(sent.slice(0, 2)).toEqual(sent.slice(2));
    expect(new Set(sent).size).toBe(2);
  });
  it("en egen bock mot en varning gäller inte efter ett misslyckat försök", () => {
    const list = items(0, {}).map((it) => ({ ...it, override: true }));
    const failed = markFailed(list, 0, "tappat svar");
    expect(resolveBatch(failed, [logged()])[0]).toMatchObject({ kind: "dupe", selected: false });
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
