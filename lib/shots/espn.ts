// ESPN:s öppna fotbolls-API som källa för skottmodellen, i stället för
// Sofascore (som spärrar molnets IP:er). Samma siffror: 44 jämförda matcher
// 2026-12-04 gav skott lika i 43, skott på mål i 43 och hörnor i 42. ESPN har
// ingen xG; modellen i produktion använder en signal åt gången och ingen xG.
// Rent och testat; nätet sköts av scripts/shots/ingestEspn.ts.

import type { ShotTotals } from "../sofascore/parse";

/** Skottmodellens liga → ESPN:s ligakod. */
export const ESPN_LEAGUES: Record<string, string> = {
  "premier-league": "eng.1",
  laliga: "esp.1",
  allsvenskan: "swe.1",
  "europa-league": "uefa.europa",
};

export const ESPN_SOCCER = "https://site.api.espn.com/apis/site/v2/sports/soccer";

export type EspnStatus = "scheduled" | "live" | "finished" | "postponed" | "cancelled";

export interface EspnFixture {
  eventId: string;
  kickoffAt: Date;
  status: EspnStatus;
  home: { id: string; name: string };
  away: { id: string; name: string };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function statusOf(type: Json): EspnStatus {
  const name = str(type.name).toUpperCase();
  if (name.includes("POSTPONED")) return "postponed";
  if (/CANCEL|ABANDON|FORFEIT/.test(name)) return "cancelled";
  if (type.state === "post") return type.completed === false ? "cancelled" : "finished";
  if (type.state === "in") return "live";
  return "scheduled";
}

/** `/scoreboard?dates=YYYYMM` → matcherna. Händelser utan två lag hoppas över. */
export function parseSoccerScoreboard(json: unknown): EspnFixture[] {
  const out: EspnFixture[] = [];
  for (const e of arr(obj(json).events)) {
    const ev = obj(e);
    const comp = obj(arr(ev.competitions)[0]);
    const sides = arr(comp.competitors).map(obj);
    const home = sides.find((c) => c.homeAway === "home");
    const away = sides.find((c) => c.homeAway === "away");
    const kickoff = new Date(str(ev.date));
    if (!home || !away || !str(ev.id) || Number.isNaN(kickoff.getTime())) continue;
    const team = (c: Json) => ({ id: str(obj(c.team).id), name: str(obj(c.team).displayName) });
    out.push({ eventId: str(ev.id), kickoffAt: kickoff, status: statusOf(obj(obj(comp.status).type)), home: team(home), away: team(away) });
  }
  return out;
}

/** `/summary?event=` → lagstatistiken i samma form som Sofascore-tolkningen, eller null. */
export function parseSoccerStats(json: unknown): ShotTotals | null {
  const teams = arr(obj(obj(json).boxscore).teams).map(obj);
  const side = (s: "home" | "away") => teams.find((t) => t.homeAway === s);
  const home = side("home");
  const away = side("away");
  if (!home || !away) return null;
  const stat = (t: Json, name: string): number | null => {
    const s = arr(t.statistics).map(obj).find((x) => x.name === name);
    const n = s ? Number(str(s.displayValue)) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const totals: ShotTotals = {
    homeShots: stat(home, "totalShots"),
    awayShots: stat(away, "totalShots"),
    homeSot: stat(home, "shotsOnTarget"),
    awaySot: stat(away, "shotsOnTarget"),
    homeCorners: stat(home, "wonCorners"),
    awayCorners: stat(away, "wonCorners"),
    homeXg: null,
    awayXg: null,
    homePossession: stat(home, "possessionPct"),
    awayPossession: stat(away, "possessionPct"),
  };
  return totals.homeShots == null && totals.homeCorners == null ? null : totals;
}
