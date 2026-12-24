import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireLock,
  archiveRoot,
  hasRaw,
  mergeFixtures,
  rawFile,
  readJson,
  trimToStart,
  writeJson,
  type FixtureRow,
} from "../lib/dataset/archive";
import { BOOK_GROUPS, COMPETITIONS } from "../lib/dataset/config";

// renameSync går att få att fallera: så ser ett avbrott eller ett Windows-lås ut.
const rename = vi.hoisted(() => ({ failures: 0, code: "EPERM" }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const renameSync = (from: string, to: string) => {
    if (rename.failures > 0) {
      rename.failures--;
      throw Object.assign(new Error("rename"), { code: rename.code });
    }
    fs.renameSync(from, to);
  };
  return { ...fs, default: { ...fs, renameSync }, renameSync };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "odds-arkiv-"));
  rename.failures = 0;
  rename.code = "EPERM";
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

describe("filer", () => {
  it("en halv fil räknas inte som hämtad", () => {
    const f = rawFile(root, "football", "id1", 0);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, gzipSync("{}").subarray(0, 8));
    expect(readJson(f)).toBeNull();
    expect(hasRaw(root, "football", "id1", 0)).toBe(false);
  });

  it("skriver, komprimerar .gz och skapar mappar", () => {
    const f = rawFile(root, "nba", "id1", -1);
    expect(f).toBe(path.join(root, "ra", "nba", "id1.-1.json.gz"));
    writeJson(f, { a: 1 });
    expect(readFileSync(f).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
    expect(readJson(f)).toEqual({ a: 1 });
    expect(hasRaw(root, "nba", "id1", -1)).toBe(true);
    expect(hasRaw(root, "nba", "id1", 0)).toBe(false);

    const plain = path.join(root, "matcher", "a.json");
    writeJson(plain, [1]);
    expect(readFileSync(plain, "utf8")).toBe("[1]");
    expect(readJson(path.join(root, "saknas.json"))).toBeNull();
  });

  it("ett kort fillås vid rename ger nytt försök", () => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: "gammal" });
    rename.failures = 2;
    writeJson(f, { v: "ny" });
    expect(readJson(f)).toEqual({ v: "ny" });
    expect(readdirSync(root)).toEqual(["a.json"]);
  });

  it("en misslyckad skrivning lämnar den gamla filen orörd", () => {
    const f = path.join(root, "a.json");
    writeJson(f, { v: "gammal" });
    rename.failures = 1;
    rename.code = "ENOSPC";
    expect(() => writeJson(f, { v: "ny" })).toThrow("rename");
    expect(readJson(f)).toEqual({ v: "gammal" });
    expect(readdirSync(root)).toEqual(["a.json"]);
  });

  it("ODDS_ARKIV flyttar arkivet", () => {
    vi.stubEnv("ODDS_ARKIV", "");
    expect(archiveRoot()).toBe(path.resolve(".cache", "odds"));
    vi.stubEnv("ODDS_ARKIV", root);
    expect(archiveRoot()).toBe(root);
  });
});

describe("priser och matcher", () => {
  const history = (players: Record<string, unknown[]>) =>
    ({ fixtureId: "id1", bookmakers: { coolbet: { markets: { "101": { outcomes: { "101": { players } } } } } } }) as never;
  const start = Date.parse("2026-12-01T18:00:00Z");

  it("sparar bara priser före start", () => {
    const h = history({
      "0": [
        { createdAt: "2026-12-01T17:00:00Z", price: 2, active: true },
        { createdAt: "2026-12-01T18:30:00Z", price: 5, active: true },
      ],
    });
    const b = trimToStart(h, start);
    expect(b.coolbet["101"]["101"]["0"]).toEqual([[Date.parse("2026-12-01T17:00:00Z"), 2, 1]]);
  });

  it("sorterar på tid och kastar trasiga priser", () => {
    const h = history({
      "0": [
        { createdAt: "2026-12-01T17:00:00Z", price: 2.5, active: false },
        { createdAt: "2026-12-01T16:00:00Z", price: 2, active: true },
        { createdAt: "2026-12-01T16:30:00Z", price: null, active: true },
        { createdAt: "2026-12-01T16:40:00Z", price: "3", active: true },
        { createdAt: "trasig", price: 3, active: true },
        { createdAt: "2026-12-01T18:00:00Z", price: 4, active: true },
      ],
    });
    expect(trimToStart(h, start).coolbet["101"]["101"]["0"]).toEqual([
      [Date.parse("2026-12-01T16:00:00Z"), 2, 1],
      [Date.parse("2026-12-01T17:00:00Z"), 2.5, 0],
    ]);
  });

  it("tomma utfall, marknader och bolag försvinner", () => {
    const h = history({ "7": [{ createdAt: "2026-12-01T19:00:00Z", price: 2, active: true }] });
    expect(trimToStart(h, start)).toEqual({});
  });

  it("ny matchtid ersätter gammal", () => {
    const row = (fixtureId: string, at: string) => ({ fixtureId, start: at }) as FixtureRow;
    const merged = mergeFixtures(
      [row("id1", "2026-12-01T18:00:00Z"), row("id2", "2026-12-02T18:00:00Z")],
      [row("id1", "2026-12-01T20:00:00Z")],
    );
    expect(merged).toHaveLength(2);
    expect(merged.find((f) => f.fixtureId === "id1")?.start).toBe("2026-12-01T20:00:00Z");
  });
});

describe("lås", () => {
  const lockFile = () => path.join(root, "fetch.lock");

  it("låset släpps och ett dött lås tas över", () => {
    const release = acquireLock(root);
    expect(release).not.toBeNull();
    expect(acquireLock(root)).toBeNull();
    release!();
    expect(existsSync(lockFile())).toBe(false);

    expect(acquireLock(root, deadPid())).not.toBeNull();
    const taken = acquireLock(root);
    expect(taken).not.toBeNull();
    expect(readJson<{ pid: number }>(lockFile())?.pid).toBe(process.pid);
    expect(readdirSync(root)).toEqual(["fetch.lock"]);
  });

  it("släpp tar inte bort någon annans lås", () => {
    const old = acquireLock(root, deadPid())!;
    const mine = acquireLock(root)!;
    old();
    expect(existsSync(lockFile())).toBe(true);
    mine();
    const next = acquireLock(root)!;
    mine();
    expect(existsSync(lockFile())).toBe(true);
    next();
  });

  it("ett halvskrivet lås respekteras tills det är gammalt", () => {
    writeFileSync(lockFile(), "");
    expect(acquireLock(root)).toBeNull();
    const old = new Date(Date.now() - 60_000);
    utimesSync(lockFile(), old, old);
    expect(acquireLock(root)).not.toBeNull();
  });
});

describe("config", () => {
  it("bolag i varje grupp är högst tre", () => {
    for (const groups of Object.values(BOOK_GROUPS)) for (const g of groups) expect(g.length).toBeLessThanOrEqual(3);
    expect(BOOK_GROUPS.cs2).toHaveLength(1);
  });

  it("tävlingsnycklarna är unika och turneringen saknas bara där den slås upp eller inte finns", () => {
    expect(new Set(COMPETITIONS.map((c) => c.key)).size).toBe(COMPETITIONS.length);
    expect(COMPETITIONS.filter((c) => c.tournamentId === null).map((c) => c.key)).toEqual(["europa-league", "nations-league", "cs2"]);
  });
});
