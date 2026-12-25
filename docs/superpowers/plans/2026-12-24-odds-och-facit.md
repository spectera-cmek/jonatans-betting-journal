# Odds och facit: byggplan

> **För den som bygger:** använd superpowers:subagent-driven-development eller
> superpowers:executing-plans, uppgift för uppgift. Stegen bockas av med `- [ ]`.

**Mål:** ett lokalt arkiv med odds och facit för fotboll, NBA och CS2 som ger appen
rättvisa priser på egna spel och en tabell över vad varje marknad kostar.

**Upplägg:** skript på datorn hämtar prishistorik till filer i `.cache/odds/`, parar den
med facit och räknar fram CSV-rader. Appen får bara två saker: rättvisa priser på sparade
spel (`Bet.closingOdds` + `closingSource`) och en sammanställd kostnadstabell (en rad i
`SyncLog`). All räkning ligger i rena funktioner i `lib/`, skripten bara läser och skriver.

**Teknik:** TypeScript, tsx, vitest, Next.js 14, Prisma 5. Inga nya paket.

**Design:** `docs/superpowers/specs/2026-12-24-odds-och-facit-design.md` (godkänd 2026-12-24).
Läs den bredvid planen. Den vinner om något skiljer.

## Gäller alla uppgifter
- **Kräver Jonatans ja var för sig:** push och merge, första skrivningen av priser på
  sparade spel, första publiceringen av kostnadstabellen, installation av dagsjobbet.
- Repot är publikt. Inga riktiga spel, resultat eller OddsPapi-svar i kod, tester eller
  commits. Tester använder påhittade lag, spelare och priser.
- Nyckeln `ODDSPAPI_KEY` och hela URL:er skrivs aldrig ut. Läs aldrig ut `.env`-filer.
- Ingen `prisma db push`, ingen migrering, ingen `npm run build` eller `generate` i worktreen.
- CI kör Node 20: ingen `node:sqlite`, bara `node:zlib` och `node:fs`.
- Kvoten: ett anrop i taget. `/historical-odds` och `/account` är gratis, allt annat kostar 1.
- Skript som skriver till databasen kör torrt utan `--confirm`. `--user` är `jonatan` om inget
  annat sägs, som i `scripts/disciplineHoldout.ts`.
- **Singel** = `betType === "single"` och högst ett ben i `legs`.
- Svensk text i appen, bara Oddstavlans CSS-variabler, siffror före förklarande text.
- Ett test som bara står med namn och kommentar: namnet är påståendet, kommentaren det exakta
  svaret. Fyll på med påhittade värden.
- `npx vitest run <fil>` per steg. Före varje commit: `npm test` och `npx tsc --noEmit`.
  Commit med sökväg och raden `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- **Grannarbete:** en annan session rättar bet builders och rör `lib/betting.ts`,
  `app/api/metrics/route.ts` och `app/(app)/insights/page.tsx`. Hämta in `main` före uppgift 8
  om det arbetet är mergat då.

## Granska särskilt
1. **Livespel i en slutspelsserie:** spelet saknar matchtid och lades under match 3. Det får
   inte paras med match 4 två dagar senare. (Uppgift 2)
2. **Avbruten körning:** datorn stängs av mitt i en skrivning. Matchen ska hämtas om, inte
   räknas som klar. (Uppgift 1)
3. **Två spelare med samma efternamn i matchen:** inget facit och inget pris, aldrig en
   gissning. (Uppgift 4 och 7)
4. **Omvänd lagordning:** spelet har bortalaget först. Sida och handikappets tecken ska följa
   laget, inte ordningen. (Uppgift 7)
5. **Spelet får stängningsodds medan skriptet går:** det värdet ligger kvar. (Uppgift 7)

## Filer
| Fil | Ansvar |
|---|---|
| `lib/dataset/config.ts` | sporter, tävlingar, bolag, gränsvärden |
| `lib/dataset/archive.ts` | sökvägar, läsa och skriva filer, lås |
| `lib/dataset/link.ts` | eget spel → match, eget spel → linje och pris |
| `lib/dataset/fetch.ts` | vad som ska hämtas, i vilken ordning, felregler |
| `lib/dataset/facit.ts` | para match med resultat, avgöra en linje |
| `lib/marketKey.ts` | samma marknadsnamn för katalog, spel och tabell (används även i webbläsaren) |
| `lib/dataset/rows.ts` | prisserier → rader, CSV |
| `lib/dataset/price.ts` | marginal, uppskattning, spärr, kostnad |
| `lib/closingKind.ts` | uppmätt, uppskattat eller äldre |
| `lib/marketCost.ts` | tabellens typer, ihop med egna spel |
| `scripts/dataset/{fetch,facit,build,price-bets,daily}.ts` | tunna skript runt funktionerna |

---

### Uppgift 1: arkivet

**Filer:** nya `lib/dataset/config.ts`, `lib/dataset/archive.ts`, `tests/datasetArchive.test.ts`.

**Ger:**
```ts
// config.ts
export type DsSport = "football" | "nba" | "cs2";
export const SPORT_ID: Record<DsSport, number>;            // 10, 11, 17
export const BOOK_GROUPS: Record<DsSport, string[][]>;     // cs2 har bara grupp 0
export const FAIR_ORDER: readonly string[];                // pinnacle, svenskaspel, unibet.se, coolbet, expekt.se, nordicbet, mrgreen
export interface Competition { key: string; sport: DsSport; tournamentId: number | null; from: string; fetchFrom: string; ownBetsOnly: boolean }
export const COMPETITIONS: Competition[];

// archive.ts
export type Tick = [ms: number, price: number, active: 0 | 1];
/** bolag → marknads-id → utfalls-id → spelar-id ("0" = ingen spelare) → prisserie */
export type RawBooks = Record<string, Record<string, Record<string, Record<string, Tick[]>>>>;
export interface FixtureRow { fixtureId: string; sport: DsSport; competition: string; homeId: number; home: string; awayId: number; away: string; start: string; startSource: "true" | "scheduled"; statusId: number }
export interface RawMatch { v: 1; fixture: FixtureRow; group: number; fetchedAt: string; books: RawBooks }  // group -1 = inläst NBA-historik
export interface Miss { fixtureId: string; group: number; at: string; tries: number }
export function archiveRoot(): string;                     // ODDS_ARKIV eller .cache/odds
export function writeJson(file: string, data: unknown): void;   // tmp-fil + rename, .gz komprimeras
export function readJson<T>(file: string): T | null;       // null om filen saknas eller är trasig
export function rawFile(root: string, sport: DsSport, fixtureId: string, group: number): string;
export function hasRaw(root: string, sport: DsSport, fixtureId: string, group: number): boolean;
export function mergeFixtures(old: FixtureRow[], fresh: FixtureRow[]): FixtureRow[];  // nyast vinner per id
export function trimToStart(h: OpHistoricalOdds, startMs: number): RawBooks;
export function acquireLock(root: string, pid?: number): (() => void) | null;  // null = en annan körning lever
```
Tävlingar från 2026-01-08: PL 17, La Liga 8, Serie A 23, Bundesliga 35, Champions League 7, VM 16.
NBA 132 från 2026-01-08 med `fetchFrom` 2026-10-20: äldre matcher läses in från den gamla
historiken. För övriga är `fetchFrom` samma som `from`. CS2 utan turnering från 2026-08-01. Allsvenskan 40, Europa League och
Nations League med `ownBetsOnly: true`; de två sista har `tournamentId: null` och slås upp en
gång med `/tournaments?sportId=10` (sparas i `matcher/turneringar.json`).

- [ ] **Steg 1: test som faller** (`tests/datasetArchive.test.ts`, i en temporär mapp)
```ts
it("en halv fil räknas inte som hämtad", () => {
  const f = rawFile(root, "football", "id1", 0);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, gzipSync("{}").subarray(0, 8));
  expect(readJson(f)).toBeNull();
  expect(hasRaw(root, "football", "id1", 0)).toBe(false);
});
it("sparar bara priser före start", () => {
  const h = { fixtureId: "id1", bookmakers: { coolbet: { markets: { "101": { outcomes: { "101": { players: { "0": [
    { createdAt: "2026-12-01T17:00:00Z", price: 2, active: true },
    { createdAt: "2026-12-01T18:30:00Z", price: 5, active: true } ] } } } } } } } };
  const b = trimToStart(h, Date.parse("2026-12-01T18:00:00Z"));
  expect(b.coolbet["101"]["101"]["0"]).toEqual([[Date.parse("2026-12-01T17:00:00Z"), 2, 1]]);
});
it("ny matchtid ersätter gammal", …)        // mergeFixtures: start uppdateras, antalet är oförändrat
it("låset släpps och ett dött lås tas över", …)  // andra acquireLock → null; pid som inte lever → tas över
it("bolag i varje grupp är högst tre", …)    // OddsPapis gräns per anrop
```
- [ ] **Steg 2:** kör, ser `Cannot find module '../lib/dataset/archive'`.
- [ ] **Steg 3:** skriv modulerna. `hasRaw` läser filen, inte bara namnet.
- [ ] **Steg 4:** testerna är gröna.
- [ ] **Steg 5:** commit "Odds-arkiv: filer, tävlingar och lås".

### Uppgift 2: koppla egna spel till matcher

**Filer:** ny `lib/dataset/link.ts`, `tests/datasetLink.test.ts`.
**Använder:** `FixtureRow`, `teamsOf` (`lib/propsGrading.ts`), `teamSimilarity` och
`MIN_TEAM_SIMILARITY` (`lib/teamMatch.ts`).

**Ger:**
```ts
export interface OwnBet { id: string; sport: string | null; league: string | null; event: string; homeTeam: string | null; awayTeam: string | null; eventAt: Date | null; placedAt: Date; market: string; marketCategory: string | null; marketScope: string | null; selection: string; selectionSide: string | null; line: number | null; betType: string; eventKind: string; odds: number; closingOdds: number | null; boosted: boolean; legs: string | null; bookmaker: string | null }
export function legCount(legs: string | null): number;     // trasig JSON → 0
export function isTrueSingle(b: Pick<OwnBet, "betType" | "legs">): boolean;
export type Linked = { ok: true; fixture: FixtureRow; swapped: boolean } | { ok: false; reason: string };
export function linkFixture(bet: OwnBet, fixtures: FixtureRow[]): Linked;
```
Regler, i ordning:
1. Båda lagen ska nå `MIN_TEAM_SIMILARITY`, rakt eller omvänt (`swapped`). Bara samma sport.
2. Riktig matchtid (`eventAt` finns och skiljer sig från `placedAt`): närmast, högst 36 h bort.
3. Annars: lagens matcher som startar 0–7 dagar efter `placedAt`. Fler än en → "lagen möts
   flera gånger". Startade en match mellan dem högst 4 h före `placedAt` → "kan vara lagt live".
4. `placedAt` efter matchens start → "lagt efter start".

- [ ] **Steg 1: test som faller**
```ts
const f = (id: string, start: string, home = "Norrby Bears", away = "Söder Hawks") => ({ … }) as FixtureRow;
it("tar närmaste match när spelet har riktig matchtid", …)              // två möten 3 dagar isär → rätt id
it("livespel i en serie paras inte med nästa möte", () => {
  const r = linkFixture(bet({ placedAt: "2026-05-10T01:30:00Z", eventAt: "2026-05-10T01:30:00Z", sport: "Basketball" }),
    [nba("g3", "2026-05-10T00:00:00Z"), nba("g4", "2026-05-12T00:00:00Z")]);
  expect(r).toEqual({ ok: false, reason: "kan vara lagt live" });
});
it("två möten inom sju dagar utan matchtid ger inget", …)               // "lagen möts flera gånger"
it("omvänd lagordning hittas och märks swapped", …)
it("lagt efter start ger inget", …)
it("U19 och dam blandas inte med A-laget", …)                           // "Norrby Bears U19" ≠ "Norrby Bears"
it("singel med två ben är ingen singel", …)                             // legCount('[{"a":1},{"a":2}]') === 2
```
- [ ] **Steg 2–4:** faller, skriv, grönt. `teamSimilarity` släpper igenom U19 och dam, så
  orden `u\d\d|women|dam|\(w\)|ii|b` jämförs för sig och måste vara lika på båda sidor.
- [ ] **Steg 5:** commit "Odds-arkiv: koppla spel till match".

### Uppgift 3: hämtningen

**Filer:** nya `lib/dataset/fetch.ts`, `scripts/dataset/fetch.ts`, `tests/datasetFetch.test.ts`.
Ändra `lib/oddspapi.ts` (`trueStartTime?: string` i `OpFixture`), `package.json`
(`"dataset:fetch": "tsx scripts/dataset/fetch.ts"`).

**Ger:**
```ts
export interface FetchJob { fixture: FixtureRow; group: number; books: string[]; own: boolean }
export function toFixtureRow(f: OpFixture, sport: DsSport, competition: string): FixtureRow | null;  // null utan lagnamn
export function planFetch(p: { fixtures: FixtureRow[]; ownIds: Set<string>; cs2Ids: Set<string>; has: (f: FixtureRow, group: number) => boolean; hasUnibet: (f: FixtureRow) => boolean; misses: Miss[]; now: Date }): FetchJob[];
export async function runFetch(jobs: FetchJob[], d: { get(id: string, books: string[]): Promise<OpHistoricalOdds>; save(j: FetchJob, books: RawBooks): void; miss(j: FetchJob): void; log(s: string): void }): Promise<{ saved: number; missing: number; stopped: string | null }>;
```
Regler: bara `statusId` 2. Egna spel först, sedan nyast. `ownBetsOnly` bara om matchen är i
`ownIds`, CS2 bara om den är i `cs2Ids`. Matcher före `fetchFrom` bara om det finns ett eget
spel och Unibet saknas i den inlästa historiken. 404 → `miss`, nytt försök först efter 7 dygn, högst
två försök. Fem andra fel i rad stoppar. Varje `get` går genom `oddspapiRetry(fn, 5)`.

- [ ] **Steg 1: test som faller**
```ts
it("egna spel först, sedan nyast", …)                    // ordningen på fixtureId
it("hoppar över det som finns", …)
it("gammal NBA-match hämtas bara med eget spel och utan Unibet", …)   // fyra kombinationer, en ger jobb
it("404 prövas igen efter sju dygn och sedan aldrig", …) // tries 1 + 6 dygn → nej, 8 dygn → ja, tries 2 → nej
it("fem fel i rad stoppar, ett lyckat nollar räkningen", async () => {
  const r = await runFetch(jobs(10), { get: failing(["x","x","ok","x","x","x","x","x"]), … });
  expect(r).toMatchObject({ saved: 1, stopped: expect.stringContaining("fem fel i rad") });
});
it("faller tillbaka på startTime när trueStartTime saknas", …)   // startSource "scheduled"
```
- [ ] **Steg 2–4:** faller, skriv, grönt.
- [ ] **Steg 5: skriptet.** `--lists` hämtar matchlistor, namn och marknadskatalog; utan flagga
  hämtas prishistorik; `--max N`; `--dry` visar planen och antalet anrop.
  - Listor: ett anrop per turnering, NBA två, CS2 fönster på 9 dygn. Högst 40 debiterade anrop
    per körning (`oddspapiCallsThisRun()`), och stopp om `quotaLeft()` visar färre än 60 kvar.
  - Namn: `oddspapiGet("/players", { sportId })` för 10 och 11 till `spelare/<sport>.json`
    (`spelar-id → { namn, lag-id }`). Nya läggs till, gamla tas aldrig bort.
  - Katalog: `getMarkets()` till `matcher/marknader.json`. Checkas inte in.
  - Egna spel: `prisma.bet.findMany` med bara fälten i `OwnBet`.
  - CS2-matcher i databasen: en läsning av `Cs2Match` (`id, startAt, team1Name, team2Name, status`)
    till `facit/cs2-matcher.json`, parade med lag och ±12 h.
  - `--import-nba <mapp>`: läser `.claude/oddspapi-history/*.json`, `trimToStart`, sparar med
    `group: -1`. Originalen öppnas bara för läsning.
- [ ] **Steg 6: prova i liten skala.** `npm run dataset:fetch -- --lists --dry`, sedan `--lists`,
  sedan `--max 6` (två per sport). Väntat: sex filer, antal debiterade anrop i sista raden.
- [ ] **Steg 7:** commit "Odds-arkiv: hämta prishistorik".
- [ ] **Steg 8: starta hela hämtningen i bakgrunden** med `ODDS_ARKIV` satt till huvudmappens
  `.cache/odds`. Runt 9 h. Bygget fortsätter under tiden på de matcher som redan finns.

### Uppgift 4: facit

**Filer:** nya `lib/dataset/facit.ts`, `scripts/dataset/facit.ts`, `tests/datasetFacit.test.ts`.
Ändra `lib/statSources/espn.ts` (`redCards: "redCards"` i `SOCCER_PLAYER_KEYS`),
`package.json` (`dataset:facit`).

**Ger:**
```ts
export interface PlayerFacit { name: string; id: string; side: "home" | "away"; started: boolean; played: boolean; stats: Record<string, number> }
export interface Facit { v: 1; fixtureId: string; source: "espn" | "nba" | "cs2"; sourceId: string; skip: string | null; score: { home: number; away: number } | null; team: Record<string, { home: number; away: number }>; players: PlayerFacit[]; maps: { n: number; home: number; away: number; players: PlayerFacit[] }[] }
export function pairEvent(f: FixtureRow, events: { id: string; start: string; home: string; away: string }[], maxHours: number): { id: string; swapped: boolean } | null;
export function findByName(name: string, players: { name: string }[]): number | null;   // null vid två träffar
export function overUnderResult(value: number, line: number): { over: Result; under: Result };
export type Result = "win" | "loss" | "push" | "half_win" | "half_loss";
```
Allt i `Facit` står i arkivets hemma/borta, även när källan har lagen omvänt.

- [ ] **Steg 1: test som faller**
```ts
it("OddsPapis 'Efternamn, Förnamn' hittar 'Förnamn Efternamn'", …)      // även å ä ö, ø, ć och bindestreck
it("två med samma efternamn och initial ger ingen träff", …)
it("heltalslinje kan ge push, kvartslinje halv vinst", () => {
  expect(overUnderResult(3, 3)).toEqual({ over: "push", under: "push" });
  expect(overUnderResult(3, 2.75)).toEqual({ over: "half_win", under: "half_loss" });
});
it("omvända lag hos källan vänds rätt", …)
it("förlängning i fotboll ger skip", …)                                // skip === "förlängning"
it("NBA-poäng räknas ur skott", …)                                     // 2·fgm2 + 3·fgm3 + ftm, oreb + dreb
```
- [ ] **Steg 2–4:** faller, skriv, grönt. `overUnderResult` bygger på `gradeBet`.
- [ ] **Steg 5: skriptet.**
  - Fotboll: `espnUrls.scoreboard("soccer/all", dag)` och `summary`, tolkade med
    `parseEspnScoreboard` och `parseEspnSoccerSummary`. Svaren (0,5 MB styck) sparas inte, bara
    facitfilen. 300 ms mellan anrop, ±3 h.
  - NBA: `NbaGame.oddspapiFixtureId` → matchen i `.cache/nba/history.json`. En läsning av
    `NbaGame`, `NbaTeam` och `NbaPlayer` (bara id, namn, tid) sparas i `facit/nba-namn.json`.
    Saknas matchen: `fetchScoreboard` och `fetchSummary` i `lib/nba/espn.ts`, ±36 h.
  - CS2: `Cs2Map` med `playerStats` där `side = "all"`, bara för matcher utan facitfil.
  - Sista raden: antal med facit per sport och skäl för resten.
- [ ] **Steg 6: prova** på det som är hämtat. Minst 95 % i fotboll och NBA.
- [ ] **Steg 7:** commit "Odds-arkiv: facit för tre sporter".

### Uppgift 5: marknadsnamn och rader

**Filer:** nya `lib/marketKey.ts`, `lib/dataset/rows.ts`, `tests/marketKey.test.ts`,
`tests/datasetRows.test.ts`.

**Ger:**
```ts
// marketKey.ts — ren, inga node-moduler
export type Side = "over" | "under" | "home" | "away" | "draw" | "yes" | "no";
export type Period = "full" | "map1" | "map2" | "map3";
export interface MarketRow { key: string; sport: DsSport; label: string; bySide: boolean }  // key t.ex. "football.sot.player"
export const MARKET_ROWS: MarketRow[];
export interface CatalogLine { row: string; period: Period; subject: "home" | "away" | "player" | null; line: number | null; side: Side; priority: number }
export function catalogLine(m: OpMarket, outcomeName: string): CatalogLine | null;
export interface BetText { sport: string | null; event: string; homeTeam: string | null; awayTeam: string | null; market: string; marketCategory: string | null; marketScope: string | null; selection: string; selectionSide: string | null; line: number | null; eventKind: string }
export interface BetMarket { row: string; period: Period; side: Side; line: number | null; subject: "home" | "away" | "player" | null }
export function betMarket(b: BetText): { ok: true; m: BetMarket } | { ok: false; reason: string };

// rows.ts
export interface SidePrice { side: Side; open: number | null; h24: number | null; h6: number | null; h2: number | null; close: number | null; closeAt: string | null }
export interface LineRow { fixtureId: string; sport: DsSport; competition: string; start: string; home: string; away: string; book: string; row: string; period: Period; subject: string | null; name: string | null; line: number | null; sides: SidePrice[]; results: (Result | null)[] }
export function closing(ticks: Tick[], startMs: number): { price: number; at: number } | null;
export function buildRows(raw: RawMatch, catalog: Map<number, OpMarket>, names: Map<string, string>, facit: Facit | null): LineRow[];
export function dropBroken(rows: LineRow[]): { rows: LineRow[]; dropped: string[] };
/** Fylls i av priceRow i uppgift 6. Tills dess är kind och costPct null och fair bara null. */
export interface PricedRow extends LineRow { kind: "measured" | "estimated" | null; costPct: number | null; fair: (number | null)[] }
export function toCsv(rows: PricedRow[]): string;
export function fromCsv(text: string): PricedRow[];
```
Marknaderna är exakt designens lista i del 3. `spreads` har alltid hemmalagets handikapp
(kontrollerat i 144 av 144 matcher). Utfallen kommer i växlande ordning i katalogen, så sidan
läses ur namnet, aldrig ur platsen. `N+` = över N − 0,5, `0` = under 0,5, `Yes` = över 0,5.
Finns samma linje i två marknadstyper hos ett bolag vinner `playertotals-*`, sedan
`anytimegoalscorer`, sedan `players-*`. Kort i match och lag får pris men inget resultat:
bolagen räknar rött kort olika.

- [ ] **Steg 1: test som faller, marknadsnamn**
```ts
const nba = (o: Partial<BetText>) => betMarket({ sport: "Basketball", marketScope: "player", market: "other", … , ...o });
it.each([
  ["Ola Norén - Över 7.5 - 2.02", "Assists", { row: "nba.assists.player", side: "over", line: 7.5 }],   // sista talet är oddset
  ["Ola Norén Över 20.5 poäng och returer", "Returer", { row: "nba.pr.player", side: "over", line: 20.5 }],
  ["Ola Norén: 3+ gjorda treor - 3.65", "Trepoängare", { row: "nba.threes.player", side: "over", line: 2.5 }],
  ["Ola Norén - Under 28.5 PRA", "Assists", { row: "nba.pra.player", side: "under", line: 28.5 }],
])("%s", …);
it.each([
  ["Ola Norén/Ersättare Över 0.5", "spelare eller ersättare"],
  ["Norrby Bears och Över 2.5", "flera val"],
  ["Norrby Bears flest hörnor", "marknaden ingår inte"],
  ["Söder Hawks (1:a halvlek)", "del av match"],
  ["Norrby Bears går vidare", "marknaden ingår inte"],
])("%s ger inget pris: %s", …);
it("karta läses ur (karta 2), Map 2 och Map 2 Winner", …)
it("handikapp på bortalaget vänds till hemmalagets linje", …)          // "Söder Hawks +4.5" → line -4.5, side "away"
it("tecknet före ö klarar sig utan \\b", …)                            // "över", "Över", "OVER", "o 7.5"
```
- [ ] **Steg 2: test som faller, rader**
```ts
it("stängning: öppen linje, linje som drogs 8 min före, linje som drogs 12 min före", () => {
  expect(closing([[t(-60), 1.9, 1]], start)?.price).toBe(1.9);
  expect(closing([[t(-60), 1.9, 1], [t(-8), 1.9, 0]], start)?.price).toBe(1.9);
  expect(closing([[t(-60), 1.9, 1], [t(-12), 1.9, 0]], start)).toBeNull();
});
it("samma pris på 70 % av minst tre spelare kastar bolagets spelarlinjer i matchen", …)  // lagmarknader ligger kvar
it("bänkad fotbollsspelare och DNP i NBA får resultatet null", …)
it("csv tur och retur ger samma rader", …)                             // decimalkomma, semikolon, BOM, namn med semikolon
```
- [ ] **Steg 3–5:** faller, skriv, grönt. Ordningen i `betMarket`: ersättare, flera val, del av
  match, statistik ur texten, i andra hand kategorin. ` - 1.86` sist i texten stryks först.
- [ ] **Steg 6: mät mot egna spel** med ett engångsskript i `.claude/tmp/ds/`: 40 slumpade per
  sport läses för hand. Fel tolkning rättas med ett nytt testfall. Osäker tolkning är inget fel.
- [ ] **Steg 7:** commit "Odds-arkiv: marknadsnamn och rader".

### Uppgift 6: marginal, uppskattning och kostnad

**Filer:** nya `lib/dataset/price.ts`, `lib/marketCost.ts`, `scripts/dataset/build.ts`,
`tests/datasetPrice.test.ts`. Ändra `lib/fairOdds.ts`, `tests/fairOdds.test.ts`,
`package.json` (`dataset:build`).

**Ger:**
```ts
// fairOdds.ts
export function devigPowerN(odds: number[]): number[] | null;   // sannolikheter som summerar till 1
// price.ts
export interface Point { fixtureId: string; start: string; book: string; odds: number; win: 0 | 1 }
export interface Fit { a: number; b: number; n: number }
export interface Gate { ok: boolean; matches: number; hits: number; expected: number; errPct: number; marginPct: number }
export interface Calibration { v: 1; at: string; method: "power" | "proportional"; fits: Record<string, Fit>; gates: Record<string, Gate> }
export function fitLogit(points: { odds: number; win: 0 | 1 }[]): Fit;
export function runGate(points: Point[]): Gate;
export function calibrate(rows: Iterable<LineRow>, at: string): Calibration;
export function priceRow(row: LineRow, c: Calibration | null): PricedRow;
export function marketCosts(rows: Iterable<PricedRow>, at: string): MarketCostTable;
// marketCost.ts
export const MARKET_COST_KIND = "dataset:kostnad";
export interface MarketCostTable { v: 1; at: string; rows: { key: string; side: "over" | "under" | null; cost: Record<string, { pct: number; n: number }> }[] }
```
Tal ur designen: odds upp till 15 i uppskattningen, 1 000 linjer per bolag och marknad, annars
alla bolag ihop (nyckel `*|marknad`), annars ingen. Spärren: äldsta två tredjedelarna av
matcherna mot resten, högst 10 % fel och högst 10 % felmarginal (95 %, per match). Kostnad:
median av 1 − 1/S från 30 linjer; ensidiga blint på odds upp till 6 från 300 linjer;
NBA-spelare per sida på jämnaste linjen från 1 000 linjer, annars medianen på båda raderna.

- [ ] **Steg 1: test som faller**
```ts
it("power med två utfall är samma som devigPower", () => {
  expect(devigPowerN([1.8, 2.1])![0]).toBeCloseTo(devigPower(1.8, 2.1)!, 9);
});
it("1X2 summerar till 1 och favoriten tappar minst", …)
it("fitLogit hittar tillbaka till a och b", …)          // 20 000 dragna punkter med fast frö, a −0,2 b 1,1 → ±0,05
it("spärren faller när de nya matcherna skiljer 15 %", …)
it("spärren faller när felmarginalen är över 10 %", …)
it("ensidig linje utan godkänd spärr får inget pris", …)  // kind null, fair [null]
it("tvåsidig marknad med en sida borta blir inte uppmätt", …)
it("proportionell metod väljs bara om den ger lägre logloss på 1X2", …)   // calibrate().method, två påhittade underlag
it("bara 999 linjer hos ett bolag ger den gemensamma uppskattningen", …) // nyckeln "*|football.sot.player" används
it("kostnad 1 − 1/S", …)                                  // 1,90/1,90 → 5,0 %
```
- [ ] **Steg 2–4:** faller, skriv, grönt. `fitLogit` är Newtons metod med 40 varv.
- [ ] **Steg 5: skriptet** läser råfiler månad för månad, skriver `csv/<sport>-<år-månad>.csv`,
  räknar `matcher/uppskattning.json` och tabellen. `--weekly` räknar om uppskattning och tabell,
  annars används den sparade uppskattningen. `--publish` skriver raden i `SyncLog`
  (`deleteMany` på `MARKET_COST_KIND` och `create` i samma transaktion). Utan flaggan skrivs
  tabellen bara på skärmen och i `csv/kostnad.csv`.
- [ ] **Steg 6: jämför mot designens tabell** för PL från augusti: lagmarknader inom en
  procentenhet, spelare inom felmarginalen. NBA före 4 november hos Unibet: över 10 %, under 3 %.
  Avviker något: hitta orsaken innan nästa uppgift.
- [ ] **Steg 7:** commit "Odds-arkiv: rättvist pris och kostnad".

### Uppgift 7: priser på egna spel

**Filer:** ändra `lib/dataset/link.ts`, `tests/datasetLink.test.ts`. Nya
`scripts/dataset/price-bets.ts`, `lib/dataset/writePrices.ts`, `tests/datasetWritePrices.test.ts`.
Ändra `package.json` (`dataset:price-bets`).

**Ger:**
```ts
// link.ts
export interface BetPrice { closingOdds: number; closingCapturedAt: string; closingSource: string; raw: number; book: string }
export type Priced = { ok: true; price: BetPrice } | { ok: false; reason: string; check?: boolean };
export function priceBet(bet: OwnBet, fixtures: FixtureRow[], rowsOf: (fixtureId: string) => PricedRow[]): Priced;
export interface Cs2LineInput { matchId: number; market: "kills" | "headshots"; scope: "map1" | "map2" | "map3"; player: string; line: number; overOdds: number; underOdds: number; createdAt: Date }
export function cs2KillRows(f: FixtureRow, lines: Cs2LineInput[], placedAt: Date): PricedRow[];
// writePrices.ts
export type BetWriter = { bet: { updateMany(a: { where: object; data: object }): Promise<{ count: number }> } };
export interface WriteLog { at: string; userId: string; items: { id: string; closingOdds: number; closingSource: string }[] }
export async function writePrices(db: BetWriter, userId: string, items: ({ id: string } & BetPrice)[]): Promise<WriteLog>;
export async function undoPrices(db: BetWriter, log: WriteLog): Promise<number>;
```
Avvisas före matchning: ej singel, boostat, har stängningsodds, `eventKind` annat än `match`,
odds 1,01, taggat fiktivt. Bolag väljs i `FAIR_ORDER`, uppmätt före uppskattat. Rättvisa oddset
är `1 / sannolikheten`, tre decimaler. Skiljer spelets odds och bolagets stängning mer än en
faktor 1,7 åt något håll: inget pris, `check: true`. CS2-kills tas ur `Cs2Line` från Unibet:
sparade efter `placedAt`, högst 12 h före start, källa `est:unibet`.

- [ ] **Steg 1: test som faller**
```ts
it("uppmätt hos Coolbet går före uppskattat hos Svenska Spel", …)      // closingSource "fair:coolbet"
it("bortalaget först i spelet: +4,5 på bortalaget möter hemmalagets −4,5", …)
it("två spelare med samma efternamn ger inget pris", …)
it("samma spelare men annan linje ger inget pris", …)
it("faktor över 1,7 skrivs inte och listas", …)                       // check true
it("killslinje sparad före spelet används inte", …)
it("ett spel som fått stängning under tiden rörs inte", async () => {
  await writePrices(db, "u1", [item("b1")]);
  expect(db.calls[0]).toEqual({ where: { id: "b1", userId: "u1", closingOdds: null },
    data: { closingOdds: 1.95, closingCapturedAt: new Date("2026-12-01T17:58:00Z"), closingSource: "fair:coolbet" } });
});
it("ångra tar bara bort värden som fortfarande är skriptets", …)       // where har closingOdds och closingSource
```
- [ ] **Steg 2–4:** faller, skriv, grönt. Loggen tar bara med rader där `updateMany` gav 1.
- [ ] **Steg 5: skriptet.** Torrt som standard: antal per sport och sort, skäl för resten, lista
  över `check`. Skriver alltid `csv/mina-spel.csv`. `--confirm` sparar loggen i
  `skrivet/<tid>.json` före sista raden, `--undo <fil>` ångrar.
- [ ] **Steg 6: torrkör mot riktiga spel.** Kontrollera 50 slumpade för hand: match, marknad,
  linje, sida. Ett fel → testfall, rätta, 50 nya.
- [ ] **Steg 7:** commit "Rättvisa priser på egna spel, torrkörning som standard".

### Uppgift 8: CLV i appen

**Filer:** ny `lib/closingKind.ts`, `tests/closingKind.test.ts`. Ändra `lib/betting.ts`,
`lib/types.ts`, `lib/betInput.ts`, `lib/clvScrape.ts`, `lib/clvOddsPortalBatch.ts`,
`app/api/metrics/route.ts`, `app/api/bets/route.ts`, `app/api/bets/[id]/route.ts`,
`components/ClvCell.tsx`,
`app/(app)/bets/page.tsx`, `app/(app)/page.tsx`, `app/(app)/analytics/page.tsx`,
`tests/betting.test.ts`, `tests/betForm.test.ts`.

**Ger:**
```ts
export type ClosingKind = "measured" | "estimated" | "legacy";
export function closingKind(source: string | null | undefined): ClosingKind;  // fair:* och bethero_fair, est:*, resten
export function closingBook(source: string | null | undefined): string | null;  // "fair:svenskaspel" → "Svenska Spel"
export interface ClvGroup { n: number; pct: number | null; beat: number }
// lib/betting.ts: BetLike.closingSource?: string | null; Metrics.clv: Record<ClosingKind, ClvGroup>
// lib/types.ts: closingSource i BetDTO och BetListDTO; BetListDTO.multiLeg: boolean
```
- [ ] **Steg 1: test som faller**
```ts
it("snittet räknar bara uppmätta", () => {
  const m = computeMetrics([b("fair:coolbet", 2.0, 1.9), b("est:svenskaspel", 3.0, 2.0), b("legacy", 2.0, 1.0001), b(null, 2.0, 1.5)]);
  expect(m.clvSampleSize).toBe(1);
  expect(m.clv.estimated.n).toBe(1);
  expect(m.clv.legacy.n).toBe(2);
});
it("ändrat för hand får källan manual, tömt får null", …)   // buildBetData({ closingOdds: "1,9" }), ({ closingOdds: "" })
it("sparat formulär med oförändrat pris behåller källan", …)  // existing.closingOdds === nytt värde → closingSource rörs inte
```
- [ ] **Steg 2: skriv logiken.** `clvPct`, `clvBeatCount` och `clvSampleSize` betyder nu
  uppmätta. I `metrics/route.ts` nollas `closingOdds` på boostade en gång, när `bets` skapas, så
  att `toKeyed` och `monthlyAll` får samma värde; `closingSource` läggs i `METRICS_SELECT`.
  `buildBetData` får `existing.closingOdds` från `PATCH /api/bets/[id]`, så att redigeringsrutan,
  som alltid skickar med priset, inte gör om ett rättvist pris till `manual`.
- [ ] **Steg 3: skyddet.** `fetchClvForBet` svarar `code: "has_fair"` när källan är `fair:*` eller
  `est:*`, annars sparas `closingSource: "oddsportal"`. Samma källa i batchen, som redan bara
  tar spel utan stängning.
- [ ] **Steg 4: listan.** `multiLeg` kommer ur en egen liten fråga i `api/bets?fields=list`:
  `betType: "single"`, `legs: { contains: "},{" }`, bara `id`. Mätt: hittar exakt samma 1 292 spel
  som att räkna benen, och `legs` (2,7 MB) behöver inte skickas.
- [ ] **Steg 5: vyerna.** `ClvCell` får `closingSource`: `+3,1%` uppmätt, `≈ −18%` uppskattat, grå
  klass `is-legacy` för äldre. `title` visar pris, bolag och sort. Hämtknappen döljs på de två
  första. `ClvSaved` får `closingSource`. Översikt: "Ingen uppmätt stängning" när `n` är 0.
  Analys: tre rader (Uppmätt, Uppskattat, Äldre) med antal, snitt och andel över noll.
- [ ] **Steg 6:** alla tester, `tsc`, och vyerna i webbläsaren på 375 × 812 och dator.
- [ ] **Steg 7:** commit "CLV räknas mot rättvist pris, tre sorter hålls isär".

### Uppgift 9: tabellen på Insikter

**Filer:** nya `app/api/market-cost/route.ts`, `components/MarketCostCard.tsx`,
`tests/marketCost.test.ts`. Ändra `lib/marketCost.ts`, `lib/useData.ts` (`useMarketCost()`),
`app/(app)/insights/page.tsx`, `app/styles/pages/insights.css`, `scripts/agent/cronStatus.ts`
(hoppar över `MARKET_COST_KIND`).

**Ger:**
```ts
export interface CostRow { key: string; side: "over" | "under" | null; label: string; cost: Record<string, number | null>; own: { bets: number; roiPct: number | null } }
export function costRows(t: MarketCostTable, bets: BetListDTO[], sport: DsSport): CostRow[];
```
Raderna är tabellens marknader plus egna spels marknader som saknas där ("–" i alla bolag).
Flest egna spel först. `roiPct` är null under 20 avgjorda spel.

- [ ] **Steg 1: test som faller**
```ts
it("bet builders räknas inte i Du", …)             // multiLeg true hoppas över
it("ROI visas först från 20 avgjorda spel", …)     // 19 → null, 20 → tal
it("NBA-spelare får en rad per sida", …)
it("egen marknad utan kostnad får en rad med tomma bolag", …)
```
- [ ] **Steg 2–3:** skriv funktionen och API:t: inloggning krävs, `null` när raden saknas eller
  inte går att tolka, `Cache-Control: no-store`.
- [ ] **Steg 4: kortet** efter "Bra eller tur", rubrik "Vad marknaden kostar", flik "Kostnad" i
  `AnchorTabs`. Varken rubrik eller flik när tabellen saknas. `ap-table`-klasser, Pinnacle sist i
  grått, datum i rubriken. Under 760 px: marknad, billigaste bolag, Svenska Spel, Du.
- [ ] **Steg 5:** kontrollera i webbläsaren med en testtabell, båda storlekarna, tom flik, lång
  spelarmarknad. Tester och `tsc`.
- [ ] **Steg 6:** commit "Insikter: vad marknaden kostar".

### Uppgift 10: dagsjobbet

**Filer:** nya `scripts/dataset/daily.ts`, `lib/dataset/daily.ts`, `tests/datasetDaily.test.ts`.
Ändra `package.json` (`dataset:daily`), `scripts/install-tasks.ps1`.

**Ger:** `export function dailyWindows(lastUntil: Date, now: Date): { from: Date; to: Date }[]`
(högst 47 h per fönster, högst fem) och
`export function mayWritePrices(root: string): boolean` (sant när en skrivning
för hand är nyare än den senaste ångringen).

- [ ] **Steg 1: test som faller**
```ts
it("ett dygn ger ett fönster, tio dygn ger fem", …)
it("inget fönster är över 47 h och inget glapp finns mellan dem", …)
it("priser skrivs inte förrän en första skrivning är gjord", …)
```
- [ ] **Steg 2: skriptet:** lås, kvot (färre än 60 kvar → `process.exit(SKIPPED_EXIT)`), matchlista
  för alla sporter i ett anrop. Behåll tävlingarna, CS2-matcher i databasen och fotbollsmatcher i
  andra ligor med ett eget spel (tävling `"egen"`, aldrig med i kostnadstabellen). Sedan hämtning, facit, rader, priser. Måndagar även `--weekly --publish`, men bara om tabellen har
  publicerats en gång tidigare. Första dagen i månaden förnyas spelarnamnen. `matcher/senast.json`
  flyttas när matchlistan är sparad. Sista raden: matcher, facit, prissatta spel, anrop kvar.
- [ ] **Steg 3: schemat:** `BettingTracker-Dataset`, `dataset:daily`, 11:00, `CatchUp`,
  `ExecutionHours = 3`. Installeras inte här.
- [ ] **Steg 4:** kör `npm run dataset:daily` två gånger för hand. Andra gången hämtas inget nytt.
- [ ] **Steg 5:** commit "Odds-arkiv: dagligt jobb".

### Uppgift 11: helheten

- [ ] **Steg 1:** hämtningen är klar. Räkna upp matcher som saknas, med skäl.
- [ ] **Steg 2:** `dataset:facit`, `dataset:build -- --weekly`, `dataset:price-bets` torrt. Gå igenom
  designens "Klart när", punkt för punkt, med uppmätta siffror.
- [ ] **Steg 3:** kör allt en gång till: samma antal rader och priser.
- [ ] **Steg 4:** fristående granskning av hela grenen mot designen, med "Granska särskilt" först.
- [ ] **Steg 5:** visa Jonatan torrkörningen (spel per sport och sort, tio exempel, listan att
  kontrollera) och bilder på de tre vyerna.
- [ ] **Steg 6, vart och ett efter eget ja:** push och PR → merge → `dataset:price-bets --confirm` →
  `dataset:build -- --weekly --publish` → uppdatera huvudmappen → `npm run install:tasks` därifrån.
  Skriv priserna direkt efter merge: tills dess visar Översikt inget CLV-snitt.
- [ ] **Steg 7:** kontrollera i den riktiga appen, och nästa dag att jobbet gick (`SyncLog`).
