// Several receipts at once: what the vision step read, one row per bet, and
// which rows may be saved. Pure functions; the state lives in useReceiptBatch.
//
// Nothing is saved on a guess: a missing book, price or stake must be answered,
// a doubtful reading must be ticked by hand, and a bet that already exists is
// left out until someone says otherwise.

import { betslipPrefill, type BetslipPrefill } from "./betslipPrefill";
import type { ParsedBetWithDupe } from "./betslipExtract";
import { betDay } from "./betDays";
import { accaOdds } from "./betting";
import { countOnEvent, openEventCounts } from "./disciplineRules";

export type BatchField = "bookmaker" | "sport" | "odds" | "stakeUnits" | "event" | "selection";
/** The fields that can be answered on the row; the rest need the form. */
export type AskField = "bookmaker" | "sport" | "odds" | "stakeUnits";
const ASK_FIELDS: AskField[] = ["bookmaker", "sport", "odds", "stakeUnits"];

const MISSING_LABEL: Record<BatchField, string> = {
  bookmaker: "Bolag saknas",
  sport: "Sport saknas",
  odds: "Odds saknas",
  stakeUnits: "Insats saknas",
  event: "Match saknas",
  selection: "Spel saknas",
};

export interface BatchItem {
  id: number;
  /** Which screenshot it came from. */
  image: number;
  prefill: BetslipPrefill;
  /** What the receipt didn't show. Fixed, so a field stays put while typing. */
  asked: AskField[];
  /** Readings that don't add up: must be ticked by hand. */
  doubts: string[];
  /** Worth seeing, but no obstacle. */
  notes: string[];
  /** The user's own tick; null = follow the status. */
  override: boolean | null;
  /** Why the last attempt to save failed. */
  error: string | null;
}

/** The part of a logged bet that is compared with. */
export interface LoggedBet {
  event: string;
  selection: string;
  odds: number;
  stakeUnits: number;
  bookmaker: string | null;
  eventAt: string | null;
  placedAt: string;
  outcome: string;
}

export interface BatchRow {
  item: BatchItem;
  kind: "ready" | "needs" | "dupe";
  missing: BatchField[];
  reasons: string[];
  notes: string[];
  canSave: boolean;
  selected: boolean;
}

function doubtsFor(p: ParsedBetWithDupe): string[] {
  if (p.betType === "single") return [];
  const legs = p.legs ?? [];
  if (legs.length < 2) return ["Ben saknas"];
  // Legs in a bet builder are correlated and a boost is on top, so only a plain
  // accumulator has a price that must equal the product of its legs.
  if (p.betType !== "accumulator" || p.boosted || !p.odds) return [];
  const odds = legs.map((l) => l.odds);
  if (odds.some((o) => !(o > 1))) return [];
  return Math.abs(accaOdds(odds) / p.odds - 1) > 0.05 ? ["Odds stämmer inte med benen"] : [];
}

function missingIn(form: BetslipPrefill["form"]): BatchField[] {
  const out: BatchField[] = [];
  if (!form.bookmaker) out.push("bookmaker");
  // Left out, the server reads every "A vs B" as MMA.
  if (!form.sport) out.push("sport");
  if (!(Number(form.odds) >= 1.01)) out.push("odds");
  if (!(Number(form.stakeUnits) > 0)) out.push("stakeUnits");
  if (!form.event.trim()) out.push("event");
  if (!form.selection.trim()) out.push("selection");
  return out;
}

/** The bets of one screenshot as rows. Ids follow image, then place in it. */
export function batchItems(
  bets: ParsedBetWithDupe[],
  opts: { image: number; unitValue: number }
): BatchItem[] {
  return bets.map((p, i) => {
    const prefill = betslipPrefill(p, { unitValue: opts.unitValue });
    const missing = missingIn(prefill.form);
    const notes: string[] = [];
    if (!p.eventAt) notes.push("Datum saknas på kvittot");
    return {
      id: opts.image * 1000 + i,
      image: opts.image,
      prefill,
      asked: ASK_FIELDS.filter((f) => missing.includes(f)),
      doubts: doubtsFor(p),
      notes,
      override: null,
      error: null,
    };
  });
}

const contentKey = (day: string, event: string, selection: string, odds: number, stake: number, book: string) =>
  [day, event, selection, odds, stake, book].map((v) => String(v).toLowerCase().replace(/\s+/g, " ").trim()).join("|");

const itemKey = ({ prefill: { form } }: BatchItem) =>
  contentKey(form.eventAt, form.event, form.selection, Number(form.odds), Number(form.stakeUnits), form.bookmaker);

/** The same bet photographed twice. Two bets in one image are never the same. */
function sameBet(a: BatchItem, b: BatchItem): boolean {
  if (a.image === b.image) return false;
  const [ra, rb] = [a.prefill.importRef, b.prefill.importRef];
  return ra && rb ? ra === rb : itemKey(a) === itemKey(b);
}

/** Status for every row, against the log and against the rows before it. */
export function resolveBatch(items: BatchItem[], bets: LoggedBet[]): BatchRow[] {
  if (!items.length) return [];
  const logged = new Set(
    bets.map((b) => contentKey(betDay(b), b.event, b.selection, b.odds, b.stakeUnits, b.bookmaker ?? ""))
  );
  const open = openEventCounts(bets);
  return items.map((item, i) => {
    const missing = missingIn(item.prefill.form);
    const dupe = item.prefill.duplicate
      ? "Finns redan"
      : logged.has(itemKey(item))
        ? "Finns redan"
        : items.slice(0, i).some((other) => sameBet(other, item))
          ? "Samma spel i en annan bild"
          : null;
    const reasons = [...(dupe ? [dupe] : []), ...missing.map((f) => MISSING_LABEL[f]), ...item.doubts];
    const kind = dupe ? "dupe" : reasons.length ? "needs" : "ready";
    const canSave = missing.length === 0;
    const onMatch = countOnEvent(item.prefill.form.event, open)?.bets ?? 0;
    return {
      item,
      kind,
      missing,
      reasons,
      notes: onMatch >= 2 ? [...item.notes, `${onMatch} öppna på matchen`] : item.notes,
      canSave,
      selected: canSave && (item.override ?? kind === "ready"),
    };
  });
}

/** An answer typed on the row. */
export function answer(items: BatchItem[], id: number, field: AskField, value: string): BatchItem[] {
  const clean = field === "bookmaker" || field === "sport" ? value : value.replace(",", ".").trim();
  return items.map((it) =>
    it.id === id ? { ...it, prefill: { ...it.prefill, form: { ...it.prefill.form, [field]: clean } } } : it
  );
}

/** Takes a saved row away, and marks its twin in another image as logged. */
export function markSaved(items: BatchItem[], id: number): BatchItem[] {
  const saved = items.find((it) => it.id === id);
  if (!saved) return items;
  const { event, selection } = saved.prefill.form;
  return items
    .filter((it) => it.id !== id)
    .map((it) =>
      sameBet(saved, it)
        ? { ...it, prefill: { ...it.prefill, duplicate: { betId: "", event, selection } } }
        : it
    );
}

/** Runs `work` over the list with at most `limit` going at once. */
export async function runPool<T>(list: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < list.length) await work(list[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
}
