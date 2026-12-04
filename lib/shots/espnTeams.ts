// Kopplar ESPN:s lag till skott-DB:ns lag-id (ss_t_<Sofascore-id>), så att
// lagens ratings fortsätter när källan byts. Kopplingen byggs ur historiken:
// samma liga, avspark inom 2 h, och vid flera samtidiga matcher den rad vars
// lagnamn liknar mest. Varje match ger en röst per lag; ett lag kopplas först
// vid minst två röster och 80 % enighet. Rent och testat.

import type { EspnFixture } from "./espn";

export interface AliasRow {
  id: string;
  kickoffAt: Date;
  homeTeamId: string;
  homeTeamName: string;
  awayTeamId: string;
  awayTeamName: string;
}

const SAME_KICKOFF_MS = 2 * 3600e3;
const MOVED_MS = 36 * 3600e3;
const MIN_VOTES = 2;
const MIN_SHARE = 0.8;

const STOP = new Set(["fc", "cf", "afc", "sc", "if", "ik", "bk", "ff", "fk", "sk", "tc", "ac", "as", "cd", "ud", "rc", "rcd", "sad", "club", "de", "the", "and", "real", "united", "city", "town"]);

/** Bokstäver som NFD inte delar upp (ø, æ, ß …). */
const FOLD: Record<string, string> = { ø: "o", æ: "ae", œ: "oe", ß: "ss", đ: "d", ł: "l", ı: "i" };

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[øæœßđłı]/g, (c) => FOLD[c])
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

/** Lika ord, eller det ena början på det andra ("lyon" / "lyonnais"), minst fyra bokstäver. */
const sameWord = (x: string, y: string) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));

/** Hur lika två lagnamn är: delade ord, plus ett om de är lika efter normalisering. */
export function nameSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  const shared = ta.filter((t) => tb.some((u) => sameWord(t, u))).length;
  return shared + (ta.join(" ") === tb.join(" ") && ta.length > 0 ? 1 : 0);
}

const near = (a: Date, b: Date, ms: number) => Math.abs(a.getTime() - b.getTime()) <= ms;

/** Raden en ESPN-match motsvarar bland flera samtidiga, eller null om det inte går att avgöra. */
function pickRow(f: EspnFixture, rows: AliasRow[]): AliasRow | null {
  const cands = rows.filter((r) => near(r.kickoffAt, f.kickoffAt, SAME_KICKOFF_MS));
  if (cands.length <= 1) return cands[0] ?? null;
  const scored = cands
    .map((r) => ({ r, s: nameSimilarity(f.home.name, r.homeTeamName) + nameSimilarity(f.away.name, r.awayTeamName) }))
    .sort((a, b) => b.s - a.s);
  return scored[0].s > 0 && scored[0].s > scored[1].s ? scored[0].r : null;
}

/** ESPN-lag-id → skott-DB:ns lag-id, för lag med tillräckligt många samstämmiga matcher. */
export function buildAliases(espn: EspnFixture[], rows: AliasRow[]): Map<string, { teamId: string; name: string }> {
  const votes = new Map<string, { name: string; to: Map<string, number> }>();
  const vote = (espnId: string, name: string, teamId: string) => {
    const v = votes.get(espnId) ?? { name, to: new Map<string, number>() };
    v.to.set(teamId, (v.to.get(teamId) ?? 0) + 1);
    votes.set(espnId, v);
  };
  for (const f of espn) {
    const r = pickRow(f, rows);
    if (!r) continue;
    vote(f.home.id, f.home.name, r.homeTeamId);
    vote(f.away.id, f.away.name, r.awayTeamId);
  }
  const out = new Map<string, { teamId: string; name: string }>();
  for (const [espnId, v] of votes) {
    const total = [...v.to.values()].reduce((a, b) => a + b, 0);
    const [teamId, n] = [...v.to.entries()].sort((a, b) => b[1] - a[1])[0];
    if (n >= MIN_VOTES && n / total >= MIN_SHARE) out.set(espnId, { teamId, name: v.name });
  }
  return out;
}

/** Befintlig rad för samma lag med avspark inom 36 h (en flyttad match), närmast först. */
export function findExisting(f: EspnFixture, homeTeamId: string, awayTeamId: string, rows: AliasRow[]): string | null {
  const hits = rows
    .filter((r) => r.homeTeamId === homeTeamId && r.awayTeamId === awayTeamId && near(r.kickoffAt, f.kickoffAt, MOVED_MS))
    .sort((a, b) => Math.abs(a.kickoffAt.getTime() - f.kickoffAt.getTime()) - Math.abs(b.kickoffAt.getTime() - f.kickoffAt.getTime()));
  return hits[0]?.id ?? null;
}

/**
 * Får en ny espn_-rad skapas? Inte om ett av lagen saknar koppling och det
 * redan finns en rad med samma avspark i ligan — då är det troligen samma
 * match under ett lagnamn vi inte känner igen, och en ny rad skulle räknas dubbelt.
 */
export function mayCreate(f: EspnFixture, homeMapped: boolean, awayMapped: boolean, rows: AliasRow[]): boolean {
  if (homeMapped && awayMapped) return true;
  return !rows.some((r) => near(r.kickoffAt, f.kickoffAt, SAME_KICKOFF_MS));
}
