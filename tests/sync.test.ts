import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({
  findMany: vi.fn(),
  syncLog: vi.fn(),
  settle: vi.fn(),
}));
vi.mock("../lib/db", () => ({
  prisma: { bet: { findMany: db.findMany }, syncLog: { create: db.syncLog } },
}));
vi.mock("../lib/settlement", () => ({ settleBet: db.settle }));
vi.mock("../lib/clvOddsPortalBatch", () => ({ captureClosingFromOddsPortal: vi.fn() }));

import { runGradeByScores } from "../lib/sync";

const bet = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  userId: "me",
  event: `${id}: Arsenal vs Chelsea`,
  eventAt: new Date("2026-03-14T19:00:00Z"),
  sport: "Football",
  league: "Premier League",
  homeTeam: "Arsenal",
  awayTeam: "Chelsea",
  market: "h2h",
  marketCategory: "Matchvinnare",
  marketScope: "match",
  selection: "Arsenal",
  selectionSide: "home",
  line: null,
  betType: "single",
  eventKind: "match",
  legs: null,
  resultProvider: null,
  resultEventRef: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.settle.mockResolvedValue({ changed: true });
  vi.stubGlobal("fetch", async () => ({
    ok: true,
    json: async () => ({
      events: [
        {
          id: "401",
          date: "2026-03-14T19:00Z",
          status: { type: { completed: true } },
          competitions: [
            {
              competitors: [
                { homeAway: "home", score: "2", team: { displayName: "Arsenal" } },
                { homeAway: "away", score: "1", team: { displayName: "Chelsea" } },
              ],
            },
          ],
        },
      ],
    }),
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("runGradeByScores", () => {
  it("filtrerar i SQL och bara spelade matcher", async () => {
    db.findMany.mockResolvedValue([]);
    await runGradeByScores();
    const args = db.findMany.mock.calls[0][0];
    expect(args.where.eventAt.lte).toBeInstanceOf(Date);
    expect(args.where.homeTeam).toEqual({ not: null });
    expect(args.where.selectionSide).toEqual({ not: null });
    expect(args.take).toBeUndefined();
  });

  it("låter olösliga spel inte blockera nyare", async () => {
    db.findMany.mockResolvedValue([
      bet("horn", { marketCategory: "Hörnor" }),
      bet("okand", { league: "Okänd liga" }),
      bet("saknas", { homeTeam: "Leeds", awayTeam: "Fulham", selection: "Leeds" }),
      bet("bra"),
    ]);
    const res = await runGradeByScores({ limit: 1 });
    expect(res.graded).toBe(1);
    expect(db.settle).toHaveBeenCalledTimes(1);
    expect(db.settle.mock.calls[0][1]).toMatchObject({ betId: "bra", outcome: "win" });
  });

  it("Mr Greens hela handikapp är trevägs: exakt på linjen är förlust", async () => {
    const minusOne = { market: "spreads", marketCategory: "Handikapp", selection: "Arsenal (-1.0)", line: -1 };
    db.findMany.mockResolvedValue([bet("green", { ...minusOne, bookmaker: "Mr Green" }), bet("annat", { ...minusOne, bookmaker: "Bet365" })]);
    await runGradeByScores({});
    expect(db.settle.mock.calls.map((c) => [c[1].betId, c[1].outcome])).toEqual([["green", "loss"], ["annat", "push"]]);
  });

  it("stannar vid gränsen för rättade spel", async () => {
    db.findMany.mockResolvedValue([bet("a"), bet("b"), bet("c")]);
    expect((await runGradeByScores({ limit: 2 })).graded).toBe(2);
  });

  it("visar bara den inloggades spel i details men rättar allas", async () => {
    db.findMany.mockResolvedValue([bet("mitt"), bet("andras", { userId: "other" })]);
    const res = await runGradeByScores({ userId: "me" });
    expect(res.graded).toBe(2);
    expect(res.details.join("\n")).toContain("mitt");
    expect(res.details.join("\n")).not.toContain("andras");
  });

  it("visar allt för nattjobbet", async () => {
    db.findMany.mockResolvedValue([bet("mitt"), bet("andras", { userId: "other" })]);
    const res = await runGradeByScores({ source: "cron" });
    expect(res.details).toHaveLength(2);
  });
});
