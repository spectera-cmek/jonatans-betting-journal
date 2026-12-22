import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { importSlips, type Slip } from "../lib/bet365";

const slip: Slip = {
  date: "01/12/2026 20:00:00",
  ref: "AB123",
  type: "Singlar",
  stakeKr: 100,
  payoutKr: 190,
  legs: [{ selection: "Arsenal - 1.90", event: "Arsenal v Chelsea (Fulltid)", market: "Fulltid", odds: 1.9, outcome: "Vinnande" }],
};

function fakePrisma(opts: { failInsert?: boolean } = {}) {
  const log: string[] = [];
  const client = (where: string) => ({
    bet: {
      deleteMany: vi.fn(async () => void log.push(`${where}:delete`)),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => {
        if (opts.failInsert) throw new Error("insert misslyckades");
        log.push(`${where}:insert`);
        return { count: data.length };
      }),
    },
    setting: { upsert: vi.fn(async () => void log.push(`${where}:setting`)) },
  });
  const tx = client("tx");
  const root = {
    ...client("root"),
    $transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => {
      log.push("begin");
      const res = await fn(tx);
      log.push("commit");
      return res;
    }),
  };
  return { log, prisma: root as never };
}

describe("importSlips med wipe", () => {
  it("vägrar vid 0 tolkade spel utan att röra databasen", async () => {
    const { prisma, log } = fakePrisma();
    await expect(importSlips(prisma, [], { userId: "u1", wipe: true })).rejects.toThrow(/0 spel/);
    expect(log).toEqual([]);
  });

  it("raderar och lägger in i samma transaktion", async () => {
    const { prisma, log } = fakePrisma();
    const res = await importSlips(prisma, [slip], { userId: "u1", wipe: true });
    expect(res.added).toBe(1);
    expect(log).toEqual(["begin", "tx:delete", "tx:setting", "tx:insert", "commit"]);
  });

  it("committar inte när insättningen faller", async () => {
    const { prisma, log } = fakePrisma({ failInsert: true });
    await expect(importSlips(prisma, [slip], { userId: "u1", wipe: true })).rejects.toThrow("insert misslyckades");
    expect(log).not.toContain("commit");
    expect(log.filter((l) => l.startsWith("root:"))).toEqual([]);
  });
});

describe("full återställning finns bara i skriptet", () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

  it("panelen har ingen knapp för det", () => {
    const src = read("components/ImportPanel.tsx");
    expect(src).not.toMatch(/Full återställning|wipe=1/);
  });

  it("skriptet vägrar --wipe utan --confirm", () => {
    expect(read("scripts/importBet365.ts")).toMatch(/wipe && !confirm/);
  });
});
