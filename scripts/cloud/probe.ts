/**
 * Engångsprov (gren claude/cloud-probe, mergas inte): svarar källorna från en
 * moln-IP? Körs i GitHub Actions. Rör ingen databas och skickar ingen notis.
 *
 *   npx tsx scripts/cloud/probe.ts            # öppna API:er med vanlig fetch
 *   npx tsx scripts/cloud/probe.ts --scrapling  # HLTV och Sofascore via Scrapling
 */
import { ScraplingWorker } from "../../lib/scrapling";

const today = new Date().toISOString().slice(0, 10);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function describe(body: string): string {
  const title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
  if (title) return `title="${title.slice(0, 60)}"`;
  const t = body.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const j = JSON.parse(t);
      const keys = Array.isArray(j) ? `array[${j.length}]` : Object.keys(j).slice(0, 4).join(",");
      return `json ${keys}`;
    } catch {
      return "json? (trasig)";
    }
  }
  return `"${t.replace(/\s+/g, " ").slice(0, 60)}"`;
}

const OPEN: { name: string; url: string; headers?: Record<string, string> }[] = [
  { name: "Kambi CS2 (ubse)", url: "https://eu-offering-api.kambicdn.com/offering/v2018/ubse/listView/esports/cs2/all/all/matches.json?lang=sv_SE&market=SE&client_id=2&channel_id=1&ncid=1" },
  { name: "Kambi NBA (ubse)", url: "https://eu-offering-api.kambicdn.com/offering/v2018/ubse/listView/basketball/nba/all/all/matches.json?lang=sv_SE&market=SE&useCombined=true" },
  { name: "Kambi NBA (pafse)", url: "https://eu-offering-api.kambicdn.com/offering/v2018/pafse/listView/basketball/nba/all/all/matches.json?lang=sv_SE&market=SE&useCombined=true" },
  { name: "ESPN NBA scoreboard", url: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard" },
  { name: "ESPN NBA injuries", url: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries" },
  { name: "Smarkets events", url: "https://api.smarkets.com/v3/events/?type=basketball_match&state=upcoming&limit=3" },
  { name: "Pinnacle guest NBA", url: "https://guest.api.arcadia.pinnacle.com/0.1/leagues/487/matchups?brandId=0" },
  { name: "OddsPapi /account (utan nyckel)", url: "https://api.oddspapi.io/v4/account" },
  { name: "ntfy.sh health", url: "https://ntfy.sh/v1/health" },
  { name: "bo3.gg API matches", url: `https://api.bo3.gg/api/v1/matches?filter[matches.start_date][gt]=${today}&page[limit]=5` },
  { name: "bo3.gg API games", url: "https://api.bo3.gg/api/v1/games?page[limit]=3" },
  { name: "bo3.gg web", url: "https://bo3.gg/matches" },
  { name: "ESPN soccer eng.1 scoreboard", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard" },
  { name: "ESPN soccer swe.1 scoreboard", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/swe.1/scoreboard?dates=20261101" },
  { name: "ESPN soccer uefa.europa scoreboard", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.europa/scoreboard" },
  { name: "ESPN soccer summary (skott/hörnor)", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=401879229" },
  { name: "FotMob API", url: "https://www.fotmob.com/api/data/leagues?id=47" },
  { name: "ESPN soccer swe.1 summary", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/swe.1/summary?event=401842872" },
  { name: "ESPN soccer esp.1 summary", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/summary?event=401882787" },
  { name: "ESPN soccer uefa.europa summary", url: "https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.europa/summary?event=401915506" },
  { name: "bo3.gg tier-S matcher", url: "https://api.bo3.gg/api/v1/matches?filter[matches.status][eq]=finished&filter[matches.tier][eq]=s&page[limit]=5&sort=-start_date" },
  { name: "bo3.gg matchdetalj", url: "https://api.bo3.gg/api/v1/matches/aurora-gaming-vs-nip-03-12-2026?scope=show-match&with=games,streams,teams,tournament_deep,stage" },
  { name: "bo3.gg karta (rundor)", url: "https://api.bo3.gg/api/v1/matches/aurora-gaming-vs-nip-03-12-2026/games/de_mirage" },
  { name: "bo3.gg spelarstatistik per karta", url: "https://api.bo3.gg/api/v1/games/194128/players_stats" },
  { name: "Liquipedia API", url: "https://liquipedia.net/counterstrike/api.php?action=query&meta=siteinfo&format=json", headers: { "User-Agent": "BettingTracker-probe/1.0 (personal use)", "Accept-Encoding": "gzip" } },
  { name: "Valve VRS (GitHub)", url: "https://api.github.com/repos/ValveSoftware/counter-strike_regional_standings/contents/live" },
  { name: "Understat", url: "https://understat.com/league/EPL" },
  { name: "HLTV /matches (fetch)", url: "https://www.hltv.org/matches" },
  { name: "Sofascore www (fetch)", url: `https://www.sofascore.com/api/v1/sport/football/scheduled-events/${today}` },
  { name: "Sofascore api (fetch)", url: `https://api.sofascore.com/api/v1/sport/football/scheduled-events/${today}` },
];

async function probeOpen() {
  const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json()).catch(() => null);
  console.log(`Utgående IP: ${ip?.ip ?? "?"}`);
  for (const p of OPEN) {
    const started = Date.now();
    try {
      const res = await fetch(p.url, { headers: { "User-Agent": UA, Accept: "application/json, text/html", ...p.headers }, redirect: "follow" });
      const body = await res.text();
      const cf = res.headers.get("cf-mitigated") ?? (res.headers.get("server") ?? "");
      console.log(`${res.ok ? "✓" : "✗"} ${p.name}: ${res.status} · ${body.length} tecken · ${Date.now() - started} ms · server=${cf} · ${describe(body)}`);
    } catch (e) {
      console.log(`✗ ${p.name}: ${(e as Error).message} (${Date.now() - started} ms)`);
    }
  }
}

async function probeScrapling() {
  const worker = new ScraplingWorker({ onLog: (l) => { if (!/No Cloudflare challenge found/i.test(l)) console.log(`    · ${l}`); } });
  const tests: { name: string; mode: "http" | "browser"; url: string }[] = [
    { name: "Sofascore www", mode: "http", url: `https://www.sofascore.com/api/v1/sport/football/scheduled-events/${today}` },
    { name: "Sofascore api", mode: "http", url: `https://api.sofascore.com/api/v1/sport/football/scheduled-events/${today}` },
    { name: "Sofascore season (Allsvenskan)", mode: "http", url: "https://www.sofascore.com/api/v1/unique-tournament/40/seasons" },
    { name: "Sofascore www", mode: "browser", url: `https://www.sofascore.com/api/v1/sport/football/scheduled-events/${today}` },
    { name: "bo3.gg web", mode: "browser", url: "https://bo3.gg/matches/current" },
    { name: "HLTV /matches", mode: "http", url: "https://www.hltv.org/matches" },
    { name: "HLTV /matches", mode: "browser", url: "https://www.hltv.org/matches" },
    { name: "HLTV /ranking/teams", mode: "browser", url: "https://www.hltv.org/ranking/teams" },
    { name: "HLTV /team/6667/faze", mode: "browser", url: "https://www.hltv.org/team/6667/faze" },
    { name: "HLTV /results", mode: "browser", url: "https://www.hltv.org/results" },
    { name: "HLTV /stats/players", mode: "browser", url: "https://www.hltv.org/stats/players" },
  ];
  try {
    for (const t of tests) {
      const started = Date.now();
      try {
        const res = await worker.fetch({ mode: t.mode, url: t.url, timeoutMs: 180_000 });
        const ok = res.status >= 200 && res.status < 400 && !/Just a moment|Attention Required/i.test(res.body);
        console.log(`${ok ? "✓" : "✗"} ${t.name} [${t.mode}]: ${res.status} · ${res.body.length} tecken · ${Date.now() - started} ms · ${describe(res.body)}`);
      } catch (e) {
        console.log(`✗ ${t.name} [${t.mode}]: ${(e as Error).message.slice(0, 200)} (${Date.now() - started} ms)`);
      }
    }
  } finally {
    await worker.close();
  }
}

/**
 * Samma sidtyper som cs2:update hämtar (lagresultat → matchsida → kartstatistik),
 * plus Sofascore som shots:ingest gör det: startsidan först, sedan API:t.
 * Slutar med en sammanfattningsrad per källa.
 */
async function probeMatrix() {
  const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json()).catch(() => null);
  const worker = new ScraplingWorker({ profileDir: ".cache/probe-profile" });
  const tally: Record<string, { ok: number; n: number; ms: number[] }> = {};
  const get = async (src: string, mode: "http" | "browser", url: string, headers?: Record<string, string>) => {
    const t = (tally[src] ??= { ok: 0, n: 0, ms: [] });
    const started = Date.now();
    t.n++;
    try {
      const res = await worker.fetch({ mode, url, headers, timeoutMs: 120_000 });
      const ok = res.status >= 200 && res.status < 400 && !/Just a moment|Attention Required|"code":\s*403/i.test(res.body);
      if (ok) t.ok++;
      t.ms.push(Date.now() - started);
      console.log(`${ok ? "✓" : "✗"} ${src} [${mode}] ${url.replace(/^https:\/\/[^/]+/, "")}: ${res.status} · ${res.body.length} · ${Date.now() - started} ms · ${describe(res.body)}`);
      return ok ? res.body : null;
    } catch (e) {
      console.log(`✗ ${src} [${mode}] ${url}: ${(e as Error).message.slice(0, 120)}`);
      return null;
    }
  };
  try {
    const H = "https://www.hltv.org";
    const results = await get("hltv", "browser", `${H}/results?team=6667`);
    await get("hltv", "browser", `${H}/valve-ranking/teams`);
    const matchHrefs = [...new Set([...(results ?? "").matchAll(/href="(\/matches\/\d+\/[^"]+)"/g)].map((m) => m[1]))].slice(0, 3);
    for (const href of matchHrefs) {
      const page = await get("hltv", "browser", H + href);
      const stats = page?.match(/href="(\/stats\/matches\/mapstatsid\/\d+\/[^"]+)"/)?.[1];
      if (stats) await get("hltv", "browser", H + stats);
    }
    await get("hltv", "browser", `${H}/team/9565/vitality`);
    await get("sofascore", "browser", "https://www.sofascore.com/");
    const S = "https://www.sofascore.com/api/v1";
    const hdr = { Referer: "https://www.sofascore.com/", Origin: "https://www.sofascore.com" };
    await get("sofascore", "http", `${S}/unique-tournament/17/seasons`, hdr);
    await get("sofascore", "browser", `${S}/unique-tournament/17/seasons`, hdr);
    await get("sofascore", "browser", `${S}/sport/football/scheduled-events/${today}`, hdr);
  } finally {
    await worker.close();
  }
  for (const [src, t] of Object.entries(tally)) {
    const med = t.ms.sort((a, b) => a - b)[Math.floor(t.ms.length / 2)] ?? 0;
    console.log(`SUMMARY ip=${ip?.ip ?? "?"} ${src} ${t.ok}/${t.n} ok, median ${med} ms`);
  }
}

(process.argv.includes("--matrix") ? probeMatrix() : process.argv.includes("--scrapling") ? probeScrapling() : probeOpen()).then(() => process.exit(0));
