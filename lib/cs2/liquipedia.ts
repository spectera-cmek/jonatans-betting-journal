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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Liquipedia stryper (429, ibland 503) även efter omförsöken. GitHubs runners
 * delar IP med andra, så det händer utan att vi själva frågat för ofta
 * (13/12 2026: 429 redan på körningens första anrop). Skripten räknar det som
 * "hoppad", inte som fel — nästa körning försöker igen.
 */
export class LiquipediaRateLimitError extends Error {}

/** Väntan före omförsök efter 429/503; en längre Retry-After vinner, upp till taket. */
const RETRY_DELAYS_MS = [30_000, 90_000];
const MAX_RETRY_WAIT_MS = 180_000;

/** Retry-After i sekunder eller som datum → millisekunder, annars null. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export interface LiquipediaClientOptions {
  /** Väntan före varje omförsök efter 429/503 (antal = antal omförsök). */
  retryDelaysMs?: number[];
  /** Utbytbar i testerna. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Hämtar ur Liquipedias API i den takt villkoren kräver: action=parse högst
 * en gång per 30 s, övriga anrop (action=query) med minst 2 s mellanrum.
 * Vid 429/503 väntar den och försöker igen; strypt även då kastar den
 * LiquipediaRateLimitError, och efterföljande anrop kastar samma fel direkt
 * i stället för att fortsätta knacka på.
 */
export class LiquipediaClient {
  private lastParse = 0;
  private lastQuery = 0;
  private readonly retryDelaysMs: number[];
  private readonly sleep: (ms: number) => Promise<void>;
  calls = 0;
  /** Satt när Liquipedia strypt klienten; då görs inga fler anrop. */
  rateLimited: string | null = null;

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly queryGapMs = 2_000,
    opts: LiquipediaClientOptions = {}
  ) {
    this.retryDelaysMs = opts.retryDelaysMs ?? RETRY_DELAYS_MS;
    this.sleep = opts.sleep ?? sleep;
  }

  /** Ett GET med takthållning före varje försök och omförsök vid 429/503. */
  private async get(url: string, what: string, pace: () => Promise<void>): Promise<Response> {
    if (this.rateLimited) throw new LiquipediaRateLimitError(this.rateLimited);
    for (let attempt = 0; ; attempt++) {
      await pace();
      this.calls++;
      const res = await this.fetchFn(url, { headers: { "User-Agent": LIQUIPEDIA_UA, "Accept-Encoding": "gzip" } });
      if (res.status !== 429 && res.status !== 503) {
        if (!res.ok) throw new Error(`Liquipedia svarade ${res.status}${what}`);
        return res;
      }
      const delay = this.retryDelaysMs[attempt];
      if (delay == null) {
        this.rateLimited = `Liquipedia svarade ${res.status}${what} (${attempt + 1} försök)`;
        throw new LiquipediaRateLimitError(this.rateLimited);
      }
      await this.sleep(Math.min(Math.max(delay, retryAfterMs(res.headers.get("Retry-After")) ?? 0), MAX_RETRY_WAIT_MS));
    }
  }

  private async query<T>(params: string): Promise<T> {
    const res = await this.get(`${API}?action=query&format=json&${params}`, "", async () => {
      const wait = this.lastQuery + this.queryGapMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.lastQuery = Date.now();
    });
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
    const url = `${API}?action=parse&format=json&prop=text&page=${encodeURIComponent(page)}`;
    const res = await this.get(url, ` på ${page}`, async () => {
      const wait = this.lastParse + PARSE_GAP_MS - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.lastParse = Date.now();
    });
    const json = (await res.json()) as { parse?: { text?: { "*"?: string } }; error?: { info?: string } };
    const html = json.parse?.text?.["*"];
    if (!html) throw new Error(`Liquipedia: ${json.error?.info ?? "tomt svar"} (${page})`);
    return html;
  }
}
