import { describe, it, expect, vi, afterEach } from "vitest";
import { clientIp, inviteRules, loginRules, takeAttempt, type LoginAttemptDb } from "../lib/rateLimit";
import { memoryAttempts } from "./helpers/loginAttempts";

const SECRET = "test-hemlighet";
const t0 = new Date("2026-12-22T12:00:00Z");
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
const rules = (ip: string, user: string) => loginRules(ip, user, SECRET);

afterEach(() => vi.restoreAllMocks());

describe("nycklarna", () => {
  it("innehåller varken IP eller användarnamn i klartext och beror på hemligheten", () => {
    const keys = rules("203.0.113.7", "anna").map((r) => r.key);
    expect(keys.join()).not.toMatch(/203\.0|anna/);
    expect(new Set(keys).size).toBe(2);
    expect(loginRules("203.0.113.7", "anna", "annan").map((r) => r.key)).not.toEqual(keys);
    expect(inviteRules("203.0.113.7", SECRET)[0].key).not.toBe(keys[1]);
  });

  it("tar IP från plattformens huvud", () => {
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.1", "x-forwarded-for": "10.0.0.1" }))).toBe("198.51.100.1");
    expect(clientIp(new Headers({ "x-forwarded-for": "198.51.100.2, 10.0.0.1" }))).toBe("198.51.100.2");
    expect(clientIp(new Headers())).toBe("okänd");
  });
});

describe("takeAttempt", () => {
  it("släpper 10 misslyckade per konto och IP, sedan 429 med väntetid", async () => {
    const { db, rows } = memoryAttempts();
    for (let i = 0; i < 10; i++) expect((await takeAttempt(db, rules("1.1.1.1", "anna"), at(i))).allowed).toBe(true);
    const blocked = await takeAttempt(db, rules("1.1.1.1", "anna"), at(60));
    expect(blocked).toMatchObject({ allowed: false, retryAfter: 840 });
    // Avvisade försök räknas inte, annars förlängs spärren för evigt.
    expect(rows()).toHaveLength(20);
    expect((await takeAttempt(db, rules("1.1.1.1", "anna"), at(901))).allowed).toBe(true);
  });

  it("låser inte ute kontot från en annan IP", async () => {
    const { db } = memoryAttempts();
    for (let i = 0; i < 15; i++) await takeAttempt(db, rules("6.6.6.6", "anna"), at(i));
    expect((await takeAttempt(db, rules("1.1.1.1", "anna"), at(20))).allowed).toBe(true);
  });

  it("stoppar samma IP efter 30 misslyckade mot olika konton", async () => {
    const { db } = memoryAttempts();
    for (let i = 0; i < 30; i++) expect((await takeAttempt(db, rules("6.6.6.6", `u${i}`), at(i))).allowed).toBe(true);
    expect((await takeAttempt(db, rules("6.6.6.6", "ny"), at(40))).allowed).toBe(false);
  });

  it("lyckad inloggning räknas inte och nollar kontot, men inte IP-räknaren", async () => {
    const { db, rows } = memoryAttempts();
    for (let i = 0; i < 9; i++) await takeAttempt(db, rules("1.1.1.1", "anna"), at(i));
    const ok = await takeAttempt(db, rules("1.1.1.1", "anna"), at(10));
    if (!ok.allowed) throw new Error("borde släppas");
    await ok.succeed();
    const [ip, account] = rules("1.1.1.1", "anna");
    expect(rows().filter((r) => r.key === account.key)).toHaveLength(0);
    expect(rows().filter((r) => r.key === ip.key)).toHaveLength(9);
  });

  it("parallella försök kan inte smita förbi gränsen", async () => {
    const { db } = memoryAttempts();
    const res = await Promise.all(Array.from({ length: 50 }, () => takeAttempt(db, rules("6.6.6.6", "anna"), at(0))));
    expect(res.filter((r) => r.allowed).length).toBeLessThanOrEqual(10);
  });

  it("gallrar gamla rader", async () => {
    const { db, rows } = memoryAttempts();
    await takeAttempt(db, rules("1.1.1.1", "anna"), at(0));
    await takeAttempt(db, rules("2.2.2.2", "bo"), at(3600));
    expect(rows()).toHaveLength(2);
  });

  it.each([
    ["saknad tabell", Object.assign(new Error("tabellen finns inte"), { code: "P2021" })],
    ["databasfel", Object.assign(new Error("42P01"), { code: "P2010" })],
  ])("släpper igenom och loggar en rad vid %s", async (_name, error) => {
    const fail = async () => {
      throw error;
    };
    const db = { loginAttempt: { createMany: fail, count: fail, findFirst: fail, deleteMany: fail } } as unknown as LoginAttemptDb;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await takeAttempt(db, rules("1.1.1.1", "anna"), at(0));
    expect(res.allowed).toBe(true);
    if (res.allowed) await res.succeed();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("släpper igenom när klienten saknar modellen (schemat inte generat)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await takeAttempt({} as LoginAttemptDb, rules("1.1.1.1", "anna"), at(0))).allowed).toBe(true);
  });
});
