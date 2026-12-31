import { describe, it, expect, vi } from "vitest";

const importSlips = vi.fn(async () => ({ added: 0 }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/auth", () => ({
  getSessionUserId: async () => "u1",
  apiUnauthorized: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/bet365", () => ({ importSlips, parseSlipsFromBuffer: vi.fn(async () => []) }));

describe("POST /api/import/bet365", () => {
  it("svarar 400 på ?wipe=1 utan att importera", async () => {
    const { POST } = await import("../app/api/import/bet365/route");
    const res = await POST(new Request("http://127.0.0.1/api/import/bet365?wipe=1", { method: "POST" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/återställning/i);
    expect(importSlips).not.toHaveBeenCalled();
  });
});
