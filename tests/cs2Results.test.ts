import { describe, expect, it } from "vitest";
import { isSyntheticId, syntheticId } from "../lib/cs2/results/ids";

describe("syntetiska id", () => {
  it("lägger bo3.gg-id ovanpå 1 000 000 000", () => {
    expect(syntheticId(194128)).toBe(1_000_194_128);
  });

  it("skiljer HLTV-id från syntetiska", () => {
    expect(isSyntheticId(245394)).toBe(false);
    expect(isSyntheticId(2400757)).toBe(false);
    expect(isSyntheticId(syntheticId(1))).toBe(true);
  });
});
