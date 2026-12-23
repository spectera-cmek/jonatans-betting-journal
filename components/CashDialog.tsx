"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/fetcher";
import { BOOKMAKERS } from "@/lib/constants";
import { parseKr, type CashKind, type CashResponse } from "@/lib/cash";
import { krFmt } from "@/lib/format";
import { toast } from "@/lib/toast";
import { useDialog } from "@/lib/useDialog";
import { Field } from "./ui";

export const CASH_LABEL: Record<CashKind, string> = {
  balance: "Saldo",
  deposit: "Insättning",
  withdrawal: "Uttag",
};
const KINDS: CashKind[] = ["balance", "deposit", "withdrawal"];

/** What the dialog opens on; an empty bookmaker lets the user pick. */
export interface CashDraft {
  bookmaker: string;
  kind: CashKind;
}

export function CashDialog({
  draft,
  cash,
  onClose,
  onSaved,
}: {
  draft: CashDraft | null;
  cash: CashResponse;
  onClose: () => void;
  /** Read the cash book again. */
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<CashKind>("balance");
  const [bookmaker, setBookmaker] = useState("");
  const [amount, setAmount] = useState("");
  const [at, setAt] = useState("");
  const [saveId, setSaveId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Closing mid-save would let the answer close whatever dialog is open by then.
  const close = () => {
    if (!saving) onClose();
  };
  const dialogRef = useDialog<HTMLDivElement>(!!draft, close);

  useEffect(() => {
    if (!draft) return;
    setKind(draft.kind);
    setBookmaker(draft.bookmaker);
    setAmount("");
    setAt("");
    setError(null);
    // One id per opened form: a second try after a lost answer saves nothing twice.
    setSaveId(crypto.randomUUID());
  }, [draft]);

  if (!draft) return null;

  const book = cash.books.find((b) => b.bookmaker === bookmaker);
  const inUse = [...cash.books.map((b) => b.bookmaker), ...cash.withoutStart.map((b) => b.bookmaker)];
  const others = BOOKMAKERS.filter((b) => b !== "Other" && !inUse.includes(b)).sort((a, b) => a.localeCompare(b, "sv"));
  const kr = parseKr(amount);
  // Only comparable with what is expected right now.
  const diff = kind === "balance" && book && !at && kr !== null ? Math.round((kr - book.expectedKr) * 100) / 100 : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!bookmaker) return setError("Välj ett bolag.");
    if (kr === null) return setError("Skriv ett belopp, till exempel 1250 eller 1250,50.");
    setSaving(true);
    setError(null);
    try {
      await api.post("/api/cash", { kind, bookmaker, amountKr: kr, ...(at ? { at } : {}), saveId });
      toast({ title: `${CASH_LABEL[kind]} ${kind === "deposit" ? "sparad" : "sparat"}`, detail: `${bookmaker} · ${krFmt(kr)}`, tone: "pos" });
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      onSaved(); // The row may have been saved even though the answer was lost.
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ap-overlay" onClick={close}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cash-title"
        className="ap-modal"
        style={{ maxWidth: 420 }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ap-modal-head">
          <h2 id="cash-title" className="ap-card-title">{bookmaker || "Ny rad"}</h2>
          <button className="ap-close" onClick={close} disabled={saving} aria-label="Stäng">×</button>
        </div>
        <form className="ap-modal-body" onSubmit={submit}>
          <Field label="Typ">
            <div className="ap-seg2">
              {KINDS.map((k) => (
                <button type="button" key={k} className={k === kind ? "is-active" : ""} aria-pressed={k === kind} onClick={() => setKind(k)}>
                  {CASH_LABEL[k]}
                </button>
              ))}
            </div>
          </Field>
          {!draft.bookmaker && (
            <Field label="Bolag">
              <select className="ap-input" value={bookmaker} onChange={(e) => setBookmaker(e.target.value)}>
                <option value="">Välj bolag</option>
                {inUse.length > 0 && (
                  <optgroup label="Används nu">{inUse.map((b) => <option key={b}>{b}</option>)}</optgroup>
                )}
                <optgroup label="Övriga">{others.map((b) => <option key={b}>{b}</option>)}</optgroup>
              </select>
            </Field>
          )}
          <div className="ap-x2" style={{ gridTemplateColumns: "2fr 3fr" }}>
            <Field label={kind === "balance" ? "Saldo hos bolaget (kr)" : "Belopp (kr)"}>
              <input className="ap-input ap-num" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label="Tid (tomt = nu)">
              <input className="ap-input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
            </Field>
          </div>
          {kind === "balance" && book && (
            <div className="ap-cash-check">
              <span>Borde finnas <b className="ap-num">{krFmt(book.expectedKr)}</b></span>
              {diff !== null && <span>Skiljer <b className="ap-num">{krFmt(diff, diff > 0)}</b></span>}
            </div>
          )}
          {kind !== "balance" && bookmaker && !book && (
            <div className="ap-cash-check">Inget startsaldo. {bookmaker} räknas från 0 kr.</div>
          )}
          {error && <div role="alert" style={{ color: "var(--red)", fontSize: "var(--fs-md)" }}>{error}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button type="button" className="ap-btn ghost" onClick={close} disabled={saving}>Avbryt</button>
            <button className="ap-btn" disabled={saving}>{saving ? "Sparar…" : "Spara"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
