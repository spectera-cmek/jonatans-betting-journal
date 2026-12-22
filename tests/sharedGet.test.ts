import { describe, it, expect } from "vitest";
import { createSharedGet } from "../lib/sharedGet";

/** A server whose answers we release by hand, in any order. */
function fakeServer() {
  const calls: { resolve: (v: string) => void; reject: (e: Error) => void }[] = [];
  const shared = createSharedGet(<T,>() => new Promise<T>((resolve, reject) => {
    calls.push({ resolve: resolve as (v: string) => void, reject });
  }));
  return { calls, shared };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createSharedGet", () => {
  it("delar en pågående hämtning", async () => {
    const { calls, shared } = fakeServer();
    const both = Promise.all([shared.get("/a"), shared.get("/a")]);
    expect(calls).toHaveLength(1);
    calls[0].resolve("x");
    expect(await both).toEqual(["x", "x"]);
  });

  it("hämtar på nytt efter en rättning fast en äldre hämtning pågår", async () => {
    const { calls, shared } = fakeServer();
    const first = shared.get("/a");
    shared.drop("/a");
    const second = shared.get("/a");
    expect(calls).toHaveLength(2);
    calls[1].resolve("ny");
    calls[0].resolve("gammal");
    expect(await Promise.all([first, second])).toEqual(["ny", "ny"]);
  });

  it("väntar in den nya när den gamla svarar först, även med fel", async () => {
    const { calls, shared } = fakeServer();
    const first = shared.get("/a");
    shared.drop("/a");
    const second = shared.get("/a");
    calls[0].reject(new Error("avbruten"));
    await tick();
    calls[1].resolve("ny");
    expect(await Promise.all([first, second])).toEqual(["ny", "ny"]);
  });

  it("ger alla som lyssnar samma svar, vem som än frågade", async () => {
    const { calls, shared } = fakeServer();
    const menu: string[] = [], page: string[] = [], other: string[] = [];
    shared.subscribe<string>("/a", (d) => menu.push(d));
    const stop = shared.subscribe<string>("/a", (d) => page.push(d));
    shared.subscribe<string>("/b", (d) => other.push(d));
    const first = shared.get("/a");
    shared.drop("/a");
    const second = shared.get("/a");
    calls[0].resolve("gammal");
    calls[1].resolve("ny");
    await Promise.all([first, second]);
    stop();
    const third = shared.get("/a");
    calls[2].resolve("nyast");
    await third;
    expect([menu, page, other]).toEqual([["ny", "nyast"], ["ny"], []]);
  });

  it("släpper igenom fel från den senaste och kan försöka igen", async () => {
    const { calls, shared } = fakeServer();
    const first = shared.get("/a");
    calls[0].reject(new Error("nere"));
    await expect(first).rejects.toThrow("nere");
    const again = shared.get("/a");
    calls[1].resolve("uppe");
    expect(await again).toBe("uppe");
  });
});
