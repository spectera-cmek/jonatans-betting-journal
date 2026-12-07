// Valves regionala ranking (VRS) från GitHub — samma lista som HLTV:s
// "Valve ranking"-sida, publicerad månadsvis i
// ValveSoftware/counter-strike_regional_standings (live/<år>/standings_global_*.md).
// Topp N blir bevakade lag, som applyRanking gjorde med HLTV-sidan.

import type { PrismaClient } from ".prisma/cs2-client";
import { matchTeam } from "../propsMatch";

export const VRS_REPO = "ValveSoftware/counter-strike_regional_standings";

export interface VrsRow {
  rank: number;
  points: number;
  name: string;
  roster: string[];
}

/** Tabellraderna "| 1 | 1960 | MOUZ | PR, Spinx, … | [details](…) |". */
export function parseVrs(md: string): VrsRow[] {
  const out: VrsRow[] = [];
  for (const line of md.split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5 || !/^\d+$/.test(cells[1] ?? "")) continue;
    out.push({
      rank: Number(cells[1]),
      points: Number(cells[2]),
      name: cells[3],
      roster: cells[4] ? cells[4].split(",").map((p) => p.trim()).filter(Boolean) : [],
    });
  }
  return out;
}

/** Senaste globala VRS-filen: { år, filnamn, datum "YYYY_MM_DD" }. */
export async function latestVrsFile(fetchText: (url: string) => Promise<string>, now: Date): Promise<{ year: number; file: string; date: string } | null> {
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() - 1]) {
    let list: Array<{ name: string }>;
    try {
      list = JSON.parse(await fetchText(`https://api.github.com/repos/${VRS_REPO}/contents/live/${year}`));
    } catch {
      continue;
    }
    const files = list.map((f) => f.name.match(/^standings_global_(\d{4}_\d{2}_\d{2})\.md$/)).filter((m): m is RegExpMatchArray => !!m);
    if (files.length === 0) continue;
    const best = files.sort((a, b) => b[1].localeCompare(a[1]))[0];
    return { year, file: best[0], date: best[1] };
  }
  return null;
}

/** Topp `topN` bevakas, övriga slutar bevakas. Lag som inte finns i databasen loggas och hoppas över. */
export async function applyVrs(db: PrismaClient, rows: VrsRow[], topN: number, dryRun: boolean): Promise<{ tracked: number; unknown: string[] }> {
  const teams = await db.cs2Team.findMany({ select: { id: true, name: true } });
  const top = rows.filter((r) => r.rank <= topN);
  const unknown: string[] = [];
  const matched: Array<{ id: number; row: VrsRow }> = [];
  const used = new Set<number>();
  for (const r of top) {
    const id = matchTeam(r.name, teams.filter((t) => !used.has(t.id)));
    if (id == null) unknown.push(r.name);
    else {
      used.add(id);
      matched.push({ id, row: r });
    }
  }
  if (!dryRun && matched.length >= topN / 2) {
    await db.cs2Team.updateMany({ where: { tracked: true, id: { notIn: matched.map((m) => m.id) } }, data: { tracked: false } });
    for (const m of matched) await db.cs2Team.update({ where: { id: m.id }, data: { rank: m.row.rank, rankPoints: m.row.points, tracked: true } });
  }
  return { tracked: matched.length, unknown };
}
