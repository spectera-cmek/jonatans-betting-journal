"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/fetcher";
import { clvPct } from "@/lib/betting";
import { closingDraft, closingKind, closingLine, closingTitle, clvText, protectsPrice } from "@/lib/closingKind";
import type { BetDTO } from "@/lib/types";
import { I, IC } from "@/components/icons";
import { CLV_SCRAPE_AVAILABLE } from "@/lib/scrapeEnv";

export type ClvSaved = { closingOdds: number | null; closingSource: string | null; clvPct: number | null };

type Props = {
  betId: string;
  odds: number;
  closingOdds: number | null;
  closingSource: string | null;
  clvPctValue: number | null;
  /** Odds-boost: a boosted price is not a market price, so it has no CLV. */
  boosted?: boolean | null;
  onSaved?: (next: ClvSaved) => void;
  /** Sort, pris och bolag som synlig rad: på mobilen går title inte att nå. */
  showInfo?: boolean;
};

type ClvFetchResponse = {
  closingOdds: number | null;
  clvPct: number | null;
  detail?: string;
  provisional?: boolean;
  error?: string;
};

function computeClv(odds: number, closing: number | null): number | null {
  if (closing == null || !(closing > 1) || !(odds > 1)) return null;
  return clvPct(odds, closing);
}

export function ClvCell({ betId, odds, closingOdds, closingSource, clvPctValue, boosted, onSaved, showInfo }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [fetchDetail, setFetchDetail] = useState<string | null>(null);
  const [localClosing, setLocalClosing] = useState(closingOdds);
  const [localClv, setLocalClv] = useState(clvPctValue);
  const [localSource, setLocalSource] = useState(closingSource);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlur = useRef(false);

  useEffect(() => {
    setLocalClosing(closingOdds);
    setLocalClv(clvPctValue);
    setLocalSource(closingSource);
  }, [closingOdds, closingSource, clvPctValue]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startEdit = () => {
    if (saving || fetching) return;
    setDraft(localClosing != null ? String(localClosing) : "");
    skipBlur.current = false;
    setEditing(true);
  };

  const cancel = () => {
    skipBlur.current = true;
    setEditing(false);
    setDraft("");
  };

  const applySaved = (saved: ClvSaved) => {
    setLocalClosing(saved.closingOdds);
    setLocalSource(saved.closingSource);
    setLocalClv(saved.clvPct ?? computeClv(odds, saved.closingOdds));
    onSaved?.(saved);
  };

  const save = async () => {
    if (saving) return;
    const read = closingDraft(draft, inputRef.current?.validity.badInput ?? false);
    if (!read) {
      cancel();
      return;
    }
    const nextClosing = read.value;

    const unchanged =
      (nextClosing == null && localClosing == null) ||
      (nextClosing != null && localClosing != null && Math.abs(nextClosing - localClosing) < 1e-9);
    if (unchanged) {
      setEditing(false);
      return;
    }

    setSaving(true);
    try {
      const updated = await api.patch<BetDTO>(`/api/bets/${betId}`, {
        closingOdds: nextClosing,
      });
      applySaved({
        closingOdds: updated.closingOdds,
        closingSource: updated.closingSource,
        clvPct: updated.clvPct,
      });
      setEditing(false);
      setFetchDetail(null);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const fetchClv = async () => {
    if (fetching || saving || editing) return;
    setFetching(true);
    setFetchDetail(null);
    try {
      const res = await api.post<ClvFetchResponse>(`/api/bets/${betId}/clv`);
      applySaved({
        closingOdds: res.closingOdds,
        closingSource: "oddsportal",
        clvPct: res.clvPct,
      });
      setFetchDetail(res.detail || (res.provisional ? "Live-odds (ej slutgiltig closing)" : "CLV hämtad"));
    } catch (e) {
      const msg = (e as Error).message || "Kunde inte hämta CLV";
      setFetchDetail(msg);
      alert(msg);
    } finally {
      setFetching(false);
    }
  };

  const kind = closingKind(localSource);

  // Hidden wherever the scrape cannot run at all, and on fair or estimated
  // prices, which it may not overwrite; manual entry stays available.
  const fetchBtn = !CLV_SCRAPE_AVAILABLE || protectsPrice(localClosing, localSource) ? null : (
    <button
      type="button"
      className={"ap-clv-fetch" + (fetching ? " is-busy" : "")}
      title={fetchDetail || "Hämta CLV från OddsPortal"}
      aria-label="Hämta CLV från OddsPortal"
      disabled={fetching || saving || editing}
      onClick={(e) => {
        e.stopPropagation();
        void fetchClv();
      }}
    >
      <I p={IC.refresh} size={12} />
    </button>
  );

  // A boost is priced against nothing the market ever offered — comparing it to
  // the close measures the boost, not the bet. Say so instead of inviting a
  // closing price that would only pollute the CLV average.
  if (boosted) {
    return (
      <span className="ap-clv-boost" title="Boostat odds räknas aldrig som CLV.">
        boost
      </span>
    );
  }

  if (editing) {
    return (
      <div className="ap-clv">
        <input
          ref={inputRef}
          className="ap-input ap-num ap-clv-input"
          type="number"
          step="0.01"
          min="1.01"
          inputMode="decimal"
          placeholder="Close"
          value={draft}
          disabled={saving}
          aria-label="Closing odds"
          title="Closing odds"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          onBlur={() => {
            if (skipBlur.current) {
              skipBlur.current = false;
              return;
            }
            void save();
          }}
        />
      </div>
    );
  }

  const pct = localClv ?? computeClv(odds, localClosing);

  if (pct != null) {
    const text = clvText(pct, kind);
    const info = localClosing != null ? closingTitle(localClosing, localSource) : null;
    const tone = kind === "legacy" ? "is-legacy" : pct >= 0 ? "pos" : "neg";
    return (
      <div className="ap-clv">
        <button
          type="button"
          className={"ap-clv-btn ap-num " + tone}
          title={info ? `${info}. Klicka för att ändra${fetchDetail ? ` · ${fetchDetail}` : ""}` : "Ändra closing-odds"}
          aria-label={info ? `CLV ${text}. ${info}. Klicka för att ändra` : undefined}
          onClick={startEdit}
        >
          {text}
        </button>
        {fetchBtn}
        {showInfo && localClosing != null && (
          <span className="ap-clv-info">{closingLine(localClosing, localSource)}</span>
        )}
      </div>
    );
  }

  return (
    <div className="ap-clv">
      <button
        type="button"
        className="ap-clv-btn ap-num is-empty"
        title={fetchDetail || "Sätt closing-odds"}
        onClick={startEdit}
      >
        {fetching ? "…" : "—"}
      </button>
      {fetchBtn}
    </div>
  );
}
