// Källfelen: priser i arkivet som inte kan stämma. Körs match för match, före prissättningen.

import type { Side } from "../marketKey";
import { allCloses, median, overround, tooWide, type LineRow } from "./rows";

/* ------------------------------ trasiga priser ---------------------------- */

const SAME_SHARE = 0.7;
const lineKey = (r: LineRow) => `${r.fixtureId} ${r.book} ${r.row} ${r.period} ${r.line}`;
const SAME_MIN_PLAYERS = 3;
// Tre spelare kan ha samma pris av en slump. Så många spelare, eller så många linjer, är ett fel i hela utbudet.
const WHOLE_BOOK_PLAYERS = 5;
const WHOLE_BOOK_LINES = 2;
// Ett gemensamt pris härifrån och uppåt är bolagets tak, inte ett fel i hela utbudet.
const CAP_PRICE = 8;

// Handikappmarknad → vinnarmarknaden den måste stämma med, och minsta linje som går att pröva.
// Rundor -1,5 är nästan samma sak som att vinna kartan, så marginalen kan vända på dem.
const WINNER_OF: Record<string, { row: string; minLine: number }> = {
  "cs2.maphandicap": { row: "cs2.h2h", minLine: 0 },
  "cs2.roundhandicap": { row: "cs2.mapwinner", minLine: 2.5 },
};

/**
 * OddsPapi har i en del CS2-matcher handikappet med omvänt tecken. Att vinna med
 * -1,5 kan inte vara troligare än att vinna, och +1,5 inte mindre troligt.
 */
function reversedHandicaps(rows: LineRow[]): Set<string> {
  const winners = new Map<string, number[]>();
  const key = (...parts: string[]) => parts.join(" ");
  for (const r of rows) {
    if (!Object.values(WINNER_OF).some((w) => w.row === r.row)) continue;
    for (const s of r.sides) {
      if (s.close === null) continue;
      for (const book of [r.book, "*"]) {
        const k = key(r.fixtureId, book, r.row, r.period, s.side);
        winners.set(k, [...(winners.get(k) ?? []), s.close]);
      }
    }
  }
  const bad = new Set<string>();
  for (const r of rows) {
    const winner = WINNER_OF[r.row];
    if (!winner || r.line === null || Math.abs(r.line) < winner.minLine) continue;
    for (const s of r.sides) {
      const line = s.side === "home" ? r.line : -r.line;
      const prices =
        winners.get(key(r.fixtureId, r.book, winner.row, r.period, s.side)) ??
        winners.get(key(r.fixtureId, "*", winner.row, r.period, s.side));
      if (s.close === null || !prices) continue;
      const win = [...prices].sort((a, b) => a - b)[Math.floor(prices.length / 2)];
      if (line < 0 ? s.close <= win : s.close >= win) bad.add(key(r.fixtureId, r.book, r.row, r.period));
    }
  }
  return bad;
}

// Handikappmarknad → vinnarmarknaden, som är samma spel som handikapp -0,5.
const HANDICAP_WINNER: Record<string, string> = { "football.ah": "football.h2h", "nba.handicap": "nba.h2h" };
// Så mycket får hemmasannolikheten falla av brus. Unibets riktiga NBA-matcher når 0,07 (mätt 2026-12).
const HANDICAP_SLACK = 0.08;

/**
 * Hemmalagets sannolikhet kan inte falla när dess handikapp ökar. Faller den har
 * bolaget fel tecken på någon linje. Ger "<match> <bolag> <marknad>".
 */
function fallingHandicaps(rows: LineRow[]): string[] {
  const handicaps = new Set(Object.keys(HANDICAP_WINNER));
  const winners = new Set(Object.values(HANDICAP_WINNER));
  const groups = new Map<string, { market: string | null; points: [handicap: number, home: number][] }>();
  for (const r of rows) {
    if (!handicaps.has(r.row) && !winners.has(r.row)) continue;
    const closes = allCloses(r);
    const home = r.sides.findIndex((s) => s.side === "home");
    if (!closes || home < 0 || tooWide(closes)) continue;
    const key = `${r.fixtureId} ${r.book} ${r.sport} ${r.period}`;
    const group = groups.get(key) ?? { market: null, points: [] };
    if (handicaps.has(r.row)) group.market = `${r.fixtureId} ${r.book} ${r.row}`;
    group.points.push([handicaps.has(r.row) ? r.line! : -0.5, 1 / closes[home] / overround(closes)]);
    groups.set(key, group);
  }
  const bad = new Set<string>();
  for (const { market, points } of groups.values()) {
    if (!market) continue;
    // Samma handikapp två gånger (-0,5 och vinnaren) ska ge samma sannolikhet.
    const falls = points.some(([h, p]) =>
      points.some(([higher, q]) => (higher > h && p - q > HANDICAP_SLACK) || (higher === h && Math.abs(p - q) > HANDICAP_SLACK)),
    );
    if (falls) bad.add(market);
  }
  return [...bad];
}

/**
 * Kastar priser som inte kan stämma: linjer där nästan alla spelare har samma pris, och
 * handikapp med omvänt tecken. Delar minst fem spelare priset, eller är minst två linjer
 * likadana, kastas bolagets alla spelarlinjer i matchen. Bolagets takpris räknas inte dit.
 */
export function dropBroken(rows: LineRow[]): { rows: LineRow[]; dropped: string[]; handicaps: string[] } {
  const prices = new Map<string, { match: string; line: string; values: number[] }>();
  for (const r of rows) {
    if (r.subject !== "player") continue;
    for (const s of r.sides) {
      if (s.close === null) continue;
      const key = [r.fixtureId, r.book, r.row, r.period, r.line, s.side].join("|");
      const group = prices.get(key) ?? { match: `${r.fixtureId} ${r.book}`, line: lineKey(r), values: [] };
      group.values.push(s.close);
      prices.set(key, group);
    }
  }
  const broken = new Set<string>();
  const lines = new Set<string>();
  // Över och under på samma linje är en linje: delar spelarna det ena priset delar de oftast det andra.
  const shared = new Map<string, Set<string>>();
  for (const { match, line, values } of prices.values()) {
    if (values.length < SAME_MIN_PLAYERS) continue;
    const counts = new Map<number, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    const [price, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (count / values.length < SAME_SHARE) continue;
    lines.add(line);
    if (price >= CAP_PRICE) continue;
    const same = shared.get(match) ?? new Set();
    shared.set(match, same.add(line));
    if (count >= WHOLE_BOOK_PLAYERS || same.size >= WHOLE_BOOK_LINES) broken.add(match);
  }
  const reversed = reversedHandicaps(rows);
  const handicaps = fallingHandicaps(rows);
  const falling = new Set(handicaps);
  return {
    rows: rows.filter(
      (r) =>
        !(r.subject === "player" && (broken.has(`${r.fixtureId} ${r.book}`) || lines.has(lineKey(r)))) &&
        !reversed.has(`${r.fixtureId} ${r.book} ${r.row} ${r.period}`) &&
        !falling.has(`${r.fixtureId} ${r.book} ${r.row}`),
    ),
    // En linje i en match som ändå kastas behöver inte nämnas.
    dropped: [...broken, ...[...lines].filter((c) => !broken.has(c.split(" ").slice(0, 2).join(" "))), ...reversed, ...handicaps].sort(),
    handicaps: handicaps.sort(),
  };
}

/* -------------------------------- avvikare -------------------------------- */

// Så här långt i logit från de andra bolagen slutar vanlig oenighet: 99 av 100
// fotbollslinjer och alla NBA-linjer ligger inom ungefär 1,4 respektive 0,4 (mätt 2026-12).
// Ensidiga priser har marginalen kvar, och skillnader i den ser ut som avvikelser.
const OUTLIER_LOGIT = 0.7;
const ONE_SIDED_LOGIT = 1.0;
const MIN_OTHERS = 2;

// Bolag som hämtar priserna från samma källa (Kambi): samma odds på 31-99 % av
// deras gemensamma linjer, mot högst 6 % för andra par (mätt 2026-12).
const SAME_SOURCE = [new Set(["expekt.se", "svenskaspel", "unibet.se"])];
// Så nära varandra räknas deras priser som ett och samma.
const SAME_ODDS = 1.05;
const TIE = 1e-9;

/** Logit för över- eller hemmasidans sannolikhet, delad med S när båda sidor finns. */
function sideLogit(r: LineRow): number | null {
  let p: number;
  if (r.sides.length === 1) {
    const close = r.sides[0].close;
    if (close === null) return null;
    p = 1 / close;
  } else {
    const closes = allCloses(r);
    if (!closes) return null;
    p = 1 / closes[0] / overround(closes);
  }
  p = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(p / (1 - p));
}

const marketOf = (r: LineRow) => `${r.fixtureId} ${r.book} ${r.row} ${r.period}${r.subject && r.subject !== "player" ? ` ${r.subject}` : ""}`;

interface Price {
  row: LineRow;
  value: number;
}

/** En röst på en linje: ett bolag, eller flera från samma källa med samma pris. */
interface Vote {
  value: number;
  prices: Price[];
}

function sameOdds(a: LineRow, b: LineRow): boolean {
  return (
    SAME_SOURCE.some((source) => source.has(a.book) && source.has(b.book)) &&
    a.sides.every((s) => {
      const other = b.sides.find((x) => x.side === s.side)?.close;
      return !!s.close && !!other && Math.max(s.close, other) / Math.min(s.close, other) <= SAME_ODDS;
    })
  );
}

/** Priser som hänger ihop, också via ett tredje, blir en röst. Ordningen spelar ingen roll. */
function votes(prices: Price[]): Vote[] {
  let groups: Price[][] = [];
  for (const price of prices) {
    const joins = (g: Price[]) => g.some((other) => sameOdds(price.row, other.row));
    groups = [...groups.filter((g) => !joins(g)), [price, ...groups.filter(joins).flat()]];
  }
  return groups.map((group) => ({ value: median(group.map((p) => p.value)), prices: group }));
}

const limitOf = (vote: Vote) => (vote.prices[0].row.sides.length === 1 ? ONE_SIDED_LOGIT : OUTLIER_LOGIT);

/**
 * Hur långt rösten ligger från de andra, minus vad linjen tål, eller null om den
 * inte går att jämföra. Det krävs två andra röster. En mot en prövas bara när
 * någon av dem är flera bolag: annars hade de räknats som ett facit.
 */
function excess(vote: Vote, all: Vote[]): number | null {
  const others = all.filter((v) => !v.prices.some((p) => vote.prices.some((q) => q.row.book === p.row.book)));
  const merged = [vote, ...others].some((v) => v.prices.length > 1);
  if (others.length < MIN_OTHERS && !(others.length === 1 && merged)) return null;
  return Math.abs(vote.value - median(others.map((v) => v.value))) - limitOf(vote);
}

/** Samma linje hos olika bolag. Ensidiga jämförs bara med ensidiga. */
function sameLines(rows: LineRow[]): Price[][] {
  const lines = new Map<string, Price[]>();
  for (const r of rows) {
    const value = sideLogit(r);
    if (value === null) continue;
    const line = [r.fixtureId, r.row, r.period, r.subject, r.name, r.line, r.sides.length === 1 ? r.sides[0].side : "båda"].join("|");
    lines.set(line, [...(lines.get(line) ?? []), { row: r, value }]);
  }
  return [...lines.values()];
}

/**
 * Hur långt varje bolags pris ligger från de andras på samma linje, minus vad
 * linjen tål: över noll är en avvikelse. Per bolag och marknad. Linjerna i
 * `stray` räknas inte bland de andra, så att ett bolags fel inte fäller resten.
 */
export function lineDeviations(rows: LineRow[], stray: Set<LineRow> = new Set()): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const prices of sameLines(rows)) {
    const all = votes(prices);
    const sound = all.filter((v) => !v.prices.some((p) => stray.has(p.row)));
    for (const vote of all) {
      const over = excess(vote, sound);
      if (over === null) continue;
      for (const { row } of vote.prices) out.set(marketOf(row), [...(out.get(marketOf(row)) ?? []), over]);
    }
  }
  return out;
}

/**
 * Linjer som ensamma avviker. Den värsta tas först och resten prövas om, så att
 * ett grovt fel inte drar med sig dem som är överens. Ligger flera lika illa till
 * (en mot en, två mot två) vet ingen vem som har rätt: alla kastas.
 */
function strayLines(rows: LineRow[]): Set<LineRow> {
  const stray = new Set<LineRow>();
  for (const prices of sameLines(rows)) {
    let left = votes(prices);
    for (;;) {
      const over = left.map((vote) => excess(vote, left) ?? 0);
      const worst = Math.max(0, ...over);
      if (worst <= 0) break;
      const out = left.filter((_, i) => over[i] >= worst - TIE);
      for (const vote of out) for (const { row } of vote.prices) stray.add(row);
      left = left.filter((vote) => !out.includes(vote));
    }
  }
  return stray;
}

/**
 * Bolagets egna över-linjer per bolag och marknad: för varje spelare eller lag
 * med minst två linjer, hur mycket troligare en högre linje är än en lägre.
 * Över 0,5 kan aldrig vara mindre troligt än över 1,5.
 */
export function ladderContradictions(rows: LineRow[]): Map<string, number[]> {
  const ladders = new Map<string, { key: string; lines: [line: number, value: number][] }>();
  for (const r of rows) {
    const value = r.sides[0]?.side === "over" && r.line !== null ? sideLogit(r) : null;
    if (value === null) continue;
    const id = `${marketOf(r)}|${r.name}`;
    const ladder = ladders.get(id) ?? { key: marketOf(r), lines: [] };
    ladder.lines.push([r.line!, value]);
    ladders.set(id, ladder);
  }
  const out = new Map<string, number[]>();
  for (const { key, lines } of ladders.values()) {
    if (lines.length < 2) continue;
    let lowest = Infinity;
    let worst = 0;
    for (const [, value] of lines.sort((a, b) => a[0] - b[0])) {
      worst = Math.max(worst, value - lowest);
      lowest = Math.min(lowest, value);
    }
    out.set(key, [...(out.get(key) ?? []), worst]);
  }
  return out;
}

/**
 * Tvåsidiga spelarlinjer mot andra bolags linjer som kräver minst dubbelt så
 * många (över 0,5 mot över 1,5): hur mycket troligare deras högre linje är än
 * bolagets lägre. Fångar fel märkta linjer som inget annat bolag har.
 */
export function shiftedLines(rows: LineRow[]): Map<string, number[]> {
  const players = new Map<string, (Price & { needs: number })[]>();
  for (const r of rows) {
    const value = r.subject === "player" && r.sides.length === 2 && r.line !== null ? sideLogit(r) : null;
    if (value === null) continue;
    const id = [r.fixtureId, r.row, r.period, r.name].join("|");
    players.set(id, [...(players.get(id) ?? []), { row: r, needs: Math.floor(r.line!) + 1, value }]);
  }
  const out = new Map<string, number[]>();
  for (const lines of players.values()) {
    for (const mine of lines) {
      const higher = lines.filter((l) => l.row.book !== mine.row.book && l.needs >= 2 * mine.needs);
      // Kopior av samma pris på samma linje är en röst.
      const values = [...new Set(higher.map((l) => l.needs))].flatMap((needs) => votes(higher.filter((l) => l.needs === needs)).map((v) => v.value));
      if (values.length < MIN_OTHERS) continue;
      const key = marketOf(mine.row);
      out.set(key, [...(out.get(key) ?? []), median(values) - mine.value]);
    }
  }
  return out;
}

/**
 * Källfel: fel linje eller ombytta lag. Tre prov, vart och ett för sig: andra
 * bolags pris på samma linje, bolagets egna stegar och andras högre linjer.
 * Faller minst hälften av de jämförbara i ett prov kastas bolagets hela marknad
 * (för lagmarknader laget) i matchen. En linje som ensam avviker från andra
 * bolags kastas alltid. Tar raderna för en match, efter dropBroken.
 */
export function dropOutliers(rows: LineRow[]): { rows: LineRow[]; dropped: string[]; droppedLines: string[] } {
  const failing = (checked: Map<string, number[]>, limit: number) =>
    [...checked].filter(([, list]) => {
      const off = list.filter((d) => d > limit).length;
      return off > 0 && off * 2 >= list.length;
    });
  const stray = strayLines(rows);
  const bad = new Set(
    [
      ...failing(lineDeviations(rows, stray), 0),
      ...failing(ladderContradictions(rows), OUTLIER_LOGIT),
      // Den lägre linjen ska vara klart troligare, inte bara lika trolig.
      ...failing(shiftedLines(rows), -OUTLIER_LOGIT),
    ].map(([key]) => key),
  );
  return {
    rows: rows.filter((r) => !bad.has(marketOf(r)) && !stray.has(r)),
    dropped: [...bad].sort(),
    // Linjer i en marknad som ändå kastas behöver inte nämnas.
    droppedLines: [...stray].map(marketOf).filter((key) => !bad.has(key)).sort(),
  };
}
