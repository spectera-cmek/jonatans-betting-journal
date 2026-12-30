import { beforeEach, describe, expect, it, vi } from "vitest";

const { post, del, revalidateAll } = vi.hoisted(() => ({
  post: vi.fn(),
  del: vi.fn(),
  revalidateAll: vi.fn(),
}));
vi.mock("../lib/fetcher", () => ({ api: { post, del } }));
vi.mock("../lib/useData", () => ({ revalidateAll }));

import { quickSettle } from "../lib/quickSettle";
import { onToast, type Toast } from "../lib/toast";

const bet = { id: "b1", event: "Crystal Palace - Bournemouth", selection: "Bournemouth" };

describe("quickSettle", () => {
  let toasts: Toast[];

  beforeEach(() => {
    vi.resetAllMocks();
    toasts = [];
    return onToast((t) => toasts.push(t));
  });

  it("settles, refreshes and says what happened", async () => {
    await quickSettle(bet, "win", "Snabbrättning i kalendern");
    expect(post).toHaveBeenCalledWith("/api/bets/b1/settle", {
      outcome: "win",
      reason: "Snabbrättning i kalendern",
    });
    expect(revalidateAll).toHaveBeenCalledTimes(1);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      title: "Rättad · Vunnen",
      detail: "Bournemouth — Crystal Palace - Bournemouth",
      tone: "pos",
    });
  });

  it("can be undone from the toast", async () => {
    await quickSettle(bet, "loss", "test");
    await toasts[0].action!.run();
    expect(del).toHaveBeenCalledWith("/api/bets/b1/settle");
    expect(revalidateAll).toHaveBeenCalledTimes(2);
    expect(toasts[1].title).toBe("Rättning ångrad");
  });

  it("reports a failed settlement and offers no undo", async () => {
    post.mockRejectedValue(new Error("Redan rättad"));
    await quickSettle(bet, "win", "test");
    expect(revalidateAll).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ title: "Kunde inte rätta", detail: "Redan rättad", tone: "neg" });
    expect(toasts[0].action).toBeUndefined();
  });

  it("reports a failed undo", async () => {
    await quickSettle(bet, "win", "test");
    del.mockRejectedValue(new Error("Nätverksfel"));
    await toasts[0].action!.run();
    expect(revalidateAll).toHaveBeenCalledTimes(1);
    expect(toasts[1]).toMatchObject({ title: "Kunde inte ångra", tone: "neg" });
  });
});
