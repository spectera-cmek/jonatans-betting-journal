import { describe, expect, it } from "vitest";
import { cashView, parseCashInput, type CashBet, type CashRow } from "../lib/cash";

const NOW = new Date("2026-12-30T12:00:00Z");
const t = (s: string) => new Date(`2026-12-${s}:00Z`);

let n = 0;
const row = (kind: CashRow["kind"], amountKr: number, at: string, bookmaker = "Coolbet"): CashRow => ({
  id: `e${++n}`, bookmaker, kind, amountKr, at: t(at), createdAt: new Date(t(at).getTime() + n),
});
const bet = (over: Partial<CashBet>): CashBet => ({
  bookmaker: "Coolbet", sport: "Football", betType: "single", eventKind: "match", stakeUnits: 1, odds: 2,
  outcome: "pending", profitUnits: null, placedAt: t("24T10:00"), eventAt: t("24T18:00"), gradedAt: null,
  createdAt: t("24T10:00"), ...over,
});
const won = (over: Partial<CashBet> = {}) => bet({ outcome: "win", profitUnits: 1, gradedAt: t("25T04:00"), ...over });
const view = (rows: CashRow[], bets: CashBet[] = [], now = NOW) => cashView(rows, bets, 100, now);
const only = (rows: CashRow[], bets: CashBet[] = [], now = NOW) => view(rows, bets, now).books[0];

describe("borde finnas", () => {
  it("startsaldo, insättning och uttag", () => {
    const b = only([row("balance", 1000, "23T12:00"), row("deposit", 500, "24T12:00"), row("withdrawal", 200, "25T12:00")]);
    expect(b).toMatchObject({ depositedKr: 500, withdrawnKr: 200, resultKr: 0, expectedKr: 1300 });
  });

  it("ett öppet spel lagt efter starten är draget, ett äldre var redan draget", () => {
    const start = row("balance", 1000, "23T12:00");
    expect(only([start], [bet({})])).toMatchObject({ expectedKr: 900, openKr: 100 });
    expect(only([start], [bet({ placedAt: t("22T10:00") })])).toMatchObject({ expectedKr: 1000, openKr: 100 });
  });

  it("vinst, förlust och void efter starten", () => {
    const start = row("balance", 1000, "23T12:00");
    expect(only([start], [won()])).toMatchObject({ expectedKr: 1100, resultKr: 100, openKr: 0 });
    expect(only([start], [won({ outcome: "loss", profitUnits: -1 })])).toMatchObject({ expectedKr: 900, resultKr: -100 });
    expect(only([start], [won({ outcome: "void", profitUnits: 0 })])).toMatchObject({ expectedKr: 1000, resultKr: 0 });
  });

  it("lagt före starten men avgjort efter: hela utbetalningen kommer in", () => {
    expect(only([row("balance", 1000, "24T12:00")], [won()])).toMatchObject({ expectedKr: 1200, resultKr: 100 });
  });

  it("avgjort hos bolaget före starten räknas inte igen när appen rättar i efterhand", () => {
    // Matchen slutade ~21, saldot lästes 23, appen rättade 04 nästa dag.
    expect(only([row("balance", 1000, "24T23:00")], [won()])).toMatchObject({ expectedKr: 1000, resultKr: 0 });
  });

  it("en Bet Builder är en match och räknas inte igen", () => {
    expect(only([row("balance", 1000, "24T23:00")], [won({ betType: "betbuilder" })]).expectedKr).toBe(1000);
  });

  it("en kombi betalas ut efter sista benet, annars när den rättas", () => {
    const start = row("balance", 1000, "24T23:00");
    const kombi = (...at: (string | undefined)[]) =>
      only([start], [won({ betType: "accumulator", legs: JSON.stringify(at.map((eventAt) => ({ selection: "x", eventAt }))) })]).expectedKr;
    expect(kombi("2026-12-24T17:00:00Z", "2026-12-24 21:00")).toBe(1000); // slut 22 UTC
    expect(kombi("2026-12-24T17:00:00Z", "2026-12-24T22:00:00Z")).toBe(1200);
    expect(kombi("2026-12-24T17:00:00Z", undefined)).toBe(1200);
    expect(kombi("2026-12-24T17:00:00Z", "2026-12-24")).toBe(1200);
    expect(only([start], [won({ betType: "accumulator", legs: "{trasig" })]).expectedKr).toBe(1200);
  });

  it("fotboll är utbetald två timmar efter avspark, annat tre", () => {
    const start = row("balance", 1000, "24T20:30");
    expect(only([start], [won()]).expectedKr).toBe(1000);
    expect(only([start], [won({ sport: "Fotboll" })]).expectedKr).toBe(1000); // äldre rader
    expect(only([start], [won({ sport: "Ice Hockey" })]).expectedKr).toBe(1200);
  });

  it("en korrigerad rättning flyttar inte utbetalningen förbi en avstämning", () => {
    const rows = [row("balance", 1000, "23T12:00"), row("balance", 1050, "25T12:00")];
    const b = only(rows, [won({
      betType: "accumulator", outcome: "half_win", profitUnits: 0.5, gradedAt: t("26T12:00"),
      settlements: [{ toGradedAt: t("25T04:00") }],
    })]);
    expect(b).toMatchObject({ expectedKr: 1050, lastBalance: { diffKr: 0 } });
  });

  it("importerade spel har ingen egen rättningstid", () => {
    const start = row("balance", 900, "24T18:30");
    expect(only([start], [won({ gradedAt: t("24T18:00") })]).expectedKr).toBe(1100);
    expect(only([start], [won({ gradedAt: t("24T10:00") })]).expectedKr).toBe(1100);
  });

  it("nytt konto: första raden är en insättning och räknas från noll", () => {
    expect(only([row("deposit", 500, "23T12:00")], [won()])).toMatchObject({ expectedKr: 600, lastBalance: null });
  });

  it("speldatum utan klockslag: tiden då spelet skrevs in gäller", () => {
    const b = bet({ placedAt: t("24T00:00"), createdAt: t("24T15:00") });
    expect(only([row("balance", 1000, "24T12:00")], [b]).expectedKr).toBe(900);
  });
});

describe("avstämning", () => {
  it("första saldot har ingen skillnad, nästa jämförs och blir ny utgångspunkt", () => {
    const start = row("balance", 1000, "23T12:00");
    expect(only([start]).lastBalance).toMatchObject({ amountKr: 1000, diffKr: null });
    const b = only([start, row("balance", 1250, "26T12:00"), row("deposit", 100, "27T12:00")], [won()]);
    expect(b.lastBalance).toMatchObject({ amountKr: 1250, diffKr: 150 });
    expect(b.expectedKr).toBe(1350);
    expect(b).toMatchObject({ depositedKr: 100, resultKr: 100 });
  });

  it("ordningen i listan spelar ingen roll", () => {
    const rows = [row("balance", 1000, "23T12:00"), row("deposit", 500, "24T12:00"), row("balance", 1500, "26T12:00")];
    expect(only([...rows].reverse())).toEqual(only(rows));
  });

  it("öresrester blir inte en skillnad", () => {
    const b = only([row("balance", 0.1, "23T12:00"), row("deposit", 0.2, "24T12:00"), row("balance", 0.3, "26T12:00")]);
    expect(b.lastBalance?.diffKr).toBe(0);
  });
});

describe("översikten", () => {
  it("summerar bolagen och listar dem med mest pengar först", () => {
    const v = view([row("balance", 100, "23T12:00", "ATG"), row("balance", 900, "23T12:00"), row("deposit", 50, "24T12:00", "ATG")]);
    expect(v.books.map((b) => b.bookmaker)).toEqual(["Coolbet", "ATG"]);
    expect(v.totals).toEqual({ expectedKr: 1050, depositedKr: 50, withdrawnKr: 0, resultKr: 0, openKr: 0 });
  });

  it("stavningsvarianter är samma bolag", () => {
    expect(only([row("balance", 1000, "23T12:00")], [won({ bookmaker: "coolbet.se" })]).expectedKr).toBe(1100);
  });

  it("föreslår bolag med spel nyligen eller öppna spel, men inte okända", () => {
    const old = { placedAt: new Date("2026-08-01T10:00:00Z"), createdAt: new Date("2026-08-01T10:00:00Z") };
    const v = view([row("balance", 1000, "23T12:00")], [
      won(), won({ bookmaker: "Smarkets" }), won({ bookmaker: "Smarkets" }), won({ bookmaker: "ATG" }),
      won({ bookmaker: "Flax", ...old }), bet({ bookmaker: "DBET", ...old }),
      won({ bookmaker: "Other" }), won({ bookmaker: "Okänd" }), won({ bookmaker: null }),
    ]);
    expect(v.withoutStart).toEqual([
      { bookmaker: "Smarkets", bets: 2 }, { bookmaker: "ATG", bets: 1 }, { bookmaker: "DBET", bets: 1 },
    ]);
  });

  it("raderna kommer nyast först, med skillnaden på varje avstämning", () => {
    const v = view([row("balance", 1000, "23T12:00"), row("deposit", 500, "24T12:00"), row("balance", 1400, "26T12:00")]);
    expect(v.entries.map((e) => [e.kind, e.diffKr])).toEqual([["balance", -100], ["deposit", null], ["balance", null]]);
  });
});

describe("inmatningen", () => {
  const ok = { kind: "deposit", bookmaker: "coolbet", amountKr: "1 250,50" };
  it("läser svenska belopp och normaliserar bolaget", () => {
    expect(parseCashInput(ok, NOW, null)).toEqual({ kind: "deposit", bookmaker: "Coolbet", amountKr: 1250.5, at: NOW });
    expect(parseCashInput({ ...ok, amountKr: "1\u00a0250" }, NOW, null).amountKr).toBe(1250);
    expect(parseCashInput({ ...ok, amountKr: 300 }, NOW, null).amountKr).toBe(300);
  });

  it("tid utan zon är svensk tid", () => {
    expect(parseCashInput({ ...ok, at: "2026-12-24T18:30" }, NOW, null).at.toISOString()).toBe("2026-12-24T17:30:59.999Z");
    expect(parseCashInput({ ...ok, at: "2026-12-30T13:00" }, NOW, null).at).toEqual(NOW);
    expect(parseCashInput({ ...ok, at: "2026-12-24T17:30:05Z" }, NOW, null).at.toISOString()).toBe("2026-12-24T17:30:05.000Z");
  });

  it.each([
    [{ kind: "bonus" }, /Välj/], [{ bookmaker: " " }, /bolag/], [{ bookmaker: "okänd" }, /bolag/],
    [{ amountKr: "" }, /Belopp/], [{ amountKr: "abc" }, /Belopp/], [{ amountKr: "-5" }, /Belopp/],
    [{ amountKr: 0 }, /större än 0/], [{ amountKr: "1.250" }, /Belopp/], [{ amountKr: null }, /Belopp/],
    [{ amountKr: 1e9 }, /Belopp/], [{ at: "igår" }, /tid/], [{ at: "2027-01-02T10:00" }, /framtiden/],
  ])("avvisar %j", (over, message) => {
    expect(() => parseCashInput({ ...ok, ...over }, NOW, null)).toThrow(message);
  });

  it("ett saldo får vara noll", () => {
    expect(parseCashInput({ ...ok, kind: "balance", amountKr: "0" }, NOW, null).amountKr).toBe(0);
  });

  it("släpper inte in pengar före starten, men samma minut går bra", () => {
    const start = new Date("2026-12-24T17:30:40Z");
    expect(() => parseCashInput({ ...ok, at: "2026-12-24T18:29" }, NOW, start)).toThrow(/börjar/);
    // Ett tidigare saldo blir den nya starten: så rättas en felskriven startrad.
    expect(parseCashInput({ ...ok, kind: "balance", at: "2026-12-23T10:00" }, NOW, start).kind).toBe("balance");
    expect(parseCashInput({ ...ok, at: "2026-12-24T18:30" }, NOW, start).at > start).toBe(true);
  });
});
