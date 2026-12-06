// Kommande CS2-matcher från Liquipedia — öppet från molnet, till skillnad från
// HLTV. Turneringssidornas matchrutor har HLTV:s eget match-id, så en match
// som skapas här får samma id som HLTV-inläsningen senare fyller på. Används
// av scripts/cs2/fixtures.ts (npm run cs2:fixtures).
//
// Liquipedias villkor för API:t: beskrivande User-Agent, gzip, högst ett
// action=parse per 30 s och annars minst 2 s mellan anrop.

import { load } from "cheerio";
import type { Prisma } from ".prisma/cs2-client";
import { matchTeam } from "./propsMatch";

const API = "https://liquipedia.net/counterstrike/api.php";
/** Utan personuppgifter — se designen (2026-12-04). */
export const LIQUIPEDIA_UA = "BettingTracker/1.0 (personal non-commercial model)";
const PARSE_GAP_MS = 30_000;

/** Ett kort på Liquipedia:Matches. */
export interface LpTickerCard {
  startAt: Date;
  team1: string;
  team2: string;
  bestOf: number | null;
  /** Sidtiteln utan avsnitt, t.ex. "PGL/2026/Singapore/Stage 3". */
  tournamentPage: string;
}

/** En matchruta på en turneringssida, med HLTV:s match-id. */
export interface LpMatch {
  hltvId: number;
  startAt: Date | null;
  team1: string;
  team2: string;
  bestOf: number | null;
}

const isTbd = (name: string) => !name || /^tbd$/i.test(name);
const bestOfIn = (text: string): number | null => {
  const m = text.match(/\bBo(\d)\b/);
  return m ? Number(m[1]) : null;
};

/** Matchkorten på Liquipedia:Matches (kommande och spelade); kort utan klara lag utelämnas. */
export function parseMatchTicker(html: string): LpTickerCard[] {
  const $ = load(html);
  const out: LpTickerCard[] = [];
  $(".match-ticker-card").each((_, el) => {
    const card = $(el);
    const ts = Number(card.attr("data-match-timestamp"));
    const [team1 = "", team2 = ""] = card
      .find(".team-name")
      .map((__, n) => $(n).text().trim())
      .get();
    const title = card.find(".match-ticker-card-tournament a[title]").first().attr("title") ?? "";
    if (!Number.isFinite(ts) || ts <= 0 || isTbd(team1) || isTbd(team2) || !title) return;
    out.push({
      startAt: new Date(ts * 1000),
      team1,
      team2,
      bestOf: bestOfIn(card.find(".match-ticker-card__header").text()),
      tournamentPage: title.split("#")[0],
    });
  });
  return out;
}

/** Matchrutorna på en turneringssida som har en HLTV-länk. */
export function parseTournamentMatches(html: string): LpMatch[] {
  const $ = load(html);
  const out: LpMatch[] = [];
  $(".brkts-match-info-popup").each((_, el) => {
    const box = $(el);
    const id = (box.html() ?? "").match(/hltv\.org\/matches\/(\d+)/)?.[1];
    if (!id) return;
    const ts = Number(box.find("[data-timestamp]").first().attr("data-timestamp"));
    const [team1 = "", team2 = ""] = box
      .find(".team-name")
      .map((__, n) => $(n).text().trim())
      .get();
    out.push({
      hltvId: Number(id),
      startAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null,
      team1,
      team2,
      bestOf: bestOfIn(box.text()),
    });
  });
  return out;
}

/**
 * Matcher att skapa: saknas i databasen, startar inom `hours` (eller började
 * för högst en timme sedan) och har minst ett bevakat lag. Allt annat — även
 * namn och tid på en befintlig match — lämnas åt HLTV-inläsningen.
 */
export function planNewMatches(
  matches: LpMatch[],
  existingIds: Set<number>,
  teams: Array<{ id: number; name: string; tracked: boolean }>,
  now: Date,
  hours = 48
): Prisma.Cs2MatchCreateManyInput[] {
  const from = now.getTime() - 3600e3;
  const until = now.getTime() + hours * 3600e3;
  const tracked = new Set(teams.filter((t) => t.tracked).map((t) => t.id));
  const out: Prisma.Cs2MatchCreateManyInput[] = [];
  const seen = new Set<number>();
  for (const m of matches) {
    if (existingIds.has(m.hltvId) || seen.has(m.hltvId) || !m.startAt) continue;
    const t = m.startAt.getTime();
    if (t < from || t > until || isTbd(m.team1) || isTbd(m.team2)) continue;
    const team1Id = matchTeam(m.team1, teams);
    const team2Id = matchTeam(m.team2, teams);
    if (!(team1Id != null && tracked.has(team1Id)) && !(team2Id != null && tracked.has(team2Id))) continue;
    seen.add(m.hltvId);
    out.push({
      id: m.hltvId,
      startAt: m.startAt,
      format: `bo${m.bestOf ?? 3}`,
      team1Id,
      team2Id,
      team1Name: m.team1,
      team2Name: m.team2,
      status: "scheduled",
    });
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Hämtar ur Liquipedias API i den takt villkoren kräver: action=parse högst
 * en gång per 30 s, övriga anrop (action=query) med minst 2 s mellanrum.
 */
export class LiquipediaClient {
  private lastParse = 0;
  private lastQuery = 0;
  calls = 0;

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly queryGapMs = 2_000
  ) {}

  private async query<T>(params: string): Promise<T> {
    const wait = this.lastQuery + this.queryGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastQuery = Date.now();
    this.calls++;
    const res = await this.fetchFn(`${API}?action=query&format=json&${params}`, { headers: { "User-Agent": LIQUIPEDIA_UA, "Accept-Encoding": "gzip" } });
    if (!res.ok) throw new Error(`Liquipedia svarade ${res.status}`);
    return (await res.json()) as T;
  }

  /** Sidans wikitext (för {{Match}}-mallarna, se lib/cs2/results/liquipedia.ts). */
  async wikitext(title: string): Promise<string> {
    const json = await this.query<{ query?: { pages?: Record<string, { revisions?: Array<{ slots?: { main?: { "*"?: string } } }> }> } }>(
      `prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent(title)}`
    );
    const page = Object.values(json.query?.pages ?? {})[0];
    const text = page?.revisions?.[0]?.slots?.main?.["*"];
    if (text == null) throw new Error(`Liquipedia: ingen wikitext för ${title}`);
    return text;
  }

  /** Sidan vars wikitext innehåller `hltv=<id>`, eller null. */
  async findHltvMatch(hltvId: number): Promise<string | null> {
    const json = await this.query<{ query?: { search?: Array<{ title: string }> } }>(
      `list=search&srlimit=1&srsearch=${encodeURIComponent(`insource:"hltv=${hltvId}"`)}`
    );
    return json.query?.search?.[0]?.title ?? null;
  }

  async parse(page: string): Promise<string> {
    const wait = this.lastParse + PARSE_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastParse = Date.now();
    this.calls++;
    const url = `${API}?action=parse&format=json&prop=text&page=${encodeURIComponent(page)}`;
    const res = await this.fetchFn(url, { headers: { "User-Agent": LIQUIPEDIA_UA, "Accept-Encoding": "gzip" } });
    if (!res.ok) throw new Error(`Liquipedia svarade ${res.status} på ${page}`);
    const json = (await res.json()) as { parse?: { text?: { "*"?: string } }; error?: { info?: string } };
    const html = json.parse?.text?.["*"];
    if (!html) throw new Error(`Liquipedia: ${json.error?.info ?? "tomt svar"} (${page})`);
    return html;
  }
}
