// Importerade Bet365-kombinationer vars odds blev fel när byggen räknades en gång
// per rad: vilka de är, hur de rättas och hur det ångras. Används av
// scripts/comboOdds.ts.
//
// Bara odds ändras. applyOdds kontrollerar själv att inget annat på kontot rörts.

import type { PrismaClient } from "@prisma/client";
import { combinedOdds, effectiveOdds, slipOutcome, type Slip } from "./bet365";
import { oldOdds, planMissing, type StoredBet } from "./bet365Missing";

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

export interface OddsChange<T> {
  bet: T;
  slip: Slip;
  from: number;
  to: number;
  why: "bygge" | "utbetalning" | "okänt"; // varifrån det nya oddset kommer
}
export interface ComboOddsPlan<T> {
  changes: OddsChange<T>[];
  unchanged: number;
  edited: T[]; // oddset är inte det importen skrev: rörs inte
  glued: T[]; // ben från en annan kupong är påklistrade: rättas för sig
  open: T[]; // öppen i utdraget och okänt odds: utbetalningen står inte där
}

/** Kupongerna måste ligga i utdragets ordning, se planMissing. */
export function planComboOdds<T extends StoredBet>(slips: Slip[], bets: T[]): ComboOddsPlan<T> {
  const byRef = new Map(bets.map((b) => [b.importRef ?? b.notes, b]));
  const glued = new Set(planMissing(slips, bets).glued.map((g) => g.bet));
  const plan: ComboOddsPlan<T> = { changes: [], unchanged: 0, edited: [], glued: [], open: [] };
  for (const slip of slips) {
    const bet = byRef.get(slip.ref);
    if (!bet || slip.type === "Singlar") continue;
    const to = effectiveOdds(slip);
    const known = combinedOdds(slip) != null;
    if (glued.has(bet)) plan.glued.push(bet);
    else if (same(bet.odds, to)) plan.unchanged++;
    else if (!same(bet.odds, oldOdds(slip))) plan.edited.push(bet);
    else if (!known && slipOutcome(slip) === "pending") plan.open.push(bet);
    else {
      const why = known ? "bygge" : slip.payoutKr > slip.stakeKr ? "utbetalning" : "okänt";
      plan.changes.push({ bet, slip, from: bet.odds, to, why });
    }
  }
  return plan;
}

export interface PayoutCheck {
  won: number;
  known: number;
  hits: number; // utbetalning/insats är 1 % under till 10 % över oddset (vinstboost)
  low: number; // oddset är för lågt
  high: number; // oddset är för högt, eller spelet såldes i förtid
}

/** Facit: en vunnen kombination utan annullerade ben betalar insatsen gånger oddset. */
export function payoutCheck(slips: Slip[], oddsOf: (s: Slip) => number | null): PayoutCheck {
  const out: PayoutCheck = { won: 0, known: 0, hits: 0, low: 0, high: 0 };
  for (const s of slips) {
    if (s.type === "Singlar" || s.type === "Trixie") continue;
    if (!(s.payoutKr > s.stakeKr) || !s.legs.every((l) => l.outcome === "Vinnande")) continue;
    out.won++;
    const odds = oddsOf(s);
    if (odds == null) continue;
    out.known++;
    const ratio = s.payoutKr / s.stakeKr / odds;
    out[ratio < 0.99 ? "high" : ratio > 1.1 ? "low" : "hits"]++;
  }
  return out;
}

export interface OddsEdit {
  id: string;
  from: number;
  to: number;
}

/**
 * Bara byggen skrivs. Utan läsbart odds skulle förlusterna få platshållaren och
 * lämna oddsspannen medan vinsterna stannade, och då ser ROI bättre ut än den är.
 * Rader som ändrats från och med `untouchedSince` lämnas.
 */
export function writableOdds<T extends { id: string; updatedAt: Date }>(changes: OddsChange<T>[], untouchedSince?: Date): OddsEdit[] {
  return changes
    .filter((c) => c.why === "bygge" && (!untouchedSince || c.bet.updatedAt < untouchedSince))
    .map((c) => ({ id: c.bet.id, from: c.from, to: c.to }));
}

/** Tillbaka till de sparade värdena, utom för spel som ändrats efter rättningen. */
export function planOddsUndo(done: OddsEdit[], rows: { id: string; odds: number }[]): { edits: OddsEdit[]; skipped: string[] } {
  const now = new Map(rows.map((r) => [r.id, r.odds]));
  const intact = done.filter((e) => now.get(e.id) === e.to);
  return {
    edits: intact.map((e) => ({ id: e.id, from: e.to, to: e.from })),
    skipped: done.filter((e) => !intact.includes(e)).map((e) => e.id),
  };
}

export const oddsUndoFile = (user: string, edits: OddsEdit[]) =>
  JSON.stringify({ user, createdAt: new Date().toISOString(), edits }, null, 1);

export function readOddsUndoFile(text: string, user: string): OddsEdit[] {
  const file = JSON.parse(text) as { user?: string; edits?: OddsEdit[] };
  if (file.user !== user) throw new Error(`Filen hör till ett annat konto än ${user}.`);
  if (!Array.isArray(file.edits)) throw new Error("Filen saknar ändringar.");
  const isOdds = (n: unknown) => typeof n === "number" && n >= 1.01;
  for (const e of file.edits) {
    if (!e.id || Object.keys(e).sort().join() !== "from,id,to" || !isOdds(e.from) || !isOdds(e.to)) {
      throw new Error("Filen innehåller annat än odds.");
    }
  }
  return file.edits;
}

/**
 * Skriver allt eller inget. Varje rad måste fortfarande ha oddset planen utgick
 * från, och efteråt ska kontots odds och pengar vara de gamla plus planen.
 */
export async function applyOdds(prisma: PrismaClient, userId: string, edits: OddsEdit[]): Promise<number> {
  const to = new Map(edits.map((e) => [e.id, e.to]));
  return prisma.$transaction(
    async (tx) => {
      const load = () =>
        tx.bet.findMany({
          where: { userId },
          orderBy: { id: "asc" },
          select: { id: true, odds: true, stakeUnits: true, outcome: true, profitUnits: true, closingOdds: true },
        });
      const text = (rows: Awaited<ReturnType<typeof load>>) =>
        JSON.stringify(rows.map((b) => [b.id, b.odds, b.stakeUnits, b.outcome, b.profitUnits, b.closingOdds]));
      const expected = text((await load()).map((b) => ({ ...b, odds: to.get(b.id) ?? b.odds })));
      const groups = new Map<string, OddsEdit[]>();
      for (const e of edits) groups.set(`${e.from} ${e.to}`, [...(groups.get(`${e.from} ${e.to}`) ?? []), e]);
      let n = 0;
      for (const group of groups.values()) {
        const { count } = await tx.bet.updateMany({
          where: { id: { in: group.map((e) => e.id) }, userId, odds: group[0].from },
          data: { odds: group[0].to },
        });
        n += count;
      }
      if (n !== edits.length) throw new Error(`Bara ${n} av ${edits.length} rader matchade. Inget är skrivet.`);
      if (text(await load()) !== expected) throw new Error("Något annat än de valda oddsen ändrades. Inget är skrivet.");
      return n;
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 120_000 }
  );
}
