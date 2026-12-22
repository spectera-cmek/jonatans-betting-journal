"use client";

// The list several receipts end up in: tick, answer what is missing, save.

import { useState } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "@/lib/useDialog";
import { I, IC } from "@/components/icons";
import { dayLabel, krFmt, stakeFmt } from "@/lib/format";
import { clockTime } from "@/lib/time";
import { RECEIPT_SPORTS } from "@/lib/constants";
import type { AskField, BatchRow } from "@/lib/receiptBatch";
import type { ReceiptBatchState } from "./useReceiptBatch";

const ASK_LABEL: Record<AskField, string> = { bookmaker: "Bolag", sport: "Sport", eventAt: "Datum", odds: "Odds", stakeUnits: "Insats (U)" };

export function ReceiptBatch({
  batch,
  waiting,
  logError,
  covered,
  unit,
  books,
}: {
  batch: ReceiptBatchState;
  /** The log is still loading: a bet already in it can't be recognised yet. */
  waiting: boolean;
  /** The log could not be read; onRetry asks again. */
  logError: { onRetry: () => void } | null;
  /** A form is on top. */
  covered: boolean;
  unit: number;
  books: string[];
}) {
  const { rows, failures, images, parsing, saving } = batch;
  // Hidden, not closed, while the form is on top: the list keeps its place.
  const shown = batch.open && !covered;
  const ref = useDialog<HTMLDivElement>(shown, () => {});
  const [viewing, setViewing] = useState<number | null>(null);
  if (!batch.open || typeof document === "undefined") return null;

  const selected = rows.filter((r) => r.selected).length;
  const count = (kind: BatchRow["kind"]) => rows.filter((r) => r.kind === kind).length;
  const [ready, needs, dupes] = [count("ready"), count("needs"), count("dupe")];
  const left = rows.length + failures.length;

  const close = () => {
    if (left && !confirm(`${rows.length ? `${rows.length} spel` : `${failures.length} bilder`} är inte sparade. Stäng ändå?`)) return;
    batch.reset();
  };

  return createPortal(
    <div className="ap-overlay" style={shown ? undefined : { visibility: "hidden" }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="receipts-title" className="ap-modal ap-receipts">
        <div className="ap-modal-head">
          <h2 id="receipts-title" className="ap-card-title">Kvitton</h2>
          <span className="ap-receipts-sum ap-num" role="status">
            {parsing ? (
              `Tolkar ${Math.min(parsing.done + 1, parsing.total)} av ${parsing.total}…`
            ) : (
              <>
                <span className="pos">{ready} {ready === 1 ? "klar" : "klara"}</span>
                {needs > 0 && <span className="warn">{needs} behöver svar</span>}
                {dupes > 0 && <span>{dupes} finns redan</span>}
              </>
            )}
          </span>
        </div>

        <ul className="ap-receipts-list">
          {rows.map((row) => {
            const { item } = row;
            const { form, eventAtIso } = item.prefill;
            const image = images.find((i) => i.image === item.image);
            const stake = Number(form.stakeUnits);
            return (
              <li key={item.id} className={`ap-rcpt is-${row.kind}`}>
                <label className="ap-rcpt-check">
                  <input
                    type="checkbox"
                    aria-label={`Spara ${form.selection || form.event}`}
                    checked={row.selected}
                    disabled={!row.canSave || !!saving}
                    onChange={(e) => batch.toggle(item.id, e.target.checked)}
                  />
                </label>
                <button type="button" className="ap-rcpt-main" disabled={!!saving} onClick={() => batch.openForm(row)}>
                  <span className="ap-line-text">
                    <span className="ap-line-sel">{form.selection || "—"}</span>
                    <span className="ap-line-event">{form.event || "—"}</span>
                    <span className="ap-line-event">
                      <span className="ap-num">{dayLabel(form.eventAt)}{eventAtIso ? ` ${clockTime(eventAtIso)}` : ""}</span>
                      {form.bookmaker ? ` · ${form.bookmaker}` : ""}
                      {form.boosted ? " · Boost" : ""}
                    </span>
                  </span>
                  <span className="ap-line-price ap-num">
                    <span>{Number(form.odds) >= 1.01 ? Number(form.odds).toFixed(2) : "—"}</span>
                    <span>{stake > 0 ? stakeFmt(stake) : "—"}</span>
                    <span>{stake > 0 ? krFmt(stake * unit) : ""}</span>
                  </span>
                </button>
                <div className="ap-rcpt-foot">
                  {row.reasons.map((r) => <span key={r} className="ap-rcpt-reason">{r}</span>)}
                  {row.notes.map((n) => <span key={n}>{n}</span>)}
                  {item.error && <span className="neg" role="alert">{item.error}</span>}
                  {image && (
                    <button type="button" className="ap-link" aria-expanded={viewing === item.id} onClick={() => setViewing((v) => (v === item.id ? null : item.id))}>
                      {viewing === item.id ? "Dölj kvitto" : "Visa kvitto"}
                    </button>
                  )}
                </div>
                {item.asked.length > 0 && (
                  <div className="ap-rcpt-ask">
                    {item.asked.map((field) => {
                      const props = {
                        className: "ap-input",
                        "aria-label": `${ASK_LABEL[field]} för ${form.selection || form.event}`,
                        "aria-invalid": row.missing.includes(field),
                        value: form[field] ?? "",
                        disabled: !!saving,
                      };
                      const options = field === "bookmaker" ? books : field === "sport" ? RECEIPT_SPORTS : null;
                      return options ? (
                        <select key={field} {...props} onChange={(e) => batch.answer(item.id, field, e.target.value)}>
                          <option value="">{ASK_LABEL[field]}…</option>
                          {options.map((o) => <option key={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input key={field} {...props} type={field === "eventAt" ? "date" : "text"} inputMode={field === "eventAt" ? undefined : "decimal"} placeholder={ASK_LABEL[field]} onChange={(e) => batch.answer(item.id, field, e.target.value)} />
                      );
                    })}
                  </div>
                )}
                {/* A blob URL from the user's own file: next/image has nothing to add. */}
                {viewing === item.id && image && <img className="ap-rcpt-img" src={image.url} alt={`Kvittot ${image.name}`} />}
              </li>
            );
          })}
          {failures.map((f) => (
            <li key={`f${f.image}`} className="ap-rcpt is-failed">
              <span className="ap-line-text">
                <span className="ap-line-sel">{f.name}</span>
                <span className="ap-line-event neg">{f.message}</span>
              </span>
              <button type="button" className="ap-btn ghost" disabled={!!parsing || !!saving} onClick={() => batch.retry(f)}>Försök igen</button>
            </li>
          ))}
          {!left && parsing && <li className="ap-panel-empty">Läser kvittona…</li>}
        </ul>

        {logError && (
          <div className="ap-receipts-log" role="alert">
            Loggen kunde inte hämtas, så dubbletter syns inte.
            <button type="button" className="ap-link" onClick={logError.onRetry}>Försök igen</button>
          </div>
        )}
        <div className="ap-modal-foot">
          <button className="ap-cancel" onClick={close} disabled={!!saving}>Stäng</button>
          <button className="ap-btn ap-save" onClick={batch.save} disabled={!selected || waiting || !!logError || !!parsing || !!saving}>
            <I p={IC.check} size={15} />
            {saving ? `Sparar ${Math.min(saving.done + 1, saving.total)} av ${saving.total}…` : `Spara ${selected} spel`}
          </button>
        </div>
      </div>
    </div>,
    document.querySelector(".ap") ?? document.body
  );
}
