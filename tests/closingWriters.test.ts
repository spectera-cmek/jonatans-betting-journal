// Alla som skriver closingOdds skriver källan, och rör aldrig ett rättvist pris.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@prisma/client";

const scrape = vi.hoisted(() => ({ one: vi.fn(), batch: vi.fn() }));
vi.mock("../lib/db", () => ({ prisma: {} }));
vi.mock("../lib/oddsPortal", () => ({ scrapeClosingForBet: scrape.one }));
vi.mock("../lib/oddsPortal/scrape", () => ({ scrapeClosingBatch: scrape.batch }));

import { fetchClvForBet } from "../lib/clvScrape";
import { captureClosingFromOddsPortal } from "../lib/clvOddsPortalBatch";

const found = { ok: true, closingOdds: 1.9, bookmakerUsed: "x", matchUrl: null, provisional: false, detail: "ok" };
const bet = {
  id: "b1",
  event: "Arsenal - Chelsea",
  homeTeam: "Arsenal",
  awayTeam: "Chelsea",
  odds: 2,
  boosted: false,
  closingSource: null as string | null,
  eventAt: new Date("2026-12-01T18:00:00Z"),
  placedAt: new Date("2026-12-01T10:00:00Z"),
};

const db = (row: object, count = 1) => {
  const updateMany = vi.fn(async () => ({ count }));
  const prisma = { bet: { findFirst: async () => row, findMany: async () => [row], updateMany } };
  return { prisma: prisma as unknown as PrismaClient, updateMany };
};

beforeEach(() => {
  vi.clearAllMocks();
  scrape.one.mockResolvedValue(found);
  scrape.batch.mockImplementation(async (items: { id: string }[], opts: { onResult: (r: unknown, i: number, n: number) => Promise<void> }) => {
    for (const [i, x] of items.entries()) await opts.onResult({ id: x.id, result: found }, i, items.length);
  });
});

describe("fetchClvForBet", () => {
  it("vägrar skriva över rättvisa och uppskattade priser", async () => {
    for (const closingSource of ["fair:coolbet", "est:svenskaspel", "bethero_fair"]) {
      const { prisma, updateMany } = db({ ...bet, closingSource });
      const r = await fetchClvForBet("b1", { prisma });
      expect(r).toMatchObject({ ok: false, code: "has_fair", closingOdds: null });
      expect(r.detail).toContain("inte skrivs över");
      expect(updateMany).not.toHaveBeenCalled();
    }
    expect(scrape.one).not.toHaveBeenCalled();
  });

  it("sparar källan oddsportal, bara om källan inte ändrats under hämtningen", async () => {
    for (const closingSource of [null, "legacy", "manual", "oddsportal"]) {
      const { prisma, updateMany } = db({ ...bet, closingSource });
      expect((await fetchClvForBet("b1", { prisma })).ok).toBe(true);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: "b1", closingSource },
        data: { closingOdds: 1.9, closingSource: "oddsportal" },
      });
    }
  });

  it("säger has_fair om ett rättvist pris hann skrivas", async () => {
    const { prisma } = db(bet, 0);
    expect(await fetchClvForBet("b1", { prisma })).toMatchObject({ ok: false, code: "has_fair" });
  });
});

describe("captureClosingFromOddsPortal", () => {
  it("sparar källan och bara på spel som fortfarande saknar pris", async () => {
    const { prisma, updateMany } = db(bet);
    const r = await captureClosingFromOddsPortal({ prisma });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "b1", closingOdds: null },
      data: { closingOdds: 1.9, closingSource: "oddsportal" },
    });
    expect(r.updated).toBe(1);
  });

  it("räknar inte ett spel som hann få ett pris", async () => {
    const { prisma } = db(bet, 0);
    expect(await captureClosingFromOddsPortal({ prisma })).toMatchObject({ updated: 0 });
  });
});
