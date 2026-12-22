import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { safeNext } from "../lib/safeNext";

describe("safeNext", () => {
  it("behåller sökvägar inom appen", () => {
    expect(safeNext("/bets")).toBe("/bets");
    expect(safeNext("/bets?sport=Tennis&q=a%20b#topp")).toBe("/bets?sport=Tennis&q=a%20b#topp");
    expect(safeNext("/")).toBe("/");
  });

  it.each([
    null,
    "",
    "bets",
    "//ond.se",
    "///ond.se",
    "/\\ond.se",
    "\\\\ond.se",
    "https://ond.se",
    "javascript:alert(1)",
    "/\t/ond.se",
    "/\n//ond.se",
    "/.//ond.se",
    "/..//ond.se",
    "/%2e%2e//ond.se",
  ])("skickar %j till startsidan", (next) => {
    expect(safeNext(next)).toBe("/");
  });

  it("används av inloggningssidan", () => {
    const src = readFileSync(new URL("../app/login/page.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/window\.location\.href = safeNext\(/);
  });
});
