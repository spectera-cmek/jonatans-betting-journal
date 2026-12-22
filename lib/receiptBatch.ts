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
import { countOnEvent, eventKey, openEventCounts } from "./disciplineRules";

export type BatchField = AskField | "event" | "selection";
/** The fields that can be answered on the row; the rest need the form. */
export type AskField = "bookmaker" | "sport" | "eventAt" | "odds" | "stakeUnits";
const ASK_FIELDS: AskField[] = ["bookmaker", "sport", "eventAt", "odds", "stakeUnits"];

const MISSING_LABEL: Record<BatchField, string> = {
  bookmaker: "Bolag saknas",
  sport: "Sport saknas",
  eventAt: "Datum saknas",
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
  /** The match day: read from the receipt (or answered), the day the bet was
   *  placed, or nothing to go on, which leaves today as a suggestion. */
  day: "read" | "placed" | "guessed";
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
  // Left out, the bet is logged without a sport: "A vs B" doesn't tell.
  if (!form.sport) out.push("sport");
  if (!form.eventAt) out.push("eventAt");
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
    const day = p.eventAt ? "read" : p.placedAt ? "placed" : "guessed";
    if (day === "placed") notes.push("Matchdatum saknas");
    return {
      id: opts.image * 1000 + i,
      image: opts.image,
      prefill,
      asked: ASK_FIELDS.filter((f) => missing.includes(f) || (f === "eventAt" && day === "guessed")),
      day,
      doubts: doubtsFor(p),
      notes,
      override: null,
      error: null,
    };
  });
}

/** Without a day when that isn't known: then the rest has to be enough. */
const contentKey = (day: string | null, event: string, selection: string, odds: number, stake: number, book: string) =>
  [day ?? "", event, selection, odds, stake, book].map((v) => String(v).toLowerCase().replace(/\s+/g, " ").trim()).join("|");

const itemKey = ({ prefill: { form } }: BatchItem, withDay: boolean) =>
  contentKey(withDay ? form.eventAt : null, form.event, form.selection, Number(form.odds), Number(form.stakeUnits), form.bookmaker);

/** The same bet photographed twice. Two bets in one image are never the same. */
function sameBet(a: BatchItem, b: BatchItem): boolean {
  if (a.image === b.image) return false;
  const [ra, rb] = [a.prefill.importRef, b.prefill.importRef];
  if (ra && rb) return ra === rb;
  const withDay = a.day === "read" && b.day === "read";
  return itemKey(a, withDay) === itemKey(b, withDay);
}

/** Status for every row, against the log and against the rows before it. */
export function resolveBatch(items: BatchItem[], bets: LoggedBet[]): BatchRow[] {
  if (!items.length) return [];
  const keys = (withDay: boolean) =>
    new Set(bets.map((b) => contentKey(withDay ? betDay(b) : null, b.event, b.selection, b.odds, b.stakeUnits, b.bookmaker ?? "")));
  const logged = { day: keys(true), anyDay: keys(false) };
  const isLogged = (it: BatchItem) =>
    it.day === "read" ? logged.day.has(itemKey(it, true)) : logged.anyDay.has(itemKey(it, false));
  const open = openEventCounts(bets);
  const rows = items.map((item, i): BatchRow => {
    const missing = missingIn(item.prefill.form);
    const dupe = item.prefill.duplicate
      ? "Finns redan"
      : isLogged(item)
        ? "Finns redan"
        : items.slice(0, i).some((other) => sameBet(other, item))
          ? "Samma spel i en annan bild"
          : null;
    const reasons = [
      ...(dupe ? [dupe] : []),
      ...missing.map((f) => MISSING_LABEL[f]),
      ...(item.day === "guessed" && item.prefill.form.eventAt ? ["Rätt datum?"] : []),
      ...item.doubts,
    ];
    const kind = dupe ? "dupe" : reasons.length ? "needs" : "ready";
    const canSave = missing.length === 0;
    return {
      item,
      kind,
      missing,
      reasons,
      notes: item.notes,
      canSave,
      selected: canSave && (item.override ?? kind === "ready"),
    };
  });
  // Concentration: open bets in the log plus the other new ones in this list.
  return rows.map((row) => {
    const { event } = row.item.prefill.form;
    const key = eventKey(event);
    const others =
      (countOnEvent(event, open)?.bets ?? 0) +
      rows.filter((r) => r !== row && r.kind !== "dupe" && key && eventKey(r.item.prefill.form.event) === key).length;
    return others >= 2 ? { ...row, notes: [...row.notes, `${others} andra på matchen`] } : row;
  });
}

/** An answer typed on the row. */
export function answer(items: BatchItem[], id: number, field: AskField, value: string): BatchItem[] {
  const clean = field === "odds" || field === "stakeUnits" ? value.replace(",", ".").trim() : value;
  return items.map((it) =>
    it.id === id
      ? {
          ...it,
          day: field === "eventAt" && clean ? "read" : it.day,
          prefill: { ...it.prefill, form: { ...it.prefill.form, [field]: clean } },
        }
      : it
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

/** The reason stays on the row, and a tick against a warning has to be renewed. */
export const markFailed = (items: BatchItem[], id: number, error: string): BatchItem[] =>
  items.map((it) => (it.id === id ? { ...it, error, override: null } : it));

/** Saves one at a time, so the log keeps the order of the list and a failure
 *  stays with its row. */
export async function saveItems(
  chosen: BatchItem[],
  post: (item: BatchItem) => Promise<unknown>,
  update: (fn: (items: BatchItem[]) => BatchItem[]) => void
): Promise<number> {
  let saved = 0;
  for (const item of chosen) {
    try {
      await post(item);
      saved++;
      update((list) => markSaved(list, item.id));
    } catch (e) {
      // fetch throws TypeError when no answer came: the bet may well be saved,
      // and saveId makes another try safe.
      const why = e instanceof TypeError ? "Inget svar, försök igen" : `Inte sparad: ${(e as Error).message}`;
      update((list) => markFailed(list, item.id, why));
    }
  }
  return saved;
}

/** Runs `work` over the list with at most `limit` going at once. */
export async function runPool<T>(list: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < list.length) await work(list[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
}
