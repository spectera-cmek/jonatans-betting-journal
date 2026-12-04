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
  { name: "FotMob API", url: "https://www.fotmob.com/api/leagues?id=47" },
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

(process.argv.includes("--scrapling") ? probeScrapling() : probeOpen()).then(() => process.exit(0));
