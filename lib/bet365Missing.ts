// Kuponger som Bet365-importen tappade för att den inte kände igen speltypen, och
// raderna som fick deras ben påklistrade. Bara läsning; används av
// scripts/bet365MissingSlips.ts.

import { slipToRecord, type Row, type Slip } from "./bet365";

/** Typerna importen kände till när felet fanns. Alla andra kuponger tappades. */
const OLD_TYPES = new Set(["Singlar", "Dubblar", "Tripplar", "Fyrlingar", "Femlingar", "Sexlingar", "Sjulingar", "Åttlingar"]);
const FIELDS = ["odds", "betType", "marketCategory", "marketScope", "market", "sport", "league", "eventKind", "outcome", "profitUnits"] as const;
const DAY_MS = 864e5;

export interface StoredBet {
  id: string;
  importRef: string | null;
  notes: string | null;
  bookmaker: string | null;
  placedAt: Date;
  stakeUnits: number;
  legs: string | null;
  odds: number;
  betType: string;
  marketCategory: string | null;
  marketScope: string | null;
  market: string | null;
  sport: string | null;
  league: string | null;
  eventKind: string | null;
  outcome: string;
  profitUnits: number | null;
}
export interface Missing<T> {
  slip: Slip;
  lookalikes: T[]; // spel utan kupongreferens med samma insats inom ett dygn: kan vara samma spel
}
export interface Glued<T> {
  bet: T;
  slip: Slip;
  extraLegs: number;
  asImported: boolean; // benen i databasen är exakt de importen skrev
  changes: { field: string; from: unknown; to: unknown }[];
}
export interface MissingPlan<T> {
  missing: Missing<T>[];
  otherMissing: Slip[]; // känd typ men inte i databasen, t.ex. borttagna dubbletter
  glued: Glued<T>[];
}

/** Kupongerna måste ligga i utdragets ordning: benen hamnade på kupongen före. */
export function planMissing<T extends StoredBet>(slips: Slip[], bets: T[]): MissingPlan<T> {
  const byRef = new Map(bets.map((b) => [b.importRef ?? b.notes, b]));
  const refs = new Set(slips.map((s) => s.ref));
  const noRef = bets.filter((b) => b.bookmaker === "Bet365" && !refs.has(b.importRef ?? b.notes ?? ""));
  const plan: MissingPlan<T> = { missing: [], otherMissing: [], glued: [] };

  slips.forEach((slip, i) => {
    const bet = byRef.get(slip.ref);
    if (!OLD_TYPES.has(slip.type)) {
      if (bet) return;
      const { placedAt, stakeUnits } = slipToRecord(slip).data as { placedAt: Date; stakeUnits: number };
      const lookalikes = noRef.filter(
        (b) => Math.abs(b.stakeUnits - stakeUnits) < 0.005 && Math.abs(+b.placedAt - +placedAt) <= DAY_MS
      );
      plan.missing.push({ slip, lookalikes });
      return;
    }
    if (!bet) return void plan.otherMissing.push(slip);

    const extra: Slip["legs"] = [];
    for (let k = i + 1; k < slips.length && !OLD_TYPES.has(slips[k].type); k++) extra.push(...slips[k].legs);
    if (!extra.length || bet.legs === JSON.stringify(slip.legs)) return;
    const wrong = { ...slip, legs: [...slip.legs, ...extra] };
    const before = slipToRecord(wrong).data;
    const after = slipToRecord(slip).data;
    plan.glued.push({
      bet,
      slip,
      extraLegs: extra.length,
      asImported: bet.legs === JSON.stringify(wrong.legs),
      // Bara fält som de påklistrade benen påverkade; annat kan ha rättats för hand.
      changes: FIELDS.filter((f) => before[f] !== after[f] && bet[f] !== after[f]).map((f) => ({
        field: f,
        from: bet[f],
        to: after[f],
      })),
    });
  });
  return plan;
}

/** Summorna i utdragets huvud. Bonusfinansierade spel ingår inte där, men i listan. */
export function statementTotals(rows: Row[]): { stakeKr: number | null; payoutKr: number | null } {
  const read = (label: string) => {
    const cells = rows.find((r) => r.cells[0]?.str.trim() === label && r.cells.length > 1)?.cells;
    const n = parseFloat((cells?.[1].str ?? "").replace(/[^\d,-]/g, "").replace(",", "."));
    return Number.isNaN(n) ? null : n;
  };
  return { stakeKr: read("Insatser"), payoutKr: read("Utbetalningar") };
}
