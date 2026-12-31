"use client";

// One-click grading from a list: settle, say so, and offer the way back. Shared
// by every surface that puts win and loss on the row itself, so they all behave
// the same. Anything beyond that (push, void, halves, corrections) goes through
// the SettlementDialog.

import { api } from "./fetcher";
import { toast, outcomeLabel, outcomeTone } from "./toast";
import { revalidateAll } from "./useData";
import type { BetListDTO } from "./types";

type QuickBet = Pick<BetListDTO, "id" | "event" | "selection">;

async function undo(bet: QuickBet) {
  try {
    await api.del(`/api/bets/${bet.id}/settle`);
    toast({ title: "Rättning ångrad", detail: bet.event });
    revalidateAll();
  } catch (error) {
    toast({ title: "Kunde inte ångra", detail: (error as Error).message, tone: "neg" });
  }
}

/** `reason` ends up in the bet's settlement history, so name the surface. */
export async function quickSettle(bet: QuickBet, outcome: "win" | "loss", reason: string) {
  try {
    await api.post(`/api/bets/${bet.id}/settle`, { outcome, reason });
    toast({
      title: `Rättad · ${outcomeLabel(outcome)}`,
      detail: bet.selection ? `${bet.selection} — ${bet.event}` : bet.event,
      tone: outcomeTone(outcome),
      action: { label: "Ångra", run: () => undo(bet) },
    });
    revalidateAll();
  } catch (error) {
    toast({ title: "Kunde inte rätta", detail: (error as Error).message, tone: "neg" });
  }
}
