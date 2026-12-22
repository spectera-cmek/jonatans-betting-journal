import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  scripts: Record<string, string>;
};

describe("package.json", () => {
  it("dev lyssnar bara på den egna datorn", () => {
    expect(pkg.scripts.dev).toBe("next dev -H 127.0.0.1");
  });

  it("har backupskripten och bara en väg att läsa in data", () => {
    expect(pkg.scripts.backup).toBe("tsx scripts/backup.ts");
    expect(pkg.scripts["backup:verify"]).toBe("tsx scripts/backupVerify.ts");
    expect(pkg.scripts["backup:restore"]).toBe("tsx scripts/backupRestore.ts");
    expect(pkg.scripts["db:import"]).toBeUndefined();
    expect(existsSync(new URL("../scripts/importData.ts", import.meta.url))).toBe(false);
  });
});

// Seed körs här mot en attrapp. Den riktiga klienten får aldrig laddas i ett test.
const writes: string[] = [];
const constructed = vi.fn();
let existing: { id: string } | null = null;
vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    constructor() {
      constructed();
    }
    user = { findUnique: async () => existing, upsert: async () => (writes.push("user"), { id: "u1" }) };
    setting = { upsert: async () => void writes.push("setting") };
    bet = { count: async () => 1, create: async () => void writes.push("bet") };
    $disconnect = async () => {};
  },
}));

describe("seed", () => {
  const argv = process.argv;
  const env = { ...process.env };
  afterEach(() => {
    process.argv = argv;
    process.env = { ...env };
    process.exitCode = 0;
    vi.restoreAllMocks();
  });

  async function seed(args: string[], password: string | undefined) {
    writes.length = 0;
    constructed.mockClear();
    vi.resetModules();
    process.argv = ["node", "prisma/seed.ts", ...args];
    process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/test";
    if (password === undefined) delete process.env.SEED_PASSWORD;
    else process.env.SEED_PASSWORD = password;
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((m) => void errors.push(String(m)));
    vi.spyOn(console, "log").mockImplementation(() => {});
    await import("../prisma/seed");
    await new Promise((r) => setTimeout(r, 400));
    return errors.join("\n");
  }

  it("vägrar utan --confirm", async () => {
    expect(await seed([], "ett-langt-losenord")).toMatch(/--confirm/);
    expect(writes).toEqual([]);
    expect(constructed).not.toHaveBeenCalled();
  });

  it("vägrar utan SEED_PASSWORD, det finns inget standardlösenord", async () => {
    expect(await seed(["--confirm"], undefined)).toMatch(/SEED_PASSWORD/);
    expect(await seed(["--confirm"], "kort")).toMatch(/minst 8/);
    expect(writes).toEqual([]);
  });

  it("rör inte ett demokonto som redan finns — det kan ha det gamla lösenordet", async () => {
    existing = { id: "gammalt" };
    expect(await seed(["--confirm"], "ett-langt-losenord")).toMatch(/finns redan/);
    expect(writes).toEqual([]);
    existing = null;
  });

  it("kör med båda", async () => {
    expect(await seed(["--confirm"], "ett-langt-losenord")).toBe("");
    expect(writes).toEqual(["user", "setting"]);
  });
});
