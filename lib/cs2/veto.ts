// Vilka kartor spelas? Ur lagens pick/ban-historik och vetots ordning.
//
// Varje steg väljer laget en karta bland de kvarvarande med sannolikhet
// proportionell mot hur ofta det gjort samma val tidigare (tidsviktat, med
// en liten pseudoräkning så att aldrig sett ≠ omöjligt). Alla vägar genom
// vetot räknas igenom exakt — sju kartor ger några tusen vägar, inget mer.
//
// Vilket lag som börjar vetot (oftast högst seedat) är okänt före matchen,
// så båda ordningarna vägs lika om inget annat anges.

import type { SeriesFormat } from "./types";

export interface VetoHistoryRow {
  teamId: number | null;
  action: string;
  mapName: string;
  at: Date;
  /** Radens vikt (standard 1). Pseudoveto ur spelade kartor väger 0,5. */
  w?: number;
}

/**
 * Pseudoveto för en match utan HLTV-veto (molninläsningen ger inget veto):
 * de valda kartorna (bo3: karta 1–2, bo5: 1–4) som pick och de ospelade
 * kartorna i poolen som ban, med vikt 0,5 för båda lagen eftersom vi inte vet
 * vem som valde vad. Mätt 2026-12-06 på 2 074 matcher: behåller ~90 % av
 * vetohistorikens värde för karta 1 och ~65 % per karta.
 */
export function pseudoVetoRows(m: { format: string; team1Id: number; team2Id: number; at: Date; played: string[]; pool: string[] }): VetoHistoryRow[] {
  const picks = m.played.slice(0, m.format === "bo3" ? 2 : m.format === "bo5" ? 4 : 0);
  const bans = m.pool.filter((p) => !m.played.includes(p));
  const out: VetoHistoryRow[] = [];
  for (const teamId of [m.team1Id, m.team2Id]) {
    for (const mapName of picks) out.push({ teamId, action: "pick", mapName, at: m.at, w: 0.5 });
    for (const mapName of bans) out.push({ teamId, action: "ban", mapName, at: m.at, w: 0.5 });
  }
  return out;
}

export interface TeamVetoProfile {
  ban: Record<string, number>;
  pick: Record<string, number>;
  /** Viktat antal veton bakom profilen. */
  weight: number;
}

export function vetoProfile(rows: VetoHistoryRow[], teamId: number, pool: string[], now = new Date(), halfLifeDays = 90): TeamVetoProfile {
  const ban: Record<string, number> = {};
  const pick: Record<string, number> = {};
  let weight = 0;
  for (const m of pool) {
    ban[m] = 0;
    pick[m] = 0;
  }
  for (const r of rows) {
    if (r.teamId !== teamId || !pool.includes(r.mapName)) continue;
    const w = (r.w ?? 1) * Math.pow(0.5, Math.max(0, now.getTime() - r.at.getTime()) / 86_400_000 / halfLifeDays);
    if (r.action === "ban") ban[r.mapName] += w;
    else if (r.action === "pick") pick[r.mapName] += w;
    else continue;
    weight += w;
  }
  return { ban, pick, weight };
}

export type VetoStep = { team: "X" | "Y"; action: "ban" | "pick" } | { team: null; action: "decider" };

/**
 * Vetoordningen för ett format och en pool. X börjar. Standard för sju
 * kartor: BO1 = sex ban + decider, BO3 = ban ban pick pick ban ban + decider,
 * BO5 = ban ban pick pick pick pick + decider. Andra poolstorlekar fyller ut
 * med alternerande ban före decidern.
 */
export function vetoSequence(format: SeriesFormat, poolSize: number): VetoStep[] {
  const picks = format === "bo1" ? 0 : format === "bo3" ? 2 : 4;
  const steps: VetoStep[] = [];
  let remaining = poolSize;
  let turn: "X" | "Y" = "X";
  const push = (action: "ban" | "pick") => {
    steps.push({ team: turn, action });
    turn = turn === "X" ? "Y" : "X";
    remaining--;
  };
  // Två inledande ban.
  for (let i = 0; i < 2 && remaining > 1; i++) push("ban");
  for (let i = 0; i < picks && remaining > 1; i++) push("pick");
  while (remaining > 1) push("ban");
  steps.push({ team: null, action: "decider" });
  return steps;
}

export interface VetoPath {
  /** Spelade kartor i ordning (pick 1, pick 2, …, decider). */
  maps: string[];
  p: number;
}

export interface VetoDistribution {
  paths: VetoPath[];
  /** Per karta: P(karta n = m) och P(m spelas alls, givet att serien går dit). */
  marginal: Record<string, { p1: number; p2: number; p3: number; p4: number; p5: number }>;
  pool: string[];
}

const ALPHA = 0.5;

function choiceProbs(profile: TeamVetoProfile, action: "ban" | "pick", remaining: string[]): number[] {
  const raw = remaining.map((m) => {
    if (action === "ban") return (profile.ban[m] ?? 0) + ALPHA;
    // Ett lag väljer sällan en karta det brukar banna.
    const banShare = profile.weight > 0 ? (profile.ban[m] ?? 0) / profile.weight : 0;
    return ((profile.pick[m] ?? 0) + ALPHA) * Math.max(0.05, 1 - 2 * banShare);
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((x) => x / sum);
}

export function vetoDistribution(
  format: SeriesFormat,
  pool: string[],
  profA: TeamVetoProfile,
  profB: TeamVetoProfile,
  /** Sannolikheten att A börjar vetot. */
  pAFirst = 0.5
): VetoDistribution {
  const steps = vetoSequence(format, pool.length);
  const agg = new Map<string, number>();

  const walk = (stepIdx: number, remaining: string[], played: string[], p: number, x: TeamVetoProfile, y: TeamVetoProfile) => {
    if (p < 1e-9) return;
    const step = steps[stepIdx];
    if (!step) return;
    if (step.action === "decider") {
      const maps = remaining.length ? [...played, remaining[0]] : played;
      const key = maps.join(",");
      agg.set(key, (agg.get(key) ?? 0) + p);
      return;
    }
    const prof = step.team === "X" ? x : y;
    const probs = choiceProbs(prof, step.action, remaining);
    remaining.forEach((m, i) => {
      const rest = remaining.filter((r) => r !== m);
      walk(stepIdx + 1, rest, step.action === "pick" ? [...played, m] : played, p * probs[i], x, y);
    });
  };
  if (pAFirst > 0) walk(0, [...pool], [], pAFirst, profA, profB);
  if (pAFirst < 1) walk(0, [...pool], [], 1 - pAFirst, profB, profA);

  const paths: VetoPath[] = [...agg.entries()].map(([k, p]) => ({ maps: k.split(","), p }));
  const marginal: VetoDistribution["marginal"] = {};
  for (const m of pool) marginal[m] = { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 };
  for (const path of paths) {
    path.maps.forEach((m, i) => {
      const key = `p${i + 1}` as "p1";
      if (marginal[m] && i < 5) marginal[m][key] += path.p;
    });
  }
  return { paths, marginal, pool };
}

/** Ett redan genomfört veto: en enda väg med sannolikhet 1. */
export function knownVeto(maps: string[], pool: string[]): VetoDistribution {
  const marginal: VetoDistribution["marginal"] = {};
  for (const m of new Set([...pool, ...maps])) marginal[m] = { p1: 0, p2: 0, p3: 0, p4: 0, p5: 0 };
  maps.forEach((m, i) => {
    if (i < 5) marginal[m][`p${i + 1}` as "p1"] = 1;
  });
  return { paths: [{ maps, p: 1 }], marginal, pool };
}

/**
 * Delad serieform: standardavvikelse (logit-skala) för en förskjutning som är
 * gemensam för alla kartor i samma serie.
 *
 * Kartorna i en serie är inte oberoende givet modellens styrkor. Dagsformen
 * och felet i vår skattning av lagens styrka gäller alla kartor samtidigt, så
 * 2–0 blir vanligare än oberoende kartor ger. Mätt 2026-12-13 i walk-forward
 * på 3 470 bo3-serier (dec 2025–dec 2026): utan delad form sa modellen att
 * 47,4 % går till karta 3, utfallet var 42,5 % (topplag 48,6 mot 45,2 %, LAN
 * 47,5 mot 40,1 %, samma fel båda halvåren). Med 0,6 blir det 44,0 % (topplag
 * 45,0 %), log-loss för "karta 3 spelas" 0,6834 → 0,6790, och matchvinnaren
 * står still (0,6418 → 0,6416; topplag 0,6808 → 0,6794). På Unibets Ö/U 2,5
 * kartor (106 linjer) föll modellens log-loss 0,6830 → 0,6784.
 *
 * Kartans egen sannolikhet bevaras: logit skalas upp med
 * k = √(1 + π·sd²/8) innan formen läggs på, så att snittet över formen blir
 * kartans p igen (probit-approximationen, fel ~0,001).
 */
export const SERIES_FORM_SD = 0.6;

// Gauss–Hermite (fysikernas vikter), 5 punkter — samma som kartformen i mapModel.
const GH_X = [-2.0201828705, -0.9585724646, 0, 0.9585724646, 2.0201828705];
const GH_W = [0.0199532421, 0.3936193232, 0.9453087205, 0.3936193232, 0.0199532421];
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Kartans P(A vinner) i en serie där A har formen u, med kartans snitt bevarat. */
function withForm(q: number, k: number, u: number): number {
  if (q <= 0 || q >= 1) return q;
  return sigmoid(k * Math.log(q / (1 - q)) + u);
}

/** Viktade punkter för serieformen. sd ≤ 0 ger en enda punkt utan form. */
function formNodes(sd: number): { k: number; nodes: Array<{ w: number; u: number }> } {
  if (!(sd > 0)) return { k: 1, nodes: [{ w: 1, u: 0 }] };
  // Vikterna normeras till exakt 1, så att en säker karta ger en säker serie.
  const total = GH_W.reduce((a, w) => a + w, 0);
  return {
    k: Math.sqrt(1 + (Math.PI * sd * sd) / 8),
    nodes: GH_X.map((x, i) => ({ w: GH_W[i] / total, u: Math.SQRT2 * sd * x })),
  };
}

/** P(kartorna a och b delas 1–1, så att en avgörande karta spelas), med serieformen. */
export function pSplit(a: number, b: number, sd = SERIES_FORM_SD): number {
  const { k, nodes } = formNodes(sd);
  let p = 0;
  for (const { w, u } of nodes) {
    const qa = withForm(a, k, u);
    const qb = withForm(b, k, u);
    p += w * (qa * (1 - qb) + (1 - qa) * qb);
  }
  return p;
}

/**
 * Seriens utfall ur kartsannolikheterna längs varje vetoväg. `pMap(m)` är
 * P(A vinner kartan m). Returnerar P(A vinner), resultatfördelning och
 * P(karta 3/4/5 spelas). Kartorna hänger ihop genom serieformen
 * (SERIES_FORM_SD); `formSd = 0` ger oberoende kartor.
 */
export function seriesProbs(
  format: SeriesFormat,
  veto: VetoDistribution,
  pMap: (map: string) => number,
  formSd = SERIES_FORM_SD
): { pA: number; scores: Record<string, number>; pMapPlayed: number[] } {
  // En karta har ingen annan karta att hänga ihop med.
  const { k, nodes } = formNodes(format === "bo1" ? 0 : formSd);
  if (nodes.length === 1) return independentSeries(format, veto, pMap);
  const cache = new Map<string, number>();
  const base = (m: string) => {
    let q = cache.get(m);
    if (q === undefined) cache.set(m, (q = pMap(m)));
    return q;
  };
  const out = { pA: 0, scores: {} as Record<string, number>, pMapPlayed: [0, 0, 0, 0, 0] };
  for (const { w, u } of nodes) {
    const s = independentSeries(format, veto, (m) => withForm(base(m), k, u));
    out.pA += w * s.pA;
    for (const [key, p] of Object.entries(s.scores)) out.scores[key] = (out.scores[key] ?? 0) + w * p;
    s.pMapPlayed.forEach((p, i) => (out.pMapPlayed[i] += w * p));
  }
  return out;
}

/** Seriens utfall när kartorna är oberoende givet sina sannolikheter. */
function independentSeries(
  format: SeriesFormat,
  veto: VetoDistribution,
  pMap: (map: string) => number
): { pA: number; scores: Record<string, number>; pMapPlayed: number[] } {
  const need = format === "bo1" ? 1 : format === "bo3" ? 2 : 3;
  const scores: Record<string, number> = {};
  const pMapPlayed = [0, 0, 0, 0, 0];
  let pA = 0;
  for (const path of veto.paths) {
    // DP över kartorna i ordning: (vinster A, vinster B) → p.
    let states = new Map<string, number>([["0,0", 1]]);
    for (let i = 0; i < path.maps.length; i++) {
      const next = new Map<string, number>();
      const q = pMap(path.maps[i]);
      for (const [key, p] of states) {
        const [a, b] = key.split(",").map(Number);
        if (a === need || b === need) {
          next.set(key, (next.get(key) ?? 0) + p);
          continue;
        }
        pMapPlayed[i] += p * path.p;
        next.set(`${a + 1},${b}`, (next.get(`${a + 1},${b}`) ?? 0) + p * q);
        next.set(`${a},${b + 1}`, (next.get(`${a},${b + 1}`) ?? 0) + p * (1 - q));
      }
      states = next;
    }
    for (const [key, p] of states) {
      scores[key] = (scores[key] ?? 0) + p * path.p;
      const [a] = key.split(",").map(Number);
      if (a === need) pA += p * path.p;
    }
  }
  return { pA, scores, pMapPlayed };
}
