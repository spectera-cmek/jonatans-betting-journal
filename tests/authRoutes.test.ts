import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { memoryAttempts } from "./helpers/loginAttempts";

const state = vi.hoisted(() => ({ prisma: {} as Record<string, unknown>, lookups: 0 }));
vi.mock("@/lib/db", () => ({ prisma: state.prisma }));
// vitest saknar @-alias: peka spärren till den riktiga modulen.
vi.mock("@/lib/rateLimit", () => import("../lib/rateLimit"));
vi.mock("@prisma/client", () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }));
vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "bj_session",
  createSessionToken: () => "token",
  sessionCookieOptions: () => ({}),
  safeEqual: (a: string, b: string) => a === b,
}));
vi.mock("@/lib/password", () => ({
  verifyPassword: async (plain: string) => plain === "ratt-losenord",
  verifyDummy: async () => {},
  hashPassword: async () => "hash",
  validatePassword: () => null,
  validateUsername: () => null,
}));

const post = (route: { POST: (r: Request) => Promise<Response> }, body: unknown, ip = "1.1.1.1") =>
  route.POST(new Request("http://127.0.0.1/api", { method: "POST", headers: { "x-real-ip": ip }, body: JSON.stringify(body) }));

const env = { ...process.env };
beforeEach(() => {
  process.env.AUTH_SECRET = "hemlis";
  process.env.INVITE_CODE = "koden";
  state.lookups = 0;
  Object.assign(state.prisma, {
    loginAttempt: memoryAttempts().db.loginAttempt,
    user: {
      findUnique: async ({ where }: { where: { username: string } }) => {
        state.lookups++;
        return where.username === "anna" ? { id: "u1", passwordHash: "h" } : null;
      },
      create: async () => ({ id: "u2" }),
    },
    setting: { create: async () => ({}) },
  });
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

describe("POST /api/login", () => {
  it.each(["anna", "finnsinte"])("spärrar %s likadant efter 10 fel, utan att slå upp kontot", async (username) => {
    const route = await import("../app/api/login/route");
    for (let i = 0; i < 10; i++) expect((await post(route, { username, password: "fel" })).status).toBe(401);
    state.lookups = 0;
    const res = await post(route, { username: ` ${username.toUpperCase()} `, password: "ratt-losenord" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await res.json()).error).toBe("För många försök. Vänta en stund och försök igen.");
    expect(state.lookups).toBe(0);
  });

  it("rätt lösenord loggar in från en annan IP trots spärren", async () => {
    const route = await import("../app/api/login/route");
    for (let i = 0; i < 12; i++) await post(route, { username: "anna", password: "fel" }, "6.6.6.6");
    expect((await post(route, { username: "anna", password: "ratt-losenord" })).status).toBe(200);
  });

  it("loggar in även när tabellen saknas", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    delete (state.prisma as { loginAttempt?: unknown }).loginAttempt;
    const route = await import("../app/api/login/route");
    expect((await post(route, { username: "anna", password: "ratt-losenord" })).status).toBe(200);
  });
});

describe("POST /api/register", () => {
  const body = (inviteCode: string) => ({ username: "ny", password: "12345678", passwordConfirm: "12345678", inviteCode });

  it("spärrar gissning av inbjudningskoden per IP", async () => {
    const route = await import("../app/api/register/route");
    for (let i = 0; i < 10; i++) expect((await post(route, body(`gissning${i}`))).status).toBe(401);
    const res = await post(route, body("koden"));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect((await post(route, body("koden"), "2.2.2.2")).status).toBe(200);
  });
});
