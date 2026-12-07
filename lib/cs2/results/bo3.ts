// bo3.gg:s öppna API (api.bo3.gg/api/v1): spelade CS2-matcher, kartor med
// rundhistorik och spelarnas scoreboard. Används av cs2:results i molnet,
// där HLTV:s kartstatistik är spärrad.
//
// Två fällor, båda uppmätta 2026-12-06:
//  - Node:s fetch (undici) får Cloudflare-403 även med webbläsar-UA. curl med
//    samma UA släpps in, liksom Scrapling-workerns http-läge. Därför går alla
//    anrop genom en utbytbar transport.
//  - `steam_id_64` är ett 17-siffrigt JSON-tal, större än vad ett JS-tal kan
//    hålla exakt. Det citeras i råtexten innan den tolkas.

import { execFile } from "node:child_process";
import type { ScraplingWorker } from "../../scrapling";

const API = "https://api.bo3.gg/api/v1";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface Bo3Team {
  id: number;
  slug: string | null;
  name: string;
}

/** En rad i matchlistan: bara lag-id och serieresultat. */
export interface Bo3MatchRow {
  id: number;
  slug: string;
  status: string;
  parsed_status: string | null;
  start_date: string;
  bo_type: number;
  team1_id: number | null;
  team2_id: number | null;
  team1_score: number | null;
  team2_score: number | null;
}

export interface Bo3Game {
  id: number;
  number: number;
  map_name: string;
  begin_at: string | null;
  winner_clan_name: string | null;
  loser_clan_name: string | null;
  winner_clan_score: number | null;
  loser_clan_score: number | null;
  rounds_count: number | null;
}

export interface Bo3Round {
  round_number: number;
  winner_clan_name: string;
  winner_clan_side: "CT" | "T";
  end_reason: string;
}

export interface Bo3GameDetail extends Bo3Game {
  game_rounds: Bo3Round[];
}

export interface Bo3MatchDetail {
  id: number;
  slug: string;
  start_date: string;
  bo_type: number;
  team1: Bo3Team | null;
  team2: Bo3Team | null;
  tournament: { name: string | null } | null;
  games: Bo3Game[];
}

export interface Bo3PlayerStat {
  kills: number;
  death: number;
  assists: number;
  headshots: number;
  first_kills: number;
  first_death: number;
  kast: number | null;
  adr: number | null;
  player_rating: number | null;
  clan_name: string;
  team_clan: { team_id: number | null } | null;
  steam_profile: {
    id: number;
    steam_id_64: string;
    nickname: string;
    player_id: number | null;
    /** bo3.gg:s spelare; `team_id` = spelarens nuvarande lag hos bo3.gg. */
    player: { id: number; nickname: string; team_id?: number | null } | null;
  };
}

/** Citerar 17-siffriga steam-id så att JSON.parse inte avrundar dem. */
export function quoteSteamIds(text: string): string {
  return text.replace(/"steam_id_64"\s*:\s*(\d+)/g, '"steam_id_64":"$1"');
}

export type Bo3Transport = (url: string) => Promise<{ status: number; body: string }>;

/** curl som underprocess — släpps in där Node:s fetch spärras. */
export const curlTransport: Bo3Transport = (url) =>
  new Promise((resolve, reject) => {
    execFile(
      "curl",
      ["-s", "-g", "--compressed", "--max-time", "60", "-A", UA, "-H", "Accept: application/json", "-w", "\n%{http_code}", url],
      { maxBuffer: 64 * 1024 * 1024, encoding: "utf8" },
      (err, stdout) => {
        if (err) return reject(new Error(`curl: ${err.message.split("\n")[0]}`));
        const cut = stdout.lastIndexOf("\n");
        resolve({ status: Number(stdout.slice(cut + 1)) || 0, body: stdout.slice(0, cut) });
      }
    );
  });

/** Scrapling-workerns http-läge (webbläsarens TLS-fingeravtryck). */
export function scraplingTransport(worker: ScraplingWorker): Bo3Transport {
  return async (url) => {
    const res = await worker.fetch({ mode: "http", url, headers: { Accept: "application/json" }, timeoutMs: 60_000 });
    return { status: res.status, body: res.body };
  };
}

/** BO3_TRANSPORT=scrapling ger Scrapling-workern, annars curl. */
export async function transportFromEnv(): Promise<{ transport: Bo3Transport; close: () => Promise<void> }> {
  if (process.env.BO3_TRANSPORT === "scrapling") {
    const { ScraplingWorker } = await import("../../scrapling");
    const worker = new ScraplingWorker();
    return { transport: scraplingTransport(worker), close: () => worker.close() };
  }
  return { transport: curlTransport, close: async () => {} };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

export class Bo3Client {
  calls = 0;
  private last = 0;

  constructor(
    private readonly transport: Bo3Transport,
    private readonly gapMs = 500
  ) {}

  private async get<T>(path: string): Promise<T> {
    const wait = this.last + this.gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    this.calls++;
    const res = await this.transport(`${API}${path}`);
    if (res.status !== 200) throw new Error(`bo3.gg ${res.status} ${path.split("?")[0]}`);
    return JSON.parse(quoteSteamIds(res.body)) as T;
  }

  /** Avslutade matcher som startade mellan `from` och `to`. */
  async finishedMatches(from: Date, to: Date): Promise<Bo3MatchRow[]> {
    return this.pagedMatches(`filter[matches.start_date][gt]=${iso(from)}&filter[matches.start_date][lt]=${iso(to)}&filter[matches.status][eq]=finished`);
  }

  /** Ett lags avslutade matcher sedan `since` (lag 1 eller lag 2). */
  async teamMatches(teamId: number, since: Date): Promise<Bo3MatchRow[]> {
    const base = `filter[matches.start_date][gt]=${iso(since)}&filter[matches.status][eq]=finished`;
    const [a, b] = [await this.pagedMatches(`${base}&filter[matches.team1_id][eq]=${teamId}`), await this.pagedMatches(`${base}&filter[matches.team2_id][eq]=${teamId}`)];
    return [...a, ...b];
  }

  private async pagedMatches(filter: string): Promise<Bo3MatchRow[]> {
    const out: Bo3MatchRow[] = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const page = await this.get<{ results: Bo3MatchRow[] }>(`/matches?${filter}&page[limit]=100&page[offset]=${offset}`);
      out.push(...page.results);
      if (page.results.length < 100) break;
    }
    return out;
  }

  async teams(ids: number[]): Promise<Bo3Team[]> {
    const out: Bo3Team[] = [];
    const uniq = [...new Set(ids)];
    for (let i = 0; i < uniq.length; i += 100) {
      const page = await this.get<{ results: Bo3Team[] }>(`/teams?filter[teams.id][in]=${uniq.slice(i, i + 100).join(",")}&page[limit]=100`);
      out.push(...page.results);
    }
    return out;
  }

  match(slug: string): Promise<Bo3MatchDetail> {
    return this.get(`/matches/${encodeURIComponent(slug)}?scope=show-match&with=games`);
  }

  game(slug: string, mapName: string): Promise<Bo3GameDetail> {
    return this.get(`/matches/${encodeURIComponent(slug)}/games/${encodeURIComponent(mapName)}`);
  }

  players(gameId: number): Promise<Bo3PlayerStat[]> {
    return this.get(`/games/${gameId}/players_stats`);
  }
}
