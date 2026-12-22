"use client";

// State for logging receipts: read the images, hold the rows, save the ticked
// ones. One image with one bet goes straight to the form, as it always has.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/fetcher";
import { toast } from "@/lib/toast";
import { fileToJpegBase64 } from "@/components/ScreenshotImportButton";
import { createPayload, type BetslipPrefill } from "@/lib/betslipPrefill";
import {
  answer,
  batchItems,
  markSaved,
  resolveBatch,
  runPool,
  saveItems,
  type AskField,
  type BatchItem,
  type BatchRow,
  type LoggedBet,
} from "@/lib/receiptBatch";
import type { ParsedBetWithDupe } from "@/lib/betslipExtract";

/** Read at once. More gives nothing but refusals from the vision service. */
const PARALLEL = 3;

export interface ReceiptImage {
  image: number;
  name: string;
  file: File;
  url: string;
}
export interface ReceiptFailure extends ReceiptImage {
  message: string;
}
export interface Progress {
  done: number;
  total: number;
}

async function parseImage(file: File): Promise<ParsedBetWithDupe[]> {
  const imageBase64 = await fileToJpegBase64(file);
  const res = await api.post<{ bets: ParsedBetWithDupe[] }>("/api/bets/parse-screenshot", {
    imageBase64,
    mediaType: "image/jpeg",
  });
  if (!res.bets.length) throw new Error("Inga spel hittades i bilden");
  return res.bets;
}

export function useReceiptBatch(opts: { bets: LoggedBet[]; unitValue: number; onSaved: () => void }) {
  const { bets, unitValue, onSaved } = opts;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [failures, setFailures] = useState<ReceiptFailure[]>([]);
  const [images, setImages] = useState<ReceiptImage[]>([]);
  const [parsing, setParsing] = useState<Progress | null>(null);
  const [saving, setSaving] = useState<Progress | null>(null);
  // What the form shows. A snapshot, so a refresh of the list can't reset what
  // is being typed. id = the row it came from, null for a lone receipt.
  const [form, setForm] = useState<{ id: number | null; prefill: BetslipPrefill } | null>(null);

  // Settings may arrive after the images have been picked.
  const unit = useRef(unitValue);
  unit.current = unitValue;
  // Goes up when the list is thrown away; answers from before then are dropped.
  const round = useRef(0);
  const busy = useRef(false);
  const nextImage = useRef(0);

  const rows = useMemo(() => resolveBatch(items, bets), [items, bets]);

  /** `direct`: a lone receipt, which goes to the form if it holds one bet. */
  const read = useCallback(async (list: ReceiptImage[], direct: boolean) => {
    const mine = round.current;
    busy.current = true;
    setParsing({ done: 0, total: list.length });
    await runPool(list, PARALLEL, async (img) => {
      if (round.current !== mine) return;
      try {
        const parsed = await parseImage(img.file);
        if (round.current !== mine) return;
        const added = batchItems(parsed, { image: img.image, unitValue: unit.current });
        if (direct && added.length === 1) setForm({ id: null, prefill: added[0].prefill });
        else {
          setOpen(true);
          setItems((prev) => [...prev, ...added].sort((a, b) => a.id - b.id));
        }
      } catch (e) {
        if (round.current !== mine) return;
        setOpen(true);
        setFailures((prev) => [...prev, { ...img, message: (e as Error).message }]);
      }
      setParsing((p) => p && { ...p, done: p.done + 1 });
    });
    if (round.current !== mine) return;
    busy.current = false;
    setParsing(null);
  }, []);

  const reset = useCallback(() => {
    round.current++;
    busy.current = false;
    setOpen(false);
    setItems([]);
    setFailures([]);
    setParsing(null);
    setImages((prev) => {
      prev.forEach((i) => URL.revokeObjectURL(i.url));
      return [];
    });
  }, []);

  const add = useCallback(
    (files: File[]) => {
      if (!files.length || busy.current) return;
      const list = files.map((file) => ({
        image: nextImage.current++,
        name: file.name,
        file,
        url: URL.createObjectURL(file),
      }));
      setImages((prev) => [...prev, ...list]);
      if (list.length > 1) setOpen(true);
      void read(list, list.length === 1);
    },
    [read]
  );

  const retry = (f: ReceiptFailure) => {
    if (busy.current) return;
    setFailures((prev) => prev.filter((x) => x.image !== f.image));
    void read([f], !items.length && failures.length === 1);
  };

  // Everything taken care of: nothing left to show.
  const empty = !items.length && !failures.length && !parsing && !saving;
  useEffect(() => {
    if (open && empty) reset();
  }, [open, empty, reset]);

  const save = async () => {
    const chosen = rows.filter((r) => r.selected);
    if (!chosen.length || busy.current) return;
    busy.current = true;
    setSaving({ done: 0, total: chosen.length });
    const saved = await saveItems(
      chosen.map((r) => r.item),
      (item) => api.post("/api/bets", createPayload(item.prefill.form, item.prefill)),
      (fn) => {
        setItems(fn);
        setSaving((p) => p && { ...p, done: p.done + 1 });
      }
    );
    busy.current = false;
    setSaving(null);
    const failed = chosen.length - saved;
    if (saved) toast({ title: `${saved} spel loggade`, detail: failed ? `${failed} kunde inte sparas` : undefined, tone: failed ? "info" : "pos" });
    onSaved();
  };

  return {
    open,
    rows,
    failures,
    images,
    parsing,
    saving,
    form,
    add,
    retry,
    save,
    reset,
    answer: (id: number, field: AskField, value: string) => setItems((prev) => answer(prev, id, field, value)),
    toggle: (id: number, on: boolean) =>
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, override: on } : it))),
    openForm: (row: BatchRow) =>
      setForm({
        id: row.item.id,
        prefill:
          row.kind === "dupe" && !row.item.prefill.duplicate
            ? { ...row.item.prefill, duplicate: { betId: "", event: row.item.prefill.form.event, selection: row.item.prefill.form.selection } }
            : row.item.prefill,
      }),
    /** The form saved its bet: take the row away. */
    formSaved: () => {
      const id = form?.id;
      if (id != null) setItems((prev) => markSaved(prev, id));
    },
    closeForm: () => {
      setForm(null);
      if (form?.id == null) reset();
    },
  };
}

export type ReceiptBatchState = ReturnType<typeof useReceiptBatch>;
