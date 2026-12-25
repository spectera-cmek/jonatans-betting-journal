// Det dagliga jobbet: vilka tidsfönster som ska hämtas, vilka matcher som behålls, och vad som är dags.

import { readdirSync } from "node:fs";
import path from "node:path";
import type { OpFixture } from "../oddspapi";
import type { FixtureRow } from "./archive";
import { COMPETITIONS, SPORT_ID } from "./config";
import { toFixtureRow } from "./fetch";
import { linkFixture, type OwnBet } from "./link";

const HOUR = 3600_000;
// /fixtures utan sport tar högst två dygn per anrop.
const WINDOW_MS = 47 * HOUR;
const MAX_WINDOWS = 5;
// En match som pågick vid förra körningen måste läsas igen för att räknas som spelad.
const LOOKBACK_MS = 12 * HOUR;

/** Fönstren för matchlistan, äldst först och utan glapp. Räcker fem inte till nu tas resten nästa körning. */
export function dailyWindows(lastUntil: Date, now: Date): { from: Date; to: Date }[] {
  const end = now.getTime();
  const windows: { from: Date; to: Date }[] = [];
  for (let from = Math.min(lastUntil.getTime(), end) - LOOKBACK_MS; from < end && windows.length < MAX_WINDOWS; ) {
    const to = Math.min(from + WINDOW_MS, end);
    windows.push({ from: new Date(from), to: new Date(to) });
    from = to;
  }
  return windows;
}

/** Hit är matchlistorna hämtade: matcher/senast.json, före första körningen den äldsta dagen i matcher/hamtat.json. */
export function lastUntil(latest: { until: string } | null, lists: Record<string, string> | null): Date {
  const text = latest?.until ?? Object.values(lists ?? {}).sort()[0];
  if (!text) throw new Error("inga matchlistor, kör dataset:fetch -- --lists först");
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) throw new Error("tiden i matcher/senast.json går inte att tolka");
  return at;
}

/** true när en första skrivning av priser är gjord för hand. En ångrad räknas inte. */
export function mayWritePrices(root: string): boolean {
  try {
    return readdirSync(path.join(root, "skrivet")).some((f) => f.endsWith(".json") && !f.endsWith(".angrad.json"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/** Kostnadstabellen räknas om vid veckans första körning. Då hinner en missad måndag tas igen. */
export function weeklyDue(costAt: string | undefined, now: Date): boolean {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return !costAt || new Date(costAt) < monday;
}

/** Spelarnamnen förnyas vid månadens första körning. */
export function namesDue(fetchedAt: Date | null, now: Date): boolean {
  return !fetchedAt || fetchedAt.getMonth() !== now.getMonth() || fetchedAt.getFullYear() !== now.getFullYear();
}

/** Ett svar för alla sporter fördelat på listfilerna. Fotboll utanför tävlingarna blir "egen" och ska sållas med ownMatches. */
export function sortFixtures(found: OpFixture[], tournaments: Map<string, number>): Map<string, FixtureRow[]> {
  const lists = new Map<string, FixtureRow[]>();
  for (const f of found) {
    const known = COMPETITIONS.find(
      (c) => SPORT_ID[c.sport] === f.sportId && (c.sport === "cs2" || tournaments.get(c.key) === f.tournamentId),
    );
    if (!known && f.sportId !== SPORT_ID.football) continue;
    const key = known?.key ?? "egen";
    const row = toFixtureRow(f, known?.sport ?? "football", key);
    if (row) lists.set(key, [...(lists.get(key) ?? []), row]);
  }
  return lists;
}

/** Kandidaterna som ett eget spel pekar på. known är matcherna i tävlingarna: hör spelet dit räknas det inte här. */
export function ownMatches(bets: OwnBet[], known: FixtureRow[], candidates: FixtureRow[]): FixtureRow[] {
  const all = [...known, ...candidates];
  const ids = new Set(
    bets.flatMap((b) => {
      const linked = linkFixture(b, all);
      return linked.ok ? [linked.fixture.fixtureId] : [];
    }),
  );
  return candidates.filter((f) => ids.has(f.fixtureId));
}

/** Sista raden från price-bets, som det står i jobbets slutrad. */
export function pricedText(lastLine: string): string {
  const written = /^Skrev (\d+) av/.exec(lastLine);
  if (written) return `${written[1]} spel fick pris`;
  const dry = /(\d+) spel skulle få pris/.exec(lastLine);
  return dry ? `${dry[1]} spel kan få pris (inget skrivet)` : "inga priser räknade";
}
