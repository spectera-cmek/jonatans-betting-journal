// Kuponger som Bet365-importen tappade för att den inte kände igen speltypen, och
// raderna som fick deras ben påklistrade: vad som saknas, hur det skrivs och hur
// det ångras. Används av scripts/bet365MissingSlips.ts.
//
// Den vanliga importen duger inte här: den lägger också tillbaka kuponger som har
// tagits bort med flit, och den rör aldrig benen på en rad som redan finns.

import type { PrismaClient } from "@prisma/client";
import { effectiveOdds, MAX_ODDS, slipToRecord, type Leg, type Row, type Slip } from "./bet365";
import { BET_BUILDER_TAGS } from "./betTaxonomy";

/** Typerna importen kände till när felet fanns. Alla andra kuponger tappades. */
const OLD_TYPES = new Set(["Singlar", "Dubblar", "Tripplar", "Fyrlingar", "Femlingar", "Sexlingar", "Sjulingar", "Åttlingar"]);
const TAGS = ["betType", "marketCategory", "marketScope"] as const;
const FIELDS = [...TAGS, "selection", "odds", "market", "sport", "league", "eventKind", "outcome", "profitUnits"] as const;
const DAY_MS = 864e5;

export interface StoredBet {
  id: string;
  importRef: string | null;
  notes: string | null;
  bookmaker: string | null;
  placedAt: Date;
  stakeUnits: number;
  legs: string | null;
  selection: string;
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
  asImported: boolean; // raden är inte ändrad för hand sedan importen
  changes: { field: string; from: unknown; to: unknown }[];
}
export interface MissingPlan<T> {
  missing: Missing<T>[];
  otherMissing: Slip[]; // känd typ men inte i databasen, t.ex. borttagna dubbletter
  glued: Glued<T>[];
}

/** Oddset som importen skrev innan byggen och avklippta odds räknades rätt:
 *  produkten av alla rader med ett läst odds. */
export function oldOdds(s: Slip): number {
  const odds = s.legs.flatMap((l) => l.odds ?? []);
  if (s.type === "Singlar" || !odds.length) return effectiveOdds(s);
  return Math.min(Number(odds.reduce((a, o) => a * o, 1).toFixed(2)), MAX_ODDS);
}

/** Som importen, men en kombination har alltid marknaden Kombination. */
function recordOf(slip: Slip): Record<string, unknown> {
  const { data } = slipToRecord(slip);
  const { marketCategory, marketScope } = BET_BUILDER_TAGS;
  return data.betType === "accumulator" ? { ...data, marketCategory, marketScope } : data;
}

function parseLegs(raw: string | null): Leg[] {
  try {
    const legs: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(legs) ? legs : [];
  } catch {
    return [];
  }
}

/** Kupongens egna ben följda av exakt de påklistrades text. Hur texten är delad i
 *  ben får skilja: den gamla parsern slog ihop ett "Placerat" ben med det före. */
function isImportedLegs(stored: Leg[], own: Leg[], extra: Leg[]): boolean {
  const text = (legs: Leg[]) => JSON.stringify([legs.map((l) => l.selection).join(" "), legs.map((l) => l.event).join(" ")]);
  return (
    stored.length > own.length &&
    JSON.stringify(stored.slice(0, own.length)) === JSON.stringify(own) &&
    text(stored.slice(own.length)) === text(extra)
  );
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

    const extra: Leg[] = [];
    for (let k = i + 1; k < slips.length && !OLD_TYPES.has(slips[k].type); k++) extra.push(...slips[k].legs);
    if (!extra.length || bet.legs === JSON.stringify(slip.legs)) return;
    const legs = parseLegs(bet.legs);
    const wrong = { ...slip, legs };
    const before: Record<string, unknown> = { ...recordOf(wrong), odds: oldOdds(wrong) }; // det importen skrev utifrån de benen
    const after = recordOf(slip);
    const affected = FIELDS.filter((f) => before[f] !== after[f]);
    plan.glued.push({
      bet,
      slip,
      extraLegs: extra.length,
      // Märkningen får skilja: den har räknats om i senare rättningar.
      asImported:
        isImportedLegs(legs, slip.legs, extra) &&
        affected.every((f) => bet[f] === before[f] || bet[f] === after[f] || (TAGS as readonly string[]).includes(f)),
      changes: affected.filter((f) => bet[f] !== after[f]).map((f) => ({ field: f, from: bet[f], to: after[f] })),
    });
  });
  return plan;
}

type Values = Record<string, unknown>;
export interface Repair {
  inserts: Values[];
  updates: { id: string; from: Values; to: Values }[];
}

export function buildRepair<T extends StoredBet>(plan: MissingPlan<T>): Repair {
  if (plan.missing.some((m) => m.lookalikes.length)) throw new Error("En tappad kupong är en möjlig dubblett av ett spel utan referens. Kontrollera den först.");
  if (plan.glued.some((g) => !g.asImported)) throw new Error("Rader med påklistrade ben är ändrade för hand sedan importen. Kontrollera dem först.");
  return {
    inserts: plan.missing.map((m) => recordOf(m.slip)),
    updates: plan.glued.map(({ bet, slip, changes }) => ({
      id: bet.id,
      from: { legs: bet.legs, ...Object.fromEntries(changes.map((c) => [c.field, c.from])) },
      to: { legs: JSON.stringify(slip.legs), ...Object.fromEntries(changes.map((c) => [c.field, c.to])) },
    })),
  };
}

export const repairFile = (user: string, repair: Repair) =>
  JSON.stringify({ user, createdAt: new Date().toISOString(), ...repair }, null, 1);

export function readRepairFile(text: string, user: string): Repair {
  const file = JSON.parse(text) as Partial<Repair> & { user?: string };
  if (file.user !== user) throw new Error(`Filen hör till ett annat konto än ${user}.`);
  if (!Array.isArray(file.inserts) || !Array.isArray(file.updates)) throw new Error("Filen saknar ändringar.");
  return { inserts: file.inserts, updates: file.updates };
}

const MONEY = ["odds", "stakeUnits", "outcome", "profitUnits", "closingOdds"] as const;
const money = (b: Values) => JSON.stringify(MONEY.map((k) => b[k] ?? null));
const TX = { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 120_000 } as const;
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
const select = { id: true, importRef: true, notes: true, legs: true, odds: true, stakeUnits: true, outcome: true, profitUnits: true, closingOdds: true };
const load = async (tx: Tx, userId: string): Promise<Values[]> => tx.bet.findMany({ where: { userId }, select });

async function update(tx: Tx, userId: string, updates: Repair["updates"]) {
  for (const u of updates) {
    const { count } = await tx.bet.updateMany({ where: { id: u.id, userId, ...u.from } as never, data: u.to as never });
    if (count !== 1) throw new Error("En rad har ändrats sedan planen gjordes. Inget är skrivet.");
  }
}

/** Kontots pengar ska vara exakt de gamla plus det som står i planen. */
async function verify(tx: Tx, userId: string, before: Values[], updates: Repair["updates"], added: Values[], removed: Set<unknown>) {
  const changed = new Map(updates.map((u) => [u.id, u.to]));
  const left = new Map(before.filter((b) => !removed.has(b.id)).map((b) => [b.id, money({ ...b, ...changed.get(b.id as string) })]));
  const fresh: string[] = [];
  for (const b of await load(tx, userId)) {
    if (!left.has(b.id)) fresh.push(`${b.importRef} ${money(b)}`);
    else if (left.get(b.id) !== money(b)) throw new Error("Odds, insats, utfall eller vinst ändrades på fel rad. Inget är skrivet.");
    left.delete(b.id);
  }
  const expected = added.map((a) => `${a.importRef} ${money(a)}`);
  if (left.size || fresh.sort().join() !== expected.sort().join()) throw new Error("Fel spel lades till eller försvann. Inget är skrivet.");
}

/** Skriver allt eller inget. */
export function applyRepair(prisma: PrismaClient, userId: string, { inserts, updates }: Repair): Promise<{ inserted: number; updated: number }> {
  return prisma.$transaction(async (tx) => {
    const before = await load(tx, userId);
    const refs = new Set(inserts.map((r) => r.importRef));
    if (before.some((b) => refs.has(b.importRef) || refs.has(b.notes))) throw new Error("En av kupongerna finns redan. Inget är skrivet.");
    await update(tx, userId, updates);
    await tx.bet.createMany({ data: inserts.map((r) => ({ ...r, userId })) as never });
    await verify(tx, userId, before, updates, inserts, new Set());
    return { inserted: inserts.length, updated: updates.length };
  }, TX);
}

/** Tillbaka till läget före applyRepair, om ingen av raderna har ändrats sedan dess. */
export function undoRepair(prisma: PrismaClient, userId: string, { inserts, updates }: Repair): Promise<{ removed: number; restored: number }> {
  return prisma.$transaction(async (tx) => {
    const before = await load(tx, userId);
    const ids = inserts.map((r) => {
      const hits = before.filter((b) => b.importRef === r.importRef);
      if (hits.length !== 1 || money(hits[0]) !== money(r) || hits[0].legs !== r.legs) throw new Error("En inlagd kupong har ändrats eller tagits bort. Inget är ångrat.");
      return hits[0].id as string;
    });
    const back = updates.map((u) => ({ id: u.id, from: u.to, to: u.from }));
    await update(tx, userId, back);
    await tx.bet.deleteMany({ where: { userId, id: { in: ids } } });
    await verify(tx, userId, before, back, [], new Set(ids));
    return { removed: ids.length, restored: back.length };
  }, TX);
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
