"use client";

import { useDialog } from "@/lib/useDialog";
import { useEffect, useState } from "react";
import { api } from "@/lib/fetcher";
import type { BetListDTO, BetSettlementDTO } from "@/lib/types";
import { outcomeForPayout, payoutFitsOutcome, payoutProfit, profitUnits, realPayoutUnits, type Outcome } from "@/lib/betting";
import { krFmt, parseKr, uFmt } from "@/lib/format";
import { ResultBadge } from "./ResultBadge";
import { Field } from "./ui";
import { toast, outcomeLabel, outcomeTone } from "@/lib/toast";
import { revalidateAll, useSettings } from "@/lib/useData";

const OUTCOMES: { value: Exclude<Outcome, "pending">; label: string }[] = [
  { value: "win", label: "Vunnen" },
  { value: "loss", label: "Förlorad" },
  { value: "push", label: "Push" },
  { value: "void", label: "Void" },
  { value: "half_win", label: "½ vunnen" },
  { value: "half_loss", label: "½ förlorad" },
];

const SOURCE_LABELS: Record<string, string> = {
  manual: "Manuell",
  agent: "Agent",
  espn: "ESPN",
  odds_api: "Odds API",
  bet365: "Bet365",
  unibet: "Unibet",
};

/** The dialog only reads these fields, so anything bet-shaped can be settled —
 *  including the lighter DayBet used by the start page. */
export type SettleTarget = Pick<BetListDTO, "id" | "event" | "selection" | "outcome" | "odds" | "stakeUnits" | "profitUnits">;

export function SettlementDialog({
  bet,
  onClose,
  onChanged,
}: {
  bet: SettleTarget | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [picked, setPicked] = useState<Exclude<Outcome, "pending">>("win");
  const [reason, setReason] = useState("");
  /** null = orört, då visas det belopp som redan är sparat. */
  const [typedPayout, setPayout] = useState<string | null>(null);
  const [history, setHistory] = useState<BetSettlementDTO[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useDialog<HTMLDivElement>(!!bet, onClose);
  // Kronor blir units bara med det riktiga enhetsvärdet, aldrig ett antaget.
  const unit = useSettings().data?.unitValue ?? null;

  useEffect(() => {
    if (!bet) return;
    const current = OUTCOMES.find((item) => item.value === bet.outcome)?.value;
    setPicked(current ?? "win");
    setReason("");
    setPayout(null);
    setError(null);
    setLoadingHistory(true);
    api
      .get<BetSettlementDTO[]>(`/api/bets/${bet.id}/settle`)
      .then(setHistory)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoadingHistory(false));
  }, [bet]);

  if (!bet) return null;
  const correcting = bet.outcome !== "pending";
  const canUndo = history.some((item) => !item.revertedAt);

  // Tomt fält = resultatet räknas på oddset. Annars gäller det bolaget betalade.
  const savedPayout = realPayoutUnits(bet);
  const payout =
    typedPayout ??
    (savedPayout !== null && unit ? String(Math.round(savedPayout * unit * 100) / 100).replace(".", ",") : "");
  const payoutKr = payout.trim() ? parseKr(payout) : null;
  const payoutBad = payout.trim() !== "" && payoutKr === null;
  const payoutUnits = payoutKr !== null && unit ? payoutKr / unit : null;
  const paidProfit = payoutUnits !== null ? payoutProfit(payoutUnits, bet.stakeUnits) : null;
  // Valet gäller så länge beloppet går ihop med det (½ vunnen, void), annars beloppet.
  const outcome =
    payoutUnits !== null && paidProfit !== null && !payoutFitsOutcome(picked, paidProfit)
      ? outcomeForPayout(payoutUnits, bet.stakeUnits)
      : picked;
  const byOdds = profitUnits(picked, bet.odds, bet.stakeUnits);
  const profit = paidProfit ?? byOdds;

  const pickOutcome = (next: Exclude<Outcome, "pending">) => {
    setPicked(next);
    if (paidProfit !== null && !payoutFitsOutcome(next, paidProfit)) setPayout("");
  };

  const submit = async () => {
    if (correcting && !reason.trim()) {
      setError("Ange varför den tidigare rättningen ska korrigeras.");
      return;
    }
    if (payoutBad) {
      setError("Beloppet går inte att läsa. Skriv till exempel 194 eller 194,50.");
      return;
    }
    if (
      correcting &&
      !confirm(`Korrigera ${bet.event} från ${outcomeLabel(bet.outcome)} till ${outcomeLabel(outcome)}?`)
    ) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.post(`/api/bets/${bet.id}/settle`, {
        outcome,
        reason: reason.trim() || "Manuell rättning",
        correct: correcting,
        ...(payoutUnits !== null ? { payoutUnits } : {}),
      });
      const settled = { id: bet.id, event: bet.event };
      toast({
        title: `${correcting ? "Korrigerad" : "Rättad"} · ${outcomeLabel(outcome)}`,
        detail: bet.selection ? `${bet.selection} — ${bet.event}` : bet.event,
        tone: outcomeTone(outcome),
        action: {
          label: "Ångra",
          run: async () => {
            try {
              await api.del(`/api/bets/${settled.id}/settle`);
              toast({ title: "Rättning ångrad", detail: settled.event });
              revalidateAll();
            } catch (err) {
              toast({ title: "Kunde inte ångra", detail: (err as Error).message, tone: "neg" });
            }
          },
        },
      });
      onChanged();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const undo = async () => {
    if (!confirm(`Ångra den senaste rättningen av ${bet.event}?`)) return;
    setSaving(true);
    setError(null);
    try {
      await api.del(`/api/bets/${bet.id}/settle`);
      toast({ title: "Rättning ångrad", detail: bet.event });
      onChanged();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ap-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settle-title"
        className="ap-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ap-modal-head">
          <div>
            <h2 id="settle-title" className="ap-card-title" style={{ fontSize: "var(--fs-xl)" }}>
              {correcting ? "Korrigera rättning" : "Rätta bet"}
            </h2>
            <div style={{ fontSize: "var(--fs-md)", color: "var(--dim)", marginTop: 3 }}>
              {bet.event} — {bet.selection}
            </div>
          </div>
          <button className="ap-close" onClick={onClose} aria-label="Stäng">×</button>
        </div>

        <div className="ap-modal-body">
          <Field label="Utfall">
            <div className="ap-settlement-options">
              {OUTCOMES.map((item) => (
                <button
                  type="button"
                  key={item.value}
                  className={outcome === item.value ? "is-active" : ""}
                  onClick={() => pickOutcome(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Utbetalt i kr (cashout eller void-ben)">
            <div className="ap-settlement-payout">
              <input
                className="ap-input ap-num"
                inputMode="decimal"
                value={payout}
                onChange={(event) => setPayout(event.target.value)}
                disabled={!unit}
                aria-invalid={payoutBad}
                placeholder={unit ? `${Math.round((bet.stakeUnits + byOdds) * unit)} enligt oddset` : "Laddar…"}
              />
              {unit && (
                <output className={"ap-num " + (payoutBad || profit === 0 ? "" : profit > 0 ? "pos" : "neg")}>
                  {payoutBad ? "—" : `${krFmt(profit * unit, profit !== 0)} · ${uFmt(profit, profit !== 0)}`}
                </output>
              )}
            </div>
          </Field>

          <Field label={<>
              Anledning {correcting ? "(krävs vid korrigering)" : "(valfritt)"}
            </>}>
            <input
              className="ap-input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="t.ex. 2–1 efter fulltid, ESPN"
            />
          </Field>

          <Field label="Rättningshistorik">
            {loadingHistory ? (
              <div style={{ color: "var(--dim2)", fontSize: "var(--fs-md)" }}>Laddar…</div>
            ) : history.length === 0 ? (
              <div style={{ color: "var(--dim2)", fontSize: "var(--fs-md)" }}>
                Ingen tidigare auditerad rättning.
              </div>
            ) : (
              <div className="ap-settlement-history">
                {history.map((item) => (
                  <div key={item.id} className={item.revertedAt ? "is-reverted" : ""}>
                    <span>
                      <ResultBadge outcome={item.toOutcome} profitUnits={item.toProfitUnits} />
                    </span>
                    <span>
                      <b>{SOURCE_LABELS[item.source] ?? item.source}</b>
                      <small>
                        {new Date(item.createdAt).toLocaleString("sv-SE")}
                        {item.revertedAt ? " · ångrad" : ""}
                      </small>
                      {item.reason && <small>{item.reason}</small>}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Field>

          {error && <div role="alert" style={{ color: "var(--red)", fontSize: "var(--fs-md)" }}>{error}</div>}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {correcting && canUndo && (
              <button className="ap-btn ghost" onClick={undo} disabled={saving}>
                Ångra senaste
              </button>
            )}
            <button className="ap-btn ghost" style={{ marginLeft: "auto" }} onClick={onClose}>
              Avbryt
            </button>
            <button className="ap-btn" onClick={submit} disabled={saving || (savedPayout !== null && !unit)}>
              {saving ? "Sparar…" : correcting ? "Spara korrigering" : "Rätta bet"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
