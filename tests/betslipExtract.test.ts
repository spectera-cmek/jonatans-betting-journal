import { describe, it, expect } from "vitest";
import { EXTRACTION_PROMPT, extractionRequest, ParsedBetSchema } from "../lib/betslipExtract";

describe("kvittotolkningen", () => {
  it("kräver ett uttalat ja eller nej för oddsboost", () => {
    expect(ParsedBetSchema.shape.boosted.safeParse(true).success).toBe(true);
    expect(ParsedBetSchema.shape.boosted.safeParse(null).success).toBe(false);
    expect(EXTRACTION_PROMPT).toMatch(/"boosted": true ENDAST/);
  });

  it.each(["betbuilder", "accumulator"])("skriver ut marknad och omfattning för %s", (betType) => {
    const rule = EXTRACTION_PROMPT.split("\n").find((line) => line.includes(`betType: "${betType}"`));
    expect(rule).toContain('marketCategory = "Kombination"');
    expect(rule).toContain('marketScope = "match"');
  });

  it("får dagens svenska datum så att årtalet inte gissas", () => {
    // 23:30 UTC på nyårsafton är redan 2027 i Sverige.
    expect(extractionRequest(new Date("2026-12-31T23:30:00Z"))).toContain("2027-01-01");
  });
});
