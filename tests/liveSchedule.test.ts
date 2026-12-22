import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { inWindow, stopReason } from "../lib/live/schedule";

const natt = { fromHour: 12, untilHour: 6, stopAfterMin: 340 };

describe("NBA-bevakningens tider", () => {
  it("fönstret 12–06 går över midnatt", () => {
    for (const h of [12, 18, 23, 0, 5]) expect(inWindow(h, 12, 6)).toBe(true);
    for (const h of [6, 9, 11]) expect(inWindow(h, 12, 6)).toBe(false);
    expect(inWindow(13, 12, 18)).toBe(true);
    expect(inWindow(18, 12, 18)).toBe(false);
  });

  it("ett pass som startar för sent, kl. 09, bevakar inte till nästa morgon", () => {
    expect(stopReason(natt, 9, 9, 0)).toBe("tid");
  });

  it("ett sent pass inom fönstret går till 06 eller tills passet är slut", () => {
    expect(stopReason(natt, 4, 5, 90)).toBeNull();
    expect(stopReason(natt, 4, 6, 120)).toBe("tid");
    expect(stopReason(natt, 13, 18, 339)).toBeNull();
    expect(stopReason(natt, 13, 18, 340)).toBe("pass");
  });

  it("utan --from och --stop-after som förut", () => {
    const gammal = { fromHour: null, untilHour: 6, stopAfterMin: null };
    expect(stopReason(gammal, 23, 23, 0)).toBeNull();
    expect(stopReason(gammal, 23, 5, 400)).toBeNull();
    expect(stopReason(gammal, 23, 6, 420)).toBe("tid");
    expect(stopReason(gammal, 9, 9, 0)).toBeNull();
  });
});

describe("moln-nba-live.yml", () => {
  const yml = readFileSync(new URL("../.github/workflows/moln-nba-live.yml", import.meta.url), "utf8");

  it("passet slutar självt innan runJob och GitHub stoppar det", () => {
    const n = (re: RegExp) => Number(yml.match(re)![1]);
    const eget = n(/--stop-after (\d+)/);
    const runJob = n(/max-minutes: (\d+)/);
    const github = n(/timeout-minutes: (\d{3})/);
    expect(eget + 10).toBeLessThanOrEqual(runJob);
    expect(runJob).toBeLessThan(github);
    expect(github).toBeLessThanOrEqual(360);
  });

  it("startar nästa pass i sitt eget workflow", () => {
    expect(yml).toContain("gh workflow run moln-nba-live.yml");
    expect(yml).not.toContain("moln-cs2.yml/runs");
  });
});
