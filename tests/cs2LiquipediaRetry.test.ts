import { describe, expect, it } from "vitest";
import { LiquipediaClient, LiquipediaRateLimitError, retryAfterMs } from "../lib/cs2/liquipedia";

/** Svarar med statuskoderna i tur och ordning (200 = ett giltigt parse-svar). */
function fakeFetch(statuses: number[], headers: Record<string, string> = {}) {
  const urls: string[] = [];
  const fn = (async (url: string) => {
    urls.push(url);
    const status = statuses[Math.min(urls.length - 1, statuses.length - 1)];
    if (status !== 200) return new Response("slow down", { status, headers });
    return new Response(JSON.stringify({ parse: { text: { "*": "<div>ok</div>" } } }), { status: 200 });
  }) as typeof fetch;
  return { fn, urls };
}

/** Sover inte, men minns hur länge klienten ville vänta. */
function fakeSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

describe("Liquipedia-klienten vid 429", () => {
  it("väntar och försöker igen, och lyckas", async () => {
    const f = fakeFetch([429, 200]);
    const s = fakeSleep();
    const lp = new LiquipediaClient(f.fn, 0, { retryDelaysMs: [30_000, 90_000], sleep: s.sleep });
    expect(await lp.parse("Liquipedia:Matches")).toBe("<div>ok</div>");
    expect(f.urls).toHaveLength(2);
    expect(s.waits).toContain(30_000);
    expect(lp.rateLimited).toBeNull();
    expect(lp.calls).toBe(2);
  });

  it("ger upp efter omförsöken med ett eget fel, och knackar sedan inte på igen", async () => {
    const f = fakeFetch([429]);
    const s = fakeSleep();
    const lp = new LiquipediaClient(f.fn, 0, { retryDelaysMs: [30_000, 90_000], sleep: s.sleep });
    const err = await lp.parse("Liquipedia:Matches").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LiquipediaRateLimitError);
    expect((err as Error).message).toBe("Liquipedia svarade 429 på Liquipedia:Matches (3 försök)");
    expect(f.urls).toHaveLength(3);
    // Nästa anrop — även ett query-anrop — kastar direkt utan att fråga Liquipedia.
    await expect(lp.wikitext("PGL/2026/Singapore/Stage 3")).rejects.toBeInstanceOf(LiquipediaRateLimitError);
    expect(f.urls).toHaveLength(3);
  });

  it("503 räknas som strypning, andra fel som vanliga fel utan omförsök", async () => {
    const s = fakeSleep();
    const busy = fakeFetch([503, 200]);
    expect(await new LiquipediaClient(busy.fn, 0, { sleep: s.sleep }).parse("X")).toBe("<div>ok</div>");
    const broken = fakeFetch([500]);
    const err = await new LiquipediaClient(broken.fn, 0, { sleep: s.sleep }).parse("X").catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(LiquipediaRateLimitError);
    expect((err as Error).message).toBe("Liquipedia svarade 500 på X");
    expect(broken.urls).toHaveLength(1);
  });

  it("en längre Retry-After vinner, men aldrig mer än tre minuter", async () => {
    const s = fakeSleep();
    await new LiquipediaClient(fakeFetch([429, 200], { "Retry-After": "120" }).fn, 0, { retryDelaysMs: [30_000], sleep: s.sleep }).parse("X");
    expect(s.waits).toContain(120_000);
    const t = fakeSleep();
    await new LiquipediaClient(fakeFetch([429, 200], { "Retry-After": "3600" }).fn, 0, { retryDelaysMs: [30_000], sleep: t.sleep }).parse("X");
    expect(t.waits).toContain(180_000);
    expect(t.waits.some((w) => w > 180_000)).toBe(false);
  });

  it("läser Retry-After som sekunder eller datum", () => {
    const now = Date.parse("2026-12-13T15:54:00Z");
    expect(retryAfterMs("45", now)).toBe(45_000);
    expect(retryAfterMs("Sun, 13 Dec 2026 15:55:00 GMT", now)).toBe(60_000);
    expect(retryAfterMs(null, now)).toBeNull();
    expect(retryAfterMs("snart", now)).toBeNull();
  });
});
