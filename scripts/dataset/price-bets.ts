/**
 * Rättvisa priser på egna singlar ur odds-arkivet. Torrkörning om inget annat sägs.
 *
 *   npm run dataset:price-bets                        # räknar och skriver csv/mina-spel.csv
 *   npm run dataset:price-bets -- --spel <fil>        # spelen ur en lokal kopia i stället för databasen (skapas om den saknas)
 *   npm run dataset:price-bets -- --confirm           # skriver priserna på spelen
 *   npm run dataset:price-bets -- --undo <logg.json>  # tar bort det en körning skrev
 *   npm run dataset:price-bets -- --undo alla         # tar bort det alla körningar skrev, nyast först
 *   --dag                                             # dagsjobbet: skriver bara om det redan är gjort för hand
 *   flagga: --user <namn> (annars jonatan)
 *
 * Varje skrivning loggas i skrivet/ med vem som skrev. Efter en ångring skriver dagsjobbet inget
 * förrän --confirm har körts igen. Slutkoder: 0 = klart. 1 = fel, eller CS2-databasen svarade inte.
 */
import { config } from "dotenv";
config({ path: ".env.local" });
config();
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { BET_SPORTS } from "../../lib/betScope";
import { KAMBI_BOOKMAKER } from "../../lib/cs2/kambi";
import { archiveRoot, optionalJson, readJson, requireJson, writeJson, writeText, type FixtureRow } from "../../lib/dataset/archive";
import type { DsSport } from "../../lib/dataset/config";
import { mayWritePrices } from "../../lib/dataset/daily";
import { felText } from "../../lib/dataset/fetch";
import { cs2KillRows, isTrueSingle, linkFixture, priceBet, type Cs2LineInput, type MatchData, type OwnBet, type Priced } from "../../lib/dataset/link";
import { files, listMatches, matchSources, readFixtures, readMatch, type MatchRead } from "../../lib/dataset/match";
import type { Calibration } from "../../lib/dataset/price";
import { cell, median } from "../../lib/dataset/rows";
import { logFile, openLogs, stoppedText, undoAll, undoFile, writePrices, type WriteLog } from "../../lib/dataset/writePrices";

const SINCE = new Date("2026-01-01T00:00:00Z");
const SPORTS: DsSport[] = ["football", "nba", "cs2"];
const EXTREMES = 10;

const log = (s: string) => console.log(s);
const root = archiveRoot();
const inArchive = (...parts: string[]) => path.join(root, ...parts);

type Bet = OwnBet & { closingSource: string | null; updatedAt: Date };

interface Data {
  userId: string;
  bets: Bet[];
  lines: Cs2LineInput[];
}

/* -------------------------------- underlag -------------------------------- */

const fixtures: FixtureRow[] = SPORTS.flatMap((sport) => readFixtures(root, sport));
const cs2Matches = new Map(
  (optionalJson<{ fixtureId: string; id: number }[]>(inArchive("facit", "cs2-matcher.json")) ?? []).map((l) => [l.fixtureId, l.id]),
);

async function readUser(username: string): Promise<string> {
  const { prisma } = await import("../../lib/db");
  return (await prisma.user.findFirstOrThrow({ where: { username }, select: { id: true } })).id;
}

/** Egna singlar sedan årsskiftet. Bara kolumnerna som behövs: databasen har ett överföringstak. */
async function readBets(userId: string): Promise<Bet[]> {
  const { prisma } = await import("../../lib/db");
  return prisma.bet.findMany({
    where: {
      userId,
      betType: "single",
      placedAt: { gte: SINCE },
      // NOT på en tom anteckning ger inget i SQL: de tomma måste räknas med för sig.
      OR: [{ notes: null }, { NOT: { notes: { contains: "FIKTIV", mode: "insensitive" } } }],
    },
    select: {
      id: true,
      sport: true,
      league: true,
      event: true,
      homeTeam: true,
      awayTeam: true,
      eventAt: true,
      placedAt: true,
      market: true,
      marketCategory: true,
      marketScope: true,
      selection: true,
      selectionSide: true,
      line: true,
      betType: true,
      eventKind: true,
      odds: true,
      closingOdds: true,
      closingSource: true,
      boosted: true,
      legs: true,
      bookmaker: true,
      updatedAt: true,
    },
    orderBy: [{ placedAt: "asc" }, { id: "asc" }],
  });
}

/** Satt när CS2-databasen inte svarade: då saknas bara kills-linjerna, men körningen slutar med 1. */
let cs2Down = "";

/** Unibets kills- och headshotslinjer för matcherna med egna spel. */
async function readLines(bets: Bet[]): Promise<Cs2LineInput[]> {
  const matchIds = [
    ...new Set(
      bets.flatMap((b) => {
        const link = BET_SPORTS[b.sport ?? ""] === "cs2" && isTrueSingle(b) ? linkFixture(b, fixtures) : null;
        const id = link?.ok ? cs2Matches.get(link.fixture.fixtureId) : undefined;
        return id === undefined ? [] : [id];
      }),
    ),
  ];
  if (!matchIds.length) return [];
  const { cs2Prisma, hasCs2Db } = await import("../../lib/cs2Db");
  if (!hasCs2Db()) {
    log("CS2_DATABASE_URL saknas: Unibets kills-linjer är inte med.");
    return [];
  }
  try {
    const lines = await cs2Prisma.cs2Line.findMany({
      where: { matchId: { in: matchIds }, bookmaker: KAMBI_BOOKMAKER, market: { in: ["kills", "headshots"] }, scope: { in: ["map1", "map2", "map3"] } },
      select: { matchId: true, market: true, scope: true, playerId: true, line: true, overOdds: true, underOdds: true, createdAt: true },
    });
    const ids = [...new Set(lines.flatMap((l) => l.playerId ?? []))];
    const players = await cs2Prisma.cs2Player.findMany({ where: { id: { in: ids } }, select: { id: true, nickname: true } });
    const nickname = new Map(players.map((p) => [p.id, p.nickname]));
    return lines.flatMap((l) => {
      const player = l.playerId === null ? undefined : nickname.get(l.playerId);
      if (!player || l.line === null || l.overOdds === null || l.underOdds === null) return [];
      const { matchId, createdAt, overOdds, underOdds } = l;
      return [{ matchId, market: l.market as Cs2LineInput["market"], scope: l.scope as Cs2LineInput["scope"], player, line: l.line, overOdds, underOdds, createdAt }];
    });
  } catch (e) {
    cs2Down = ` CS2-databasen svarade inte (${felText(e)}): kills-linjerna är inte med.`;
    process.exitCode = 1;
    return [];
  } finally {
    await cs2Prisma.$disconnect();
  }
}

async function load(username: string, copy: string | undefined): Promise<Data> {
  const saved = copy ? readJson<Data>(copy) : null;
  if (saved) {
    return {
      userId: saved.userId,
      bets: saved.bets.map((b) => ({ ...b, placedAt: new Date(b.placedAt), eventAt: b.eventAt ? new Date(b.eventAt) : null })),
      lines: saved.lines.map((l) => ({ ...l, createdAt: new Date(l.createdAt) })),
    };
  }
  const userId = await readUser(username);
  const bets = await readBets(userId);
  const data = { userId, bets, lines: await readLines(bets) };
  if (copy && !cs2Down) writeJson(copy, data);
  return data;
}

/** Matchens rader för ett spel, eller skälet till att det inte finns några. */
function matcher(lines: Cs2LineInput[]) {
  const sources = matchSources(root);
  const calibration = requireJson<Calibration>(inArchive("matcher", "uppskattning.json"));
  const archive = new Map(SPORTS.flatMap((sport) => listMatches(root, sport)).map((m) => [m.id, m]));
  const fixture = new Map(fixtures.map((f) => [f.fixtureId, f]));
  // Bara senaste matchen sparas: alla priser för varje linje ryms inte i minnet för alla matcher.
  let last: { id: string; read: MatchRead } | null = null;

  return (bet: Bet) =>
    (fixtureId: string): MatchData | string => {
      const match = archive.get(fixtureId);
      if (!match) return "matchen har inte hämtats än";
      // Utan källans starttid kan ett livepris räknas som stängning.
      if (!match.facit) return "resultat saknas för matchen";
      if (last?.id !== fixtureId) last = { id: fixtureId, read: readMatch(sources, match, calibration, sources.catalog, true) };
      const found = last.read;
      if (!found.facit || !found.start) return "matchens filer går inte att läsa";
      if (!found.facit.sourceStart && !sources.cs2Start.has(fixtureId)) return "källans starttid saknas";
      const id = cs2Matches.get(fixtureId);
      const own = match.sport === "cs2" && id !== undefined ? lines.filter((l) => l.matchId === id) : [];
      const kills = own.length ? cs2KillRows({ ...fixture.get(fixtureId)!, start: found.start }, own, bet.placedAt) : [];
      return { rows: [...found.rows, ...kills], broken: found.broken, players: [...found.facit.players, ...found.facit.maps.flatMap((m) => m.players)] };
    };
}

/* -------------------------------- utskrift -------------------------------- */

interface Result {
  bet: Bet;
  sport: string;
  fixtureId: string | null;
  priced: Priced;
}

const decimal = (n: number, digits = 1) => n.toFixed(digits).replace(".", ",");
const percent = (n: number) => `${n >= 0 ? "+" : ""}${decimal(n * 100)} %`;
const clvOf = (odds: number, fair: number) => odds / fair - 1;

function spread(values: number[]): string {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, values.length - 1));
  return `n ${values.length}, snitt ${percent(mean)}, median ${percent(median(values))}, spridning ${decimal(sd * 100)} %`;
}

function tally<T>(items: T[], key: (item: T) => string): [string, number][] {
  const count = new Map<string, number>();
  for (const item of items) count.set(key(item), (count.get(key(item)) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function describe({ priced, bet }: Result): string {
  const hit = priced.hit;
  const line = hit ? [hit.row, hit.period, hit.side, hit.line ?? "", hit.name ?? ""].join(" ") : "";
  const price = priced.ok ? `${priced.price.closingSource} ${priced.price.raw} -> ${priced.price.closingOdds}` : `${priced.book} ${priced.raw}, bästa vid läggningen ${priced.best ?? "-"}`;
  return `${bet.id} ${bet.placedAt.toISOString().slice(0, 10)} ${bet.event} | ${bet.selection} @ ${bet.odds} | ${line} | ${price}`;
}

function report(results: Result[], closed: { source: string; ratio: number }[]): void {
  const singles = results.filter((r) => isTrueSingle(r.bet));
  const priced = results.flatMap((r) => (r.priced.ok ? [{ r, price: r.priced.price }] : []));
  log(
    `\n${results.length} spel med speltypen singel, ${singles.length} med högst ett ben. ` +
      `Match hittad för ${singles.filter((r) => r.fixtureId).length}, pris för ${priced.length}.`,
  );
  const kind = (source: string) => (source.startsWith("fair:") ? "uppmätt" : "uppskattat");
  const group = (x: (typeof priced)[number]) => `${x.r.sport} ${kind(x.price.closingSource)}`;
  log("\nPris per sport och sort");
  for (const [key, n] of tally(priced, group)) log(`  ${key.padEnd(22)} ${n}`);
  log("\nPris per källa");
  for (const [key, n] of tally(priced, (x) => `${x.r.sport} ${x.price.closingSource}`)) log(`  ${key.padEnd(32)} ${n}`);

  const rest = results.filter((r) => !r.priced.ok);
  const reason = (r: Result) => (r.priced.ok ? "" : r.priced.reason);
  log(`\nUtan pris: ${rest.length}`);
  for (const [why, n] of tally(rest, reason)) {
    const sports = tally(rest.filter((r) => reason(r) === why), (r) => r.sport);
    log(`  ${String(n).padStart(5)}  ${why}  (${sports.map(([s, c]) => `${s} ${c}`).join(", ")})`);
  }

  const check = results.filter((r) => !r.priced.ok && r.priced.check);
  log(`\nKontrollera för hand: ${check.length}`);
  for (const r of check) log(`  ${describe(r)}`);

  log("\nCLV mot rättvist pris (spelets odds / rättvist − 1)");
  for (const [key] of tally(priced, group)) {
    log(`  ${key.padEnd(22)} ${spread(priced.filter((x) => group(x) === key).map((x) => clvOf(x.r.bet.odds, x.price.closingOdds)))}`);
  }
  log(`\nDe ${EXTREMES} mest extrema`);
  const distance = (x: (typeof priced)[number]) => Math.abs(Math.log(x.r.bet.odds / x.price.closingOdds));
  for (const x of [...priced].sort((a, b) => distance(b) - distance(a)).slice(0, EXTREMES)) {
    log(`  ${percent(clvOf(x.r.bet.odds, x.price.closingOdds))}  ${describe(x.r)}`);
  }

  const already = results.filter((r) => r.bet.closingOdds !== null);
  const sources = tally(already, (r) => r.bet.closingSource ?? "utan källa").map(([s, n]) => `${s} ${n}`);
  log(`\nHar redan stängningsodds: ${already.length} (${sources.join(", ")})`);
  for (const [source] of tally(closed, (c) => c.source)) {
    const ratios = closed.filter((c) => c.source === source).map((c) => c.ratio);
    const sorted = [...ratios].sort((a, b) => a - b);
    const q = (p: number) => decimal(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))], 3);
    log(`  mitt rättvisa / ${source}: n ${ratios.length}, median ${decimal(median(ratios), 3)}, 10-90 % ${q(0.1)}-${q(0.9)}`);
  }
}

const HEADER = [
  "id", "placerat", "sport", "liga", "match", "spel", "odds", "bolag", "matchId", "marknad", "period", "sida", "linje", "spelare",
  "rättvist", "källa", "stängning", "tid", "clv %", "skäl", "kontrollera", "lag", "bästa pris vid läggning",
];

const fixtureById = new Map(fixtures.map((f) => [f.fixtureId, f]));

/** Laget en lagtotal gäller, i arkivets namn. */
function teamName(priced: Priced): string | null {
  const hit = priced.hit;
  const fixture = hit && fixtureById.get(hit.fixtureId);
  return fixture && (hit.subject === "home" || hit.subject === "away") ? fixture[hit.subject] : null;
}

function writeCsv(results: Result[]): void {
  const records = results.map(({ bet, sport, fixtureId, priced }) => {
    const hit = priced.hit;
    const price = priced.ok ? priced.price : null;
    return [
      bet.id, bet.placedAt.toISOString(), sport, bet.league, bet.event, bet.selection, bet.odds, bet.bookmaker, fixtureId,
      hit?.row, hit?.period, hit?.side, hit?.line, hit?.name,
      price?.closingOdds, price?.closingSource, priced.ok ? priced.price.raw : priced.raw, price?.closingCapturedAt,
      price ? Math.round(clvOf(bet.odds, price.closingOdds) * 1000) / 10 : null,
      priced.ok ? null : priced.reason, !priced.ok && priced.check ? "ja" : null, teamName(priced), priced.best,
    ].map(cell).join(";");
  });
  const ok = writeText(inArchive("csv", "mina-spel.csv"), "\uFEFF" + [HEADER.join(";"), ...records].join("\r\n") + "\r\n");
  log(ok ? `\ncsv/mina-spel.csv: ${records.length} spel` : "\ncsv/mina-spel.csv är öppen i ett annat program: den skrivs nästa gång");
}

/* ----------------------------------- kör ---------------------------------- */

const SPORT_NAMES: Record<DsSport, string> = { football: "fotboll", nba: "basket", cs2: "esport" };

const logCount = (n: number) => `${n} ${n === 1 ? "logg" : "loggar"}`;

async function undo(username: string, which: string): Promise<void> {
  const { prisma } = await import("../../lib/db");
  const userId = await readUser(username);
  if (which !== "alla") {
    const r = await undoFile(prisma, which, userId);
    const left = openLogs(files(root, "skrivet")).length;
    const rest = left ? `${logCount(left)} är kvar. Ångra alla: npm run dataset:price-bets -- --undo alla` : "Inga loggar är kvar.";
    return log(`Ångrade ${r.undone} av ${r.total} priser. ${rest}`);
  }
  const r = await undoAll(prisma, inArchive("skrivet"), files(root, "skrivet"), userId);
  if (r.skipped.length) process.exitCode = 1;
  const skipped = r.skipped.length ? ` Hoppade över ${r.skipped.join(", ")}: går inte att läsa eller hör till en annan användare.` : "";
  log(`Ångrade ${r.undone} av ${r.total} priser i ${logCount(r.logs)}.${skipped}`);
}

async function run(username: string, by: WriteLog["by"] | null, copy: string | undefined): Promise<void> {
  const { userId, bets, lines } = await load(username, copy);
  const matchOf = matcher(lines);
  const closed: { source: string; ratio: number }[] = [];
  const linked = bets.map((bet, at) => {
    const link = isTrueSingle(bet) ? linkFixture(bet, fixtures) : null;
    return { bet, at, fixtureId: link?.ok ? link.fixture.fixtureId : null };
  });
  // Match för match, så att varje match bara läses en gång. Resultaten läggs i spelens ordning.
  const results: Result[] = new Array(linked.length);
  for (const { bet, at, fixtureId } of [...linked].sort((a, b) => (a.fixtureId ?? "").localeCompare(b.fixtureId ?? "") || a.at - b.at)) {
    results[at] = {
      bet,
      sport: SPORT_NAMES[BET_SPORTS[bet.sport ?? ""]] ?? "övrigt",
      fixtureId,
      priced: priceBet(bet, fixtures, matchOf(bet)),
    };
    // Fristående kontroll: vad skulle priset bli på ett spel som redan har en stängning?
    if (bet.closingOdds !== null) {
      const again = priceBet({ ...bet, closingOdds: null, closingSource: null }, fixtures, matchOf(bet));
      if (again.ok) closed.push({ source: bet.closingSource ?? "utan källa", ratio: again.price.closingOdds / bet.closingOdds });
    }
  }
  report(results, closed);
  writeCsv(results);

  const items = results.flatMap((r) =>
    r.priced.ok ? [{ id: r.bet.id, odds: r.bet.odds, oldSource: r.bet.closingSource, updatedAt: r.bet.updatedAt, ...r.priced.price }] : [],
  );
  // Läses sist, så att en ångring under körningen räknas.
  if (!by || (by === "dag" && !mayWritePrices(root))) {
    return log(`Torrkörning: inget skrivet. ${items.length} spel skulle få pris med --confirm.${cs2Down}`);
  }
  const { prisma } = await import("../../lib/db");
  const file = inArchive("skrivet", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const undoWith = `Ångra: npm run dataset:price-bets -- --undo "${file}"`;
  const stopped = (why: string) => {
    if (existsSync(file)) log(undoWith);
    log(stoppedText(file, items.length, why));
    process.exitCode = 1;
  };
  const onCtrlC = () => {
    stopped("avbruten för hand");
    process.exit();
  };
  process.once("SIGINT", onCtrlC);
  try {
    const written = await writePrices(prisma, { userId, by }, items, logFile(file));
    log(`Skrev ${written.items.length} av ${items.length} priser.${cs2Down}${written.items.length ? ` ${undoWith}` : ""}`);
  } catch (e) {
    stopped(felText(e));
  } finally {
    process.off("SIGINT", onCtrlC);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { confirm: { type: "boolean" }, dag: { type: "boolean" }, undo: { type: "string" }, spel: { type: "string" }, user: { type: "string" } },
  });
  const username = values.user ?? "jonatan";
  // En skrivning får aldrig bygga på en gammal kopia av spelen.
  if (values.spel && (values.confirm || values.dag || values.undo)) throw new Error("--spel går inte att kombinera med --confirm, --dag eller --undo");
  if ([values.confirm, values.dag, values.undo].filter(Boolean).length > 1) throw new Error("välj en av --confirm, --dag och --undo");
  try {
    if (values.undo) await undo(username, values.undo);
    else await run(username, values.confirm ? "hand" : values.dag ? "dag" : null, values.spel);
  } finally {
    const { prisma } = await import("../../lib/db");
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(felText(e));
  process.exitCode = 1;
});
