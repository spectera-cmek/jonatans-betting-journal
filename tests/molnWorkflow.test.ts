import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8").replace(/\r\n/g, "\n");
const yml = read(".github/workflows/moln-jobb.yml");

const [head, stepsText] = yml.split("\n    steps:\n");
const steps = stepsText.split(/\n(?=      (?:- |#))/).filter((s) => s.trimStart().startsWith("- "));
const step = (name: string) => steps.find((s) => s.includes(`- name: ${name}\n`))!;

const schemaVars = [
  ...new Set(
    readdirSync(new URL("prisma/", root))
      .filter((f) => f.endsWith(".prisma"))
      .flatMap((f) => [...read(`prisma/${f}`).matchAll(/env\("([A-Z0-9_]+)"\)/g)].map((m) => m[1]))
  ),
];

describe("moln-jobb.yml", () => {
  it("lägger inga nycklar på jobbnivå", () => {
    expect(head).not.toMatch(/secrets\.|github\.token|\n    env:/);
  });

  it("ger bara steget som kör jobben nycklarna", () => {
    for (const s of steps) {
      if (s !== step("Kör")) expect(s).not.toMatch(/secrets\.|github\.token/);
    }
  });

  it("steget Kör har alla nycklar, även för SyncLog och ntfy", () => {
    const run = step("Kör");
    for (const v of [...schemaVars, "NTFY_TOPIC", "ODDSPAPI_KEY", "ODDSPAPI_BOOKMAKER"]) {
      expect(run).toContain(`${v}: \${{ secrets.${v} }}`);
    }
    expect(run).toContain("GITHUB_TOKEN: ${{ github.token }}");
    expect(run).toContain("scripts/runJob.ts");
  });

  it("npm ci får platshållare för alla variabler schemana läser, som i ci.yml", () => {
    const install = step("Installera");
    expect(install).toContain("npm ci");
    for (const v of schemaVars) expect(install).toContain(`${v}: "postgresql://ci:ci@localhost:5432/ci"`);
  });
});
