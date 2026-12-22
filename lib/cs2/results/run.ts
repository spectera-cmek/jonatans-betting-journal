// cs2:results — spelade CS2-matcher in i databasen från molnet.
//
//   1. Valves ranking (VRS) → bevakade lag, när en ny månadsfil finns.
//   2. a) Matcher i databasen som borde vara spelade → Liquipedia (HLTV:s id,
//         kontroll) → bo3.gg (scoreboards, rundor) via kartföljd + resultat.
//      b) bo3.gg:s spelade matcher för bevakade lag och "vid behov"-lag som
//         saknas i databasen → syntetiska id.
//   3. Historik för tunna motståndare (bo3.gg, 3 månader).
//   4. Trupper ur lagens senaste karta. 5. Facit.
// Se docs/superpowers/specs/2026-12-06-cs2-resultat-i-molnet-design.md.

import type { PrismaClient } from ".prisma/cs2-client";
import { LiquipediaRateLimitError, type LiquipediaClient } from "../liquipedia";
import { SKIPPED_EXIT } from "../../localJobs";
import { exactTeam, matchPlayer, matchTeam, sameVariant } from "../propsMatch";
import { normName } from "../demo/link";
import { settleProjections } from "../settle";
import type { Bo3Client, Bo3GameDetail, Bo3MatchDetail, Bo3MatchRow, Bo3PlayerStat } from "./bo3";
import { pairByMaps } from "./check";
import { getLinks, isSyntheticId, setLink, SYNTHETIC_ID_BASE, syntheticId } from "./ids";
import { mapRounds, parseWikitextMatches, type LpWikiMatch } from "./liquipedia";
import { planMatch, type CreatedPlayer, type CreatedTeam, type ResultPlan } from "./plan";
import { applyVrs, latestVrsFile, parseVrs, VRS_REPO } from "./vrs";
import { writePlan } from "./write";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TOP_N = 50;
const MAX_LP_MATCHES = 60;
const MAX_BO3_MATCHES = 40;
const MAX_BACKFILL = 20;

export interface ResultsDeps {
  bo3: Bo3Client;
  lp: LiquipediaClient;
  fetchText: (url: string) => Promise<string>;
}

export interface ResultsOptions {
  dryRun: boolean;
  compare: boolean;
  force: boolean;
  days: number;
  now: Date;
}

export interface ResultsSummary {
  matches: number;
  maps: number;
  liquipediaOnly: number;
  /** `stale`: matchen spelades för mer än ett dygn sedan. */
  skipped: Array<{ matchId: number; mapNumber: number; reason: string; stale?: boolean }>;
  newTeams: number;
  newPlayers: number;
  settled: number;
  backfilled: number;
  rankingApplied: string | null;
  bo3Calls: number;
  lpCalls: number;
  fatal: string | null;
  /** Liquipedia strypte (429): så många databasmatcher väntar till nästa körning. */
  rateLimited?: { message: string; waiting: number } | null;
  attemptedMaps: number;
  compareLine?: string;
}

export function summaryLine(s: ResultsSummary): string {
  if (s.fatal) return `FEL: ${s.fatal}`;
  if (s.compareLine) return s.compareLine;
  const base = `${s.matches} matcher, ${s.maps} kartor (${s.liquipediaOnly} utan spelare)`;
  const line = s.skipped.length ? `${base}, ${s.skipped.length} hoppade över: ${s.skipped[0].reason}` : base;
  return s.rateLimited ? `${line} · ${s.rateLimited.message}, ${s.rateLimited.waiting} matcher väntar till nästa körning` : line;
}

/** Så många matcher ska ha väntat över ett dygn innan källan räknas som trasig. */
const STALE_MATCHES_RED = 3;

/**
 * Körningens exit-kod. Enstaka kartor som väntar (bo3.gg fyller på rundorna
 * efteråt, ett lag går inte att känna igen) är normalt: 2026-12-15–22 gjorde de
 * 86 av 177 körningar röda och dolde riktiga fel.
 */
export function resultsExitCode(s: Pick<ResultsSummary, "fatal" | "skipped" | "attemptedMaps" | "rateLimited">): number {
  if (s.fatal) return 1;
  const stale = new Set(s.skipped.filter((k) => k.stale).map((k) => k.matchId)).size;
  if (stale >= STALE_MATCHES_RED && s.skipped.length > s.attemptedMaps / 2) return 1;
  // Liquipedia strypte: "hoppad" i SyncLog, ingen notis — nästa körning tar resten.
  return s.rateLimited ? SKIPPED_EXIT : 0;
}

// ---------------------------------------------------------------------------
// Spelare
// ---------------------------------------------------------------------------

export interface Bo3PlayerRef {
  side: 1 | 2;
  steamId: string;
  /** bo3.gg:s spelarnamn (kanoniskt), annars steam-namnet. */
  nickname: string;
  steamNickname: string;
  bo3PlayerId: number | null;
  steamProfileId: number;
  /** Spelarens nuvarande lag hos bo3.gg. */
  bo3TeamId: number | null;
}

export interface PlayerSources {
  /** bo3.gg-spelar-id → CS2-id (kopplingstabellen). */
  links: Map<string, number>;
  /** steam-id → CS2-id (Cs2SteamLink). */
  steam: Map<string, number>;
  /** Lagets kända spelare (trupp + senaste kartorna). */
  known: Record<1 | 2, Array<{ id: number; nickname: string }>>;
  /** Spelarna i lagets senaste karta. */
  lastFive: Record<1 | 2, number[]>;
}

const refKey = (p: Pick<Bo3PlayerRef, "side" | "steamId">) => `${p.side}:${p.steamId}`;

/**
 * bo3.gg-spelare → CS2-id: kopplingstabell → steam-id (en syntetisk spelare
 * viker för en riktig med samma namn i laget) → namn bland lagets
 * kända → uteslutning (en okänd kvar, en ledig i senaste femman, och bo3.gg
 * säger att spelaren tillhör laget) → nytt syntetiskt id.
 */
export function assignPlayers(players: Bo3PlayerRef[], src: PlayerSources, teamIds: Record<1 | 2, number>, bo3TeamIds: Record<1 | 2, number | null>): { ids: Map<string, number>; create: CreatedPlayer[] } {
  const ids = new Map<string, number>();
  const create: CreatedPlayer[] = [];
  for (const side of [1, 2] as const) {
    const mine = [...new Map(players.filter((p) => p.side === side).map((p) => [p.steamId, p])).values()];
    const used = new Set<number>();
    const unresolved: Bo3PlayerRef[] = [];
    for (const p of mine) {
      let id = (p.bo3PlayerId != null ? src.links.get(String(p.bo3PlayerId)) : undefined) ?? src.steam.get(p.steamId);
      if (id != null && isSyntheticId(id)) {
        // Spelaren skapades här innan HLTV hade lagets trupp. Finns samma namn
        // nu som riktig spelare i laget är det den som gäller.
        const names = new Set([p.nickname, p.steamNickname].map(normName).filter(Boolean));
        const real = src.known[side].filter((k) => !isSyntheticId(k.id) && !used.has(k.id) && names.has(normName(k.nickname)));
        if (real.length === 1) id = real[0].id;
      }
      if (id != null && used.has(id)) id = undefined;
      if (id == null) {
        const pool = src.known[side].filter((k) => !used.has(k.id));
        id = matchPlayer(p.nickname, pool) ?? matchPlayer(p.steamNickname, pool) ?? undefined;
      }
      if (id != null) {
        used.add(id);
        ids.set(refKey(p), id);
      } else unresolved.push(p);
    }
    const free = src.lastFive[side].filter((id) => !used.has(id));
    if (unresolved.length === 1 && free.length === 1 && bo3TeamIds[side] != null && unresolved[0].bo3TeamId === bo3TeamIds[side]) {
      ids.set(refKey(unresolved[0]), free[0]);
      unresolved.length = 0;
    }
    for (const p of unresolved) {
      const id = syntheticId(p.bo3PlayerId ?? 500_000_000 + p.steamProfileId);
      ids.set(refKey(p), id);
      create.push({ id, nickname: p.nickname, teamId: teamIds[side], steamId: p.steamId, bo3PlayerId: p.bo3PlayerId });
    }
  }
  return { ids, create };
}

/**
 * Vänder Liquipedias (eller bo3.gg:s) lagordning mot databasens när spelarna
 * inte avgör? cs2:fixtures skapar matcherna i Liquipedias ordning
 * (`pageFetchedAt` null); en HLTV-skapad match orienteras på namnen, och går
 * det inte blir svaret null — hellre ingen skrivning än omkastade resultat.
 */
export function fallbackSwap(m: { pageFetchedAt: Date | null; team1Name: string; team2Name: string }, names: [string, string]): boolean | null {
  if (m.pageFetchedAt == null) return false;
  const db = [
    { id: 1, name: m.team1Name },
    { id: 2, name: m.team2Name },
  ];
  const a = matchTeam(names[0], db);
  const b = matchTeam(names[1], db);
  if ((a === 1 && b !== 1) || (b === 2 && a !== 2)) return false;
  if ((a === 2 && b !== 2) || (b === 1 && a !== 1)) return true;
  return null;
}

type ExistingCand = { id: number; startAt: Date; team1Id: number | null; team2Id: number | null; team1Name: string; team2Name: string; status: string };

/**
 * Databasmatchen som en bo3.gg-match motsvarar: samma två lag (i någon
 * ordning), eller ett av lagen med id och motståndarens namn som liknar,
 * inom ±12 h. Hindrar att en match skrivs två gånger med olika id när bo3.gg
 * stavar ett lag annorlunda (då blir det laget syntetiskt här).
 */
export function findExisting(cands: ExistingCand[], t1: number, t2: number, names: [string, string], at: Date): ExistingCand | null {
  const near = cands.filter((c) => Math.abs(c.startAt.getTime() - at.getTime()) < 12 * HOUR);
  const exact = near.find((c) => (c.team1Id === t1 && c.team2Id === t2) || (c.team1Id === t2 && c.team2Id === t1));
  if (exact) return exact;
  // Strikt: samma lagnyckel, eller det ena namnet inuti det andra (minst 4 tecken).
  // matchTeam:s redigeringsavstånd gör korta namn lika ("ex" ≈ "e2").
  const similar = (name: string, other: string) => {
    if (!sameVariant(name, other)) return false;
    if (exactTeam(name, [{ id: 1, name: other }]) === 1) return true;
    const a = normName(name);
    const b = normName(other);
    return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
  };
  const loose = near.filter((c) => {
    if (c.team1Id === t1 || c.team2Id === t1) return similar(names[1], c.team1Id === t1 ? c.team2Name : c.team1Name);
    if (c.team1Id === t2 || c.team2Id === t2) return similar(names[0], c.team1Id === t2 ? c.team2Name : c.team1Name);
    return false;
  });
  return loose.length === 1 ? loose[0] : null;
}

/**
 * Kör HLTV-uppgiften fortfarande? HLTV-inläsningen stämplar varje matchsida
 * med `pageFetchedAt`. Så länge den gjort det senaste 36 h läser molnet bara
 * matcher med HLTV-id (väg a) — annars skulle samma match kunna skrivas av
 * båda, med olika id.
 */
export function hltvActive(lastPageFetchedAt: Date | null, now: Date): boolean {
  return lastPageFetchedAt != null && now.getTime() - lastPageFetchedAt.getTime() < 36 * HOUR;
}

/** Syntetiska matcher (bara bo3.gg) som HLTV sedan skrivit under sitt eget id. */
export function pickSuperseded(synthetic: ExistingCand[], real: ExistingCand[]): Array<{ syntheticId: number; realId: number }> {
  const out: Array<{ syntheticId: number; realId: number }> = [];
  for (const sm of synthetic) {
    if (sm.team1Id == null || sm.team2Id == null) continue;
    const hit = findExisting(real, sm.team1Id, sm.team2Id, [sm.team1Name, sm.team2Name], sm.startAt);
    if (hit) out.push({ syntheticId: sm.id, realId: hit.id });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hjälpare
// ---------------------------------------------------------------------------

type Games = Array<{ game: Bo3GameDetail; players: Bo3PlayerStat[] }>;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0];

function seriesScore(lp: LpWikiMatch): [number, number] {
  let a = 0,
    b = 0;
  for (const m of lp.maps) {
    const r = mapRounds(m);
    if (r && r.t1 > r.t2) a++;
    else if (r && r.t2 > r.t1) b++;
  }
  return [a, b];
}

function sameSeries(r: Bo3MatchRow, a: number, b: number): boolean {
  return (r.team1_score === a && r.team2_score === b) || (r.team1_score === b && r.team2_score === a);
}

async function loadGames(bo3: Bo3Client, d: Bo3MatchDetail): Promise<Games> {
  const played = [...d.games].filter((g) => g.winner_clan_score != null && g.loser_clan_score != null).sort((a, b) => a.number - b.number);
  const out: Games = [];
  for (const g of played) out.push({ game: await bo3.game(d.slug, g.map_name), players: await bo3.players(g.id) });
  return out;
}

/** Klannamn → bo3.gg-lag-id (majoriteten av spelarnas team_clan). */
function clanTeams(games: Games): Map<string, number> {
  const votes = new Map<string, Map<number, number>>();
  for (const g of games)
    for (const p of g.players) {
      const t = p.team_clan?.team_id;
      if (t == null) continue;
      const v = votes.get(p.clan_name) ?? new Map<number, number>();
      v.set(t, (v.get(t) ?? 0) + 1);
      votes.set(p.clan_name, v);
    }
  return new Map([...votes].map(([clan, v]) => [clan, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
}

interface MatchCtx {
  db: PrismaClient;
  deps: ResultsDeps;
  opts: ResultsOptions;
  log: (s: string) => void;
  s: ResultsSummary;
  teams: Array<{ id: number; name: string; tracked: boolean }>;
  touchedTeams: Set<number>;
  compare: CompareStats;
}

type NamedTeam = { id: number; name: string };

/**
 * Matchens lag-id om det kan vara rätt lag, annars null. Ett id sparat före
 * 2026-12-22 kan vara A-lagets fast matchen gäller juniorerna; null gör att
 * laget slås upp på nytt ur bo3.gg.
 */
export function trustedTeamId(id: number | null, name: string, teams: NamedTeam[]): number | null {
  const stored = id == null ? undefined : teams.find((t) => t.id === id);
  return stored && !sameVariant(stored.name, name) ? null : id;
}

/**
 * Som trustedTeamId, men går id:t inte att lita på provas matchens eget namn
 * före bo3.gg:s: där är "Spirit Academy" och "Spirit Academy Green" samma lag.
 */
export function matchTeamId(id: number | null, name: string, teams: NamedTeam[]): number | null {
  return trustedTeamId(id, name, teams) ?? exactTeam(name, teams);
}

/** CS2-lag för ett bo3.gg-lag: kopplingstabell → namn → nytt syntetiskt lag. */
async function resolveTeam(ctx: MatchCtx, bo3Team: { id: number; name: string; slug: string | null }, created: CreatedTeam[]): Promise<number> {
  const link = (await getLinks(ctx.db, "team", [String(bo3Team.id)])).get(String(bo3Team.id));
  if (link != null && trustedTeamId(link, bo3Team.name, ctx.teams) != null) return link;
  const byName = exactTeam(bo3Team.name, ctx.teams);
  if (byName != null) {
    if (!ctx.opts.dryRun && !ctx.opts.compare) await setLink(ctx.db, "team", String(bo3Team.id), byName);
    return byName;
  }
  const id = syntheticId(bo3Team.id);
  created.push({ id, name: bo3Team.name, slug: bo3Team.slug, bo3TeamId: bo3Team.id });
  ctx.teams.push({ id, name: bo3Team.name, tracked: false });
  return id;
}

/** Vilken klan är databasens team1? Spelarnas lag-historik → kopplingstabellen → null. */
async function team1ClanByHistory(ctx: MatchCtx, team1Id: number, team2Id: number, clans: [string, string], games: Games, clanTeam: Map<string, number>): Promise<string | null> {
  const steamByClan = new Map<string, Set<string>>();
  for (const g of games) for (const p of g.players) steamByClan.set(p.clan_name, (steamByClan.get(p.clan_name) ?? new Set()).add(p.steam_profile.steam_id_64));
  const allSteam = [...steamByClan.values()].flatMap((s) => [...s]);
  const links = await ctx.db.cs2SteamLink.findMany({ where: { steamId: { in: allSteam } }, select: { steamId: true, playerId: true } });
  const byPlayer = new Map(links.map((l) => [l.steamId, l.playerId]));
  const rows = await ctx.db.cs2PlayerMap.findMany({
    where: { playerId: { in: [...new Set(links.map((l) => l.playerId))] }, teamId: { in: [team1Id, team2Id] }, side: "all", map: { playedAt: { gte: new Date(ctx.opts.now.getTime() - 180 * DAY) } } },
    select: { playerId: true, teamId: true },
  });
  const teamsOf = new Map<number, Set<number>>();
  for (const r of rows) teamsOf.set(r.playerId, (teamsOf.get(r.playerId) ?? new Set()).add(r.teamId));
  const score = (clan: string) => {
    let v = 0;
    for (const steam of steamByClan.get(clan) ?? []) {
      const ts = teamsOf.get(byPlayer.get(steam) ?? -1);
      if (ts?.has(team1Id) && !ts.has(team2Id)) v++;
      if (ts?.has(team2Id) && !ts.has(team1Id)) v--;
    }
    return v;
  };
  const [x, y] = clans;
  const d = score(x) - score(y);
  if (d >= 3) return x;
  if (d <= -3) return y;
  const teamLinks = await getLinks(ctx.db, "team", [x, y].map((c) => String(clanTeam.get(c) ?? -1)));
  if (teamLinks.get(String(clanTeam.get(x))) === team1Id || teamLinks.get(String(clanTeam.get(y))) === team2Id) return x;
  if (teamLinks.get(String(clanTeam.get(y))) === team1Id || teamLinks.get(String(clanTeam.get(x))) === team2Id) return y;
  return null;
}

/** Spelar-id, nya spelare och kända spelare för en match. */
async function resolvePlayers(ctx: MatchCtx, teamIds: Record<1 | 2, number>, clans: Record<1 | 2, string>, games: Games, clanTeam: Map<string, number>) {
  const refs: Bo3PlayerRef[] = [];
  for (const g of games)
    for (const p of g.players) {
      const side = p.clan_name === clans[1] ? 1 : p.clan_name === clans[2] ? 2 : null;
      if (!side) continue;
      const sp = p.steam_profile;
      refs.push({ side, steamId: sp.steam_id_64, nickname: sp.player?.nickname ?? sp.nickname, steamNickname: sp.nickname, bo3PlayerId: sp.player?.id ?? sp.player_id ?? null, steamProfileId: sp.id, bo3TeamId: sp.player?.team_id ?? null });
    }
  const links = await getLinks(ctx.db, "player", refs.filter((r) => r.bo3PlayerId != null).map((r) => String(r.bo3PlayerId)));
  const steam = new Map((await ctx.db.cs2SteamLink.findMany({ where: { steamId: { in: refs.map((r) => r.steamId) } }, select: { steamId: true, playerId: true } })).map((l) => [l.steamId, l.playerId]));
  const known: Record<1 | 2, Array<{ id: number; nickname: string }>> = { 1: [], 2: [] };
  const lastFive: Record<1 | 2, number[]> = { 1: [], 2: [] };
  const knownSets = new Map<number, Set<number>>();
  for (const side of [1, 2] as const) {
    const teamId = teamIds[side];
    const roster = await ctx.db.cs2Player.findMany({ where: { teamId }, select: { id: true, nickname: true } });
    const recent = await ctx.db.cs2PlayerMap.findMany({ where: { teamId, side: "all" }, orderBy: { map: { playedAt: "desc" } }, take: 60, select: { playerId: true, nickname: true, mapId: true } });
    const map = new Map<number, string>();
    for (const r of [...roster.map((p) => ({ playerId: p.id, nickname: p.nickname })), ...recent]) if (!map.has(r.playerId)) map.set(r.playerId, r.nickname);
    known[side] = [...map].map(([id, nickname]) => ({ id, nickname }));
    lastFive[side] = recent.length ? recent.filter((r) => r.mapId === recent[0].mapId).map((r) => r.playerId) : [];
    knownSets.set(teamId, new Set(map.keys()));
  }
  const bo3TeamIds = { 1: clanTeam.get(clans[1]) ?? null, 2: clanTeam.get(clans[2]) ?? null };
  const { ids, create } = assignPlayers(refs, { links, steam, known, lastFive }, teamIds, bo3TeamIds);
  return { ids, create, known: knownSets };
}

// ---------------------------------------------------------------------------
// Jämförelse mot HLTV (--compare)
// ---------------------------------------------------------------------------

interface CompareStats {
  maps: number;
  players: number;
  kills: number;
  deaths: number;
  headshots: number;
  roundMaps: number;
  roundsSame: number;
  unmatchedPlayers: number;
}

async function compareInto(ctx: MatchCtx, plan: ResultPlan) {
  const c = ctx.compare;
  for (const mp of plan.maps) {
    if (mp.statsSource !== "bo3") continue;
    const dbMap = await ctx.db.cs2Map.findUnique({ where: { id: mp.id }, select: { roundHistory: true, playerStats: { where: { side: "all" }, select: { playerId: true, kills: true, deaths: true, headshots: true } } } });
    if (!dbMap || dbMap.playerStats.length === 0) continue;
    c.maps++;
    for (const p of mp.players) {
      const d = dbMap.playerStats.find((x) => x.playerId === p.playerId);
      if (!d) {
        c.unmatchedPlayers++;
        continue;
      }
      c.players++;
      if (d.kills === p.kills) c.kills++;
      if (d.deaths === p.deaths) c.deaths++;
      if (d.headshots === p.headshots) c.headshots++;
    }
    if (Array.isArray(dbMap.roundHistory) && mp.roundHistory) {
      c.roundMaps++;
      const a = dbMap.roundHistory as Array<{ winner: string; side: string }>;
      if (a.length === mp.roundHistory.length && a.every((r, i) => r.winner === mp.roundHistory![i].winner && r.side === mp.roundHistory![i].side)) c.roundsSame++;
    }
  }
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)} %` : "–");

// ---------------------------------------------------------------------------
// Matcher
// ---------------------------------------------------------------------------

function record(ctx: MatchCtx, plan: ResultPlan, written: number) {
  const s = ctx.s;
  s.matches++;
  s.maps += written;
  s.liquipediaOnly += plan.maps.filter((m) => m.statsSource === "liquipedia").length;
  s.attemptedMaps += plan.maps.length + plan.skipped.length;
  for (const k of plan.skipped) s.skipped.push({ matchId: plan.match.id, mapNumber: k.mapNumber, reason: k.reason, stale: ctx.opts.now.getTime() - plan.match.startAt.getTime() > DAY });
  s.newTeams += plan.created.teams.length;
  s.newPlayers += plan.created.players.length;
  if (written > 0) {
    ctx.touchedTeams.add(plan.match.team1Id);
    ctx.touchedTeams.add(plan.match.team2Id);
  }
}

async function finish(ctx: MatchCtx, plan: ResultPlan, label: string) {
  const skipped = plan.skipped.map((k) => `karta ${k.mapNumber}: ${k.reason}`).join(", ");
  if (ctx.opts.compare) {
    await compareInto(ctx, plan);
    return;
  }
  let written = 0;
  if (!ctx.opts.dryRun) written = (await writePlan(ctx.db, plan, { force: ctx.opts.force })).maps;
  else written = plan.maps.length;
  record(ctx, plan, written);
  ctx.log(`  ${label}: ${plan.match.score1}–${plan.match.score2}, ${plan.maps.length} kartor${skipped ? ` (hoppar över ${skipped})` : ""}${plan.match.status ? "" : " — väntar"}`);
}

type DbMatch = { id: number; startAt: Date; team1Id: number | null; team2Id: number | null; team1Name: string; team2Name: string; pageFetchedAt: Date | null };

/** a) En databasmatch med HLTV-id via Liquipedia och bo3.gg. */
async function viaLiquipedia(
  ctx: MatchCtx,
  m: DbMatch,
  rows: Bo3MatchRow[],
  usedBo3: Set<number>,
  pages: Map<string, LpWikiMatch[]>,
  details: (slug: string) => Promise<Bo3MatchDetail>,
  teamName: (bo3Id: number | null) => string | null
): Promise<boolean> {
  const title = await ctx.deps.lp.findHltvMatch(m.id);
  if (!title) return false;
  if (!pages.has(title)) pages.set(title, parseWikitextMatches(await ctx.deps.lp.wikitext(title)));
  const lp = pages.get(title)!.find((x) => x.hltvId === m.id);
  if (!lp || (!lp.finished && !lp.walkover)) return false;

  const [a, b] = seriesScore(lp);
  const near = rows.filter((r) => !usedBo3.has(r.id) && Math.abs(Date.parse(r.start_date) - m.startAt.getTime()) < 36 * HOUR && sameSeries(r, a, b));
  // Gallra på lagnamn (löst — kartföljden är den riktiga kontrollen) så att
  // inte varje match med samma resultat hämtas.
  const dbTeams = [{ id: 1, name: m.team1Name }, { id: 2, name: m.team2Name }];
  const named = near.filter((r) => matchTeam(teamName(r.team1_id), dbTeams) != null || matchTeam(teamName(r.team2_id), dbTeams) != null);
  const pair = pairByMaps(lp, await Promise.all((named.length ? named : near).slice(0, 12).map((r) => details(r.slug))));
  const fallback = ctx.opts.now.getTime() - m.startAt.getTime() > 2 * DAY;
  const created: { teams: CreatedTeam[]; players: CreatedPlayer[] } = { teams: [], players: [] };

  let team1Id = matchTeamId(m.team1Id, m.team1Name, ctx.teams);
  let team2Id = matchTeamId(m.team2Id, m.team2Name, ctx.teams);
  let lpSwap = false;
  let bo3: Parameters<typeof planMatch>[0]["bo3"] = null;
  let ids = new Map<string, number>();
  let known = new Map<number, Set<number>>();

  if (pair) {
    usedBo3.add(pair.detail.id);
    const linkedTo = (await getLinks(ctx.db, "match", [String(pair.detail.id)])).get(String(pair.detail.id));
    if (linkedTo != null && linkedTo !== m.id) {
      ctx.log(`  ${m.team1Name}–${m.team2Name} (${m.id}): bo3.gg-matchen är redan inläst som ${linkedTo} — hoppar över`);
      return true;
    }
    const games = await loadGames(ctx.deps.bo3, pair.detail);
    const clanTeam = clanTeams(games);
    // Orientering: spelarnas lag-historik eller kopplingstabellen; annars
    // Liquipedias ordning (cs2:fixtures skapar matcherna i den ordningen).
    const decided = team1Id != null && team2Id != null ? await team1ClanByHistory(ctx, team1Id, team2Id, [pair.opp1Bo3Clan, pair.opp2Bo3Clan], games, clanTeam) : null;
    const nameOf = (clan: string) => [pair.detail.team1, pair.detail.team2].find((t) => t?.id === clanTeam.get(clan))?.name ?? clan;
    const swap = decided ? null : fallbackSwap(m, [nameOf(pair.opp1Bo3Clan), nameOf(pair.opp2Bo3Clan)]);
    if (!decided && swap === null) {
      ctx.log(`  ${m.team1Name}–${m.team2Name} (${m.id}): lagordningen går inte att avgöra — hoppar över`);
      return true;
    }
    const team1Clan = decided ?? (swap ? pair.opp2Bo3Clan : pair.opp1Bo3Clan);
    const team2Clan = team1Clan === pair.opp1Bo3Clan ? pair.opp2Bo3Clan : pair.opp1Bo3Clan;
    lpSwap = team1Clan !== pair.opp1Bo3Clan;
    const bo3TeamOf = (clan: string) => {
      const id = clanTeam.get(clan);
      const t = [pair.detail.team1, pair.detail.team2].find((x) => x?.id === id);
      return t ? { id: t.id, name: t.name, slug: t.slug } : null;
    };
    if (team1Id == null) {
      const t = bo3TeamOf(team1Clan);
      if (t) team1Id = await resolveTeam(ctx, t, created.teams);
    }
    if (team2Id == null) {
      const t = bo3TeamOf(team2Clan);
      if (t) team2Id = await resolveTeam(ctx, t, created.teams);
    }
    if (team1Id == null || team2Id == null) return false;
    // Parad via Liquipedia (HLTV-id) och orienterad: säker koppling bo3.gg-lag → CS2-lag.
    if (decided && !ctx.opts.dryRun && !ctx.opts.compare) {
      for (const [clan, id] of [[team1Clan, team1Id], [team2Clan, team2Id]] as const) {
        const bo3Id = clanTeam.get(clan);
        if (bo3Id != null && !isSyntheticId(id)) await setLink(ctx.db, "team", String(bo3Id), id);
      }
    }
    const r = await resolvePlayers(ctx, { 1: team1Id, 2: team2Id }, { 1: team1Clan, 2: team2Clan }, games, clanTeam);
    ids = r.ids;
    known = r.known;
    created.players.push(...r.create);
    bo3 = { detail: pair.detail, team1Clan, team2Clan, games };
  } else if (!fallback && !lp.walkover) {
    ctx.log(`  ${m.team1Name}–${m.team2Name} (${m.id}): väntar på bo3.gg`);
    return true;
  } else {
    const swap = fallbackSwap(m, [lp.opponent1, lp.opponent2]);
    if (swap === null) {
      ctx.log(`  ${m.team1Name}–${m.team2Name} (${m.id}): lagordningen går inte att avgöra ur Liquipedia — hoppar över`);
      return true;
    }
    lpSwap = swap;
  }
  if (team1Id == null || team2Id == null) return false;

  const plan = planMatch({ matchId: m.id, team1Id, team2Id, team1Name: m.team1Name, team2Name: m.team2Name, startAt: m.startAt, lp, lpSwap, bo3, playerIds: ids, known, lpFallback: fallback, created });
  await finish(ctx, plan, `${m.team1Name}–${m.team2Name} (${m.id})`);
  return true;
}

/** b) En bo3.gg-match som saknas i databasen (eller saknar Liquipedia). */
async function viaBo3(ctx: MatchCtx, row: Bo3MatchRow, details: (slug: string) => Promise<Bo3MatchDetail>): Promise<"written" | "exists" | "deferred" | "unusable"> {
  const d = await details(row.slug);
  if (!d.team1 || !d.team2) return "unusable";
  const created: { teams: CreatedTeam[]; players: CreatedPlayer[] } = { teams: [], players: [] };
  const team1Id = await resolveTeam(ctx, d.team1, created.teams);
  const team2Id = await resolveTeam(ctx, d.team2, created.teams);
  const startAt = new Date(d.start_date);
  // Finns matchen redan avslutad (HLTV eller en tidigare körning) hämtas inga kartor.
  const near = await ctx.db.cs2Match.findMany({
    where: { startAt: { gte: new Date(startAt.getTime() - 12 * HOUR), lte: new Date(startAt.getTime() + 12 * HOUR) }, OR: [{ team1Id: { in: [team1Id, team2Id] } }, { team2Id: { in: [team1Id, team2Id] } }] },
    select: { id: true, startAt: true, status: true, team1Id: true, team2Id: true, team1Name: true, team2Name: true },
  });
  const existing = findExisting(near, team1Id, team2Id, [d.team1.name, d.team2.name], startAt);
  if (existing?.status === "finished" && !ctx.opts.force) return "exists";
  // En match med HLTV-id väntar på Liquipedia-kontrollen (väg a) i två dygn.
  if (existing && !isSyntheticId(existing.id) && ctx.opts.now.getTime() - startAt.getTime() < 2 * DAY) return "deferred";
  const games = await loadGames(ctx.deps.bo3, d);
  if (games.length === 0) return "unusable";
  const clanTeam = clanTeams(games);
  const clanOf = (bo3TeamId: number) => [...clanTeam].find(([, t]) => t === bo3TeamId)?.[0] ?? null;
  const c1 = clanOf(d.team1.id);
  const c2 = clanOf(d.team2.id);
  if (!c1 || !c2) return "unusable";
  const swap = existing != null && (existing.team1Id === team2Id || existing.team2Id === team1Id);
  const [s1, s2, k1, k2] = swap ? [team2Id, team1Id, c2, c1] : [team1Id, team2Id, c1, c2];
  // Databasmatchens egna lag-id vinner över ett nyss påhittat syntetiskt.
  const t1 = (existing && matchTeamId(existing.team1Id, existing.team1Name, ctx.teams)) ?? s1;
  const t2 = (existing && matchTeamId(existing.team2Id, existing.team2Name, ctx.teams)) ?? s2;
  created.teams = created.teams.filter((t) => t.id === t1 || t.id === t2);
  const r = await resolvePlayers(ctx, { 1: t1, 2: t2 }, { 1: k1, 2: k2 }, games, clanTeam);
  created.players.push(...r.create);
  const plan = planMatch({
    matchId: existing?.id ?? syntheticId(d.id),
    team1Id: t1,
    team2Id: t2,
    team1Name: existing ? existing.team1Name : d.team1.name,
    team2Name: existing ? existing.team2Name : d.team2.name,
    startAt,
    lp: null,
    lpSwap: false,
    bo3: { detail: d, team1Clan: k1, team2Clan: k2, games },
    playerIds: r.ids,
    known: r.known,
    lpFallback: false,
    created,
  });
  // Ingen karta godkändes: matchen får inte bli "spelad 0–0", då hämtas den aldrig igen.
  if (plan.maps.length === 0) {
    record(ctx, plan, 0);
    return "unusable";
  }
  // Utan Liquipedia finns inget att vänta på: matchen räknas som spelad.
  plan.match.status ??= "finished";
  await finish(ctx, plan, `${plan.match.team1Name}–${plan.match.team2Name} (bo3 ${d.id})`);
  return "written";
}

// ---------------------------------------------------------------------------
// Körningen
// ---------------------------------------------------------------------------

export async function runResults(db: PrismaClient, deps: ResultsDeps, opts: ResultsOptions, log: (s: string) => void): Promise<ResultsSummary> {
  const s: ResultsSummary = { matches: 0, maps: 0, liquipediaOnly: 0, skipped: [], newTeams: 0, newPlayers: 0, settled: 0, backfilled: 0, rankingApplied: null, bo3Calls: 0, lpCalls: 0, fatal: null, attemptedMaps: 0 };
  const now = opts.now;
  const teams = await db.cs2Team.findMany({ select: { id: true, name: true, tracked: true } });
  const ctx: MatchCtx = { db, deps, opts, log, s, teams, touchedTeams: new Set(), compare: { maps: 0, players: 0, kills: 0, deaths: 0, headshots: 0, roundMaps: 0, roundsSame: 0, unmatchedPlayers: 0 } };

  // 1) Ranking.
  if (!opts.compare) {
    try {
      const f = await latestVrsFile(deps.fetchText, now);
      const done = f ? (await getLinks(db, "vrs", [f.date])).has(f.date) : true;
      if (f && !done) {
        const rows = parseVrs(await deps.fetchText(`https://raw.githubusercontent.com/${VRS_REPO}/main/live/${f.year}/${f.file}`));
        const r = await applyVrs(db, rows, TOP_N, opts.dryRun);
        if (!opts.dryRun) await setLink(db, "vrs", f.date, r.tracked);
        s.rankingApplied = f.date;
        log(`Ranking VRS ${f.date}: ${r.tracked} lag bevakas${r.unknown.length ? `, okända: ${r.unknown.join(", ")}` : ""}`);
      }
    } catch (e) {
      log(`Ranking: hoppar över (${errText(e)})`);
    }
  }

  // bo3.gg:s spelade matcher i fönstret — också provet på att bo3.gg svarar.
  let rows: Bo3MatchRow[];
  try {
    rows = await deps.bo3.finishedMatches(new Date(now.getTime() - (opts.days + 1) * DAY), now);
  } catch (e) {
    s.fatal = `bo3.gg svarar inte (${errText(e)})`;
    return s;
  }
  const detailCache = new Map<string, Promise<Bo3MatchDetail>>();
  const details = (slug: string) => {
    if (!detailCache.has(slug)) detailCache.set(slug, deps.bo3.match(slug));
    return detailCache.get(slug)!;
  };
  const usedBo3 = new Set<number>();
  const pages = new Map<string, LpWikiMatch[]>();
  const bo3Teams = new Map((await deps.bo3.teams(rows.flatMap((r) => [r.team1_id, r.team2_id]).filter((x): x is number => x != null))).map((t) => [t.id, t]));
  const teamName = (bo3Id: number | null) => (bo3Id == null ? null : bo3Teams.get(bo3Id)?.name ?? null);

  // HLTV-uppgiften kör fortfarande? Då hoppas bo3.gg-matcher utan HLTV-id över,
  // och syntetiska matcher som HLTV sedan skrivit tas bort (dubbletter).
  const lastHltv = (await db.cs2Match.aggregate({ _max: { pageFetchedAt: true } }))._max.pageFetchedAt;
  const hltvRuns = hltvActive(lastHltv, now);
  if (!opts.compare) {
    const windowStart = new Date(now.getTime() - (opts.days + 2) * DAY);
    const sel = { id: true, startAt: true, team1Id: true, team2Id: true, team1Name: true, team2Name: true, status: true } as const;
    const synthetic = await db.cs2Match.findMany({ where: { id: { gte: SYNTHETIC_ID_BASE }, startAt: { gte: windowStart } }, select: sel });
    if (synthetic.length) {
      const real = await db.cs2Match.findMany({ where: { id: { lt: SYNTHETIC_ID_BASE }, status: "finished", startAt: { gte: windowStart }, maps: { some: { playerStats: { some: {} } } } }, select: sel });
      for (const p of pickSuperseded(synthetic, real)) {
        log(`Dubblett: bo3.gg-matchen ${p.syntheticId} finns nu som ${p.realId} — tas bort`);
        if (opts.dryRun) continue;
        const mapIds = (await db.cs2Map.findMany({ where: { matchId: p.syntheticId }, select: { id: true } })).map((x) => x.id);
        await db.cs2ExternalId.deleteMany({ where: { OR: [{ kind: "match", cs2Id: p.syntheticId }, { kind: "game", cs2Id: { in: mapIds } }] } });
        await db.cs2Match.delete({ where: { id: p.syntheticId } });
      }
    }
  }

  // 2a) Matcher i databasen.
  const since = new Date(now.getTime() - opts.days * DAY);
  const cands = await db.cs2Match.findMany({
    where: opts.compare
      ? { status: "finished", startAt: { gte: since }, maps: { some: { OR: [{ statsSource: null }, { statsSource: "hltv" }], playerStats: { some: {} } } } }
      : { status: { in: ["scheduled", "live"] }, startAt: { gte: since, lte: new Date(now.getTime() - HOUR) } },
    select: { id: true, startAt: true, team1Id: true, team2Id: true, team1Name: true, team2Name: true, pageFetchedAt: true },
    orderBy: { startAt: "asc" },
  });
  log(`${cands.length} matcher att se efter, ${rows.length} spelade hos bo3.gg (bo3.gg ${deps.bo3.calls} anrop hittills)`);
  let lpErrors = 0;
  let lpDone = 0;
  const viaLp = cands.filter((x) => !isSyntheticId(x.id)).slice(0, MAX_LP_MATCHES);
  for (const [i, m] of viaLp.entries()) {
    try {
      if (await viaLiquipedia(ctx, m, rows, usedBo3, pages, details, teamName)) lpDone++;
    } catch (e) {
      const msg = errText(e);
      log(`  ${m.team1Name}–${m.team2Name} (${m.id}): ${msg}`);
      // Strypt (429) är inget fel: klienten har redan väntat och försökt igen,
      // och resten av matcherna tas nästa körning. bo3.gg-delen nedan går ändå.
      if (e instanceof LiquipediaRateLimitError) {
        s.rateLimited = { message: msg, waiting: viaLp.length - i };
        break;
      }
      if (/Liquipedia/.test(msg) && ++lpErrors >= 3 && lpDone === 0) {
        s.fatal = `Liquipedia svarar inte (${msg})`;
        break;
      }
    }
  }

  if (!opts.compare && !s.fatal && hltvRuns) log(`HLTV kör fortfarande (senast ${lastHltv!.toISOString().slice(0, 16)}) — bara matcher med HLTV-id läses in`);
  if (!opts.compare && !s.fatal && !hltvRuns) {
    // 2b) bo3.gg-matcher med bevakade lag eller "vid behov"-lag som saknas.
    const tracked = new Set(teams.filter((t) => t.tracked).map((t) => t.id));
    const upcoming = await db.cs2Match.findMany({ where: { status: "scheduled", startAt: { gte: now, lte: new Date(now.getTime() + 2 * DAY) } }, select: { team1Id: true, team2Id: true } });
    const onDemand = new Set<number>();
    for (const u of upcoming) {
      if (u.team1Id != null && u.team2Id != null && tracked.has(u.team1Id)) onDemand.add(u.team2Id);
      if (u.team1Id != null && u.team2Id != null && tracked.has(u.team2Id)) onDemand.add(u.team1Id);
    }
    const linkedMatches = await getLinks(db, "match", rows.map((r) => String(r.id)));
    const teamLinks = await getLinks(db, "team", [...bo3Teams.keys()].map(String));
    const cs2Of = (bo3Id: number | null) => (bo3Id == null ? null : trustedTeamId(teamLinks.get(String(bo3Id)) ?? null, bo3Teams.get(bo3Id)?.name ?? "", teams) ?? exactTeam(bo3Teams.get(bo3Id)?.name, teams));
    // Avslutade matcher som redan finns (HLTV eller tidigare körningar) — utan bo3.gg-anrop.
    const finished = await db.cs2Match.findMany({ where: { status: "finished", startAt: { gte: new Date(now.getTime() - (opts.days + 2) * DAY) } }, select: { startAt: true, team1Id: true, team2Id: true } });
    const alreadyIn = (a: number | null, b: number | null, at: number) =>
      a != null && b != null && finished.some((f) => Math.abs(f.startAt.getTime() - at) < 12 * HOUR && ((f.team1Id === a && f.team2Id === b) || (f.team1Id === b && f.team2Id === a)));
    const interesting = rows.filter((r) => {
      if (usedBo3.has(r.id) || linkedMatches.has(String(r.id)) || r.parsed_status === "rejected") return false;
      const ids = [cs2Of(r.team1_id), cs2Of(r.team2_id)];
      if (!ids.some((id) => id != null && (tracked.has(id) || onDemand.has(id)))) return false;
      return opts.force || !alreadyIn(ids[0], ids[1], Date.parse(r.start_date));
    });
    let exists = 0;
    let unusable = 0;
    let tried = 0;
    for (const r of interesting) {
      if (tried >= MAX_BO3_MATCHES) break;
      try {
        const res = await viaBo3(ctx, r, details);
        usedBo3.add(r.id);
        if (res === "exists" || res === "deferred") exists++;
        else {
          tried++;
          if (res === "unusable") unusable++;
        }
      } catch (e) {
        tried++;
        log(`  bo3 ${r.slug}: ${errText(e)}`);
      }
    }
    log(`bo3.gg utan Liquipedia: ${interesting.length} med bevakat lag, ${exists} fanns redan, ${unusable} oanvändbara (bo3.gg ${deps.bo3.calls} anrop hittills)`);

    // 3) Historik för tunna motståndare.
    let budget = MAX_BACKFILL;
    for (const teamId of onDemand) {
      if (budget <= 0) break;
      const maps = await db.cs2Map.count({ where: { OR: [{ team1Id: teamId }, { team2Id: teamId }], playedAt: { gte: new Date(now.getTime() - 180 * DAY) } } });
      if (maps >= 10) continue;
      const link = await db.cs2ExternalId.findFirst({ where: { source: "bo3", kind: "team", cs2Id: teamId }, select: { externalId: true } });
      if (!link) {
        log(`  historik: ${teams.find((t) => t.id === teamId)?.name ?? teamId} saknar bo3.gg-koppling`);
        continue;
      }
      const past = await deps.bo3.teamMatches(Number(link.externalId), new Date(now.getTime() - 90 * DAY));
      const done = await getLinks(db, "match", past.map((p) => String(p.id)));
      for (const r of past.filter((p) => !done.has(String(p.id)) && !usedBo3.has(p.id) && p.parsed_status !== "rejected")) {
        if (budget-- <= 0) break;
        try {
          if ((await viaBo3(ctx, r, details)) === "written") s.backfilled++;
          usedBo3.add(r.id);
        } catch (e) {
          log(`  historik ${r.slug}: ${errText(e)}`);
        }
      }
    }

    if (s.backfilled || budget < MAX_BACKFILL) log(`Historik: ${s.backfilled} matcher (bo3.gg ${deps.bo3.calls} anrop hittills)`);
  }

  if (!opts.compare && !s.fatal) {
    // 4) Trupper ur lagens senaste karta.
    if (!opts.dryRun) {
      for (const teamId of ctx.touchedTeams) {
        const latest = await db.cs2Map.findFirst({ where: { OR: [{ team1Id: teamId }, { team2Id: teamId }], playerStats: { some: { teamId } } }, orderBy: { playedAt: "desc" }, select: { playerStats: { where: { teamId, side: "all" }, select: { playerId: true } } } });
        const five = latest?.playerStats.map((p) => p.playerId) ?? [];
        if (five.length < 5) continue;
        await db.cs2Player.updateMany({ where: { id: { in: five } }, data: { teamId } });
        const recent = new Set((await db.cs2PlayerMap.findMany({ where: { teamId, map: { playedAt: { gte: new Date(now.getTime() - 30 * DAY) } } }, select: { playerId: true } })).map((p) => p.playerId));
        await db.cs2Player.updateMany({ where: { teamId, id: { notIn: [...five, ...recent] } }, data: { teamId: null } });
      }
      // 5) Facit.
      s.settled = await settleProjections(db);
    }
  }

  if (opts.compare) {
    const c = ctx.compare;
    s.compareLine = `jämförelse: ${c.maps} kartor, ${c.players} spelare (${c.unmatchedPlayers} okopplade) — kills lika ${pct(c.kills, c.players)}, deaths ${pct(c.deaths, c.players)}, HS ${pct(c.headshots, c.players)}, rundhistorik ${pct(c.roundsSame, c.roundMaps)}`;
  }
  s.bo3Calls = deps.bo3.calls;
  s.lpCalls = deps.lp.calls;
  return s;
}
