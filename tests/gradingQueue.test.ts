import { describe, it, expect, vi, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { buildGradingQueue } from "../lib/gradingQueue";

const bet = (over: Record<string, unknown>) => ({
  id: "1",
  userId: "me",
  event: "Arsenal vs Chelsea",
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
  odds: 2,
  stakeUnits: 1,
  resultProvider: null,
  resultEventRef: null,
  ...over,
});

async function queue(over: Record<string, unknown>) {
  const prisma = { bet: { findMany: async () => [bet(over)] } } as unknown as PrismaClient;
  return (await buildGradingQueue(prisma, "me"))[0];
}

afterEach(() => vi.unstubAllGlobals());

describe("buildGradingQueue", () => {
  it("visar spel utan ligakoppling som manuella", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const item = await queue({ league: "Okänd liga" });
    expect(item.readiness).toBe("manual");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gör hörnspel manuella utan att hämta resultat", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const item = await queue({ market: "totals", selection: "Över 9.5 hörnor", selectionSide: "over", line: 9.5, marketCategory: "Hörnor" });
    expect(item.readiness).toBe("manual");
    expect(item.suggestedOutcome).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("föreslår förlust för Mr Greens hela handikapp exakt på linjen", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      json: async () => ({
        events: [{
          id: "401", date: "2026-03-14T19:00Z", status: { type: { completed: true } },
          competitions: [{ competitors: [
            { homeAway: "home", score: "2", team: { displayName: "Arsenal" } },
            { homeAway: "away", score: "1", team: { displayName: "Chelsea" } },
          ] }],
        }],
      }),
    }));
    const item = await queue({ market: "spreads", marketCategory: "Handikapp", selection: "Arsenal (-1.0)", line: -1, bookmaker: "Mr Green" });
    expect(item).toMatchObject({ readiness: "ready", suggestedOutcome: "loss" });
  });

  it("väntar på framtida match utan att hämta", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const item = await queue({ eventAt: new Date(Date.now() + 48 * 3600 * 1000) });
    expect(item.readiness).toBe("waiting");
    expect(fetch).not.toHaveBeenCalled();
  });
});
