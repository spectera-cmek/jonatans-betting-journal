# CS2-resultat i molnet — implementeringsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run cs2:results` läser in spelade CS2-matcher från Liquipedia (id, kontroll) och bo3.gg (scoreboards, rundor) och körs i GitHub Actions, så att HLTV-uppgiften kan stängas av.

**Architecture:** Rena funktioner i `lib/cs2/results/` (tolka Liquipedia-wikitext, bo3.gg-svar, parning, kontroller, plan för en match) testas med sparade svar; en tunn orkestrerare (`run.ts`) gör nätverk och databas. Skriptet körs via `scripts/runJob.ts --origin moln` i `moln-cs2.yml`.

**Tech Stack:** TypeScript, Prisma (CS2-klienten `.prisma/cs2-client`), vitest, curl/Scrapling som transport mot bo3.gg, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-06-cs2-resultat-i-molnet-design.md`

## Global Constraints

- Syntetiska id = `1_000_000_000 + bo3.gg-id` för lag, spelare, match och karta.
- Rating till HLTV-skala: `−0.745 + 0.303 · bo3`, mätt 2026-12-06.
- Liquipedia: högst ett anrop per 2 s, UA `LIQUIPEDIA_UA` ur `lib/cs2/liquipedia.ts`, `Accept-Encoding: gzip`; bara `action=query`, aldrig `action=parse` i detta skript.
- bo3.gg: webbläsar-UA, högst ett anrop per 0,5 s, Node `fetch` får inte användas (403). `steam_id_64` citeras före `JSON.parse`.
- Inga personuppgifter eller hemligheter i anrop eller konsolutskrift; sista raden = sammanfattning (runJob).
- Kör aldrig `npm run generate`/`build` i worktreen; bara `npx prisma generate --schema prisma/cs2.prisma`, och först efter `db:push:cs2`.
- Kartor med `statsFetchedAt` satt skrivs inte om utan `--force`.

## Review Focus

- bo3.gg-karta med dubblade siffror (245551) → hoppas över, inte skriven. Test i Task 4.
- bo3.gg-karta med en annan matchs spelare (245486) → hoppas över. Test i Task 4.
- Två bo3.gg-matcher med samma lag samma dag (Swiss/omspel, t.ex. `gamerlegion-vs-saw-03-12-2026` och `-1`) → kartföljden skiljer dem åt; vid lika → ingen parning. Test i Task 4.
- bo1-match: serieresultat 1–0 hos bo3.gg men rundor (13–11) i `Cs2Match.score1/score2` som HLTV. Test i Task 5.
- Liquipedia-karta utan `stats=` → syntetiskt kart-id, och manuell HLTV-körning tar bort det senare. Test i Task 3 (tolkning) och Task 8 (borttagning).

---

### Task 1: Schema, id-hjälpare

**Files:**
- Modify: `prisma/cs2.prisma` (ny modell, ny kolumn)
- Create: `lib/cs2/results/ids.ts`
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Produces: `SYNTHETIC_ID_BASE = 1_000_000_000`; `syntheticId(bo3Id: number): number`; `isSyntheticId(id: number): boolean`; `type ExternalKind = "team" | "player" | "match" | "game" | "vrs"`; `getLinks(db, kind, externalIds: string[]): Promise<Map<string, number>>`; `setLink(db, kind, externalId: string, cs2Id: number): Promise<void>` (source alltid `"bo3"`, utom `kind = "vrs"` där source = `"valve"`).

- [ ] **Step 1:** Lägg till i `prisma/cs2.prisma`:
  `model Cs2ExternalId { source String; kind String; externalId String; cs2Id Int; createdAt DateTime @default(now()); @@id([source, kind, externalId]); @@index([kind, cs2Id]) }` och `statsSource String?` på `Cs2Map` (kommentar: hltv | bo3 | liquipedia; null = gammal HLTV-rad).
- [ ] **Step 2:** `npx prisma validate --schema prisma/cs2.prisma` → "valid".
- [ ] **Step 3:** `npx prisma migrate diff --from-url "$CS2_DATABASE_URL_UNPOOLED" --to-schema-datamodel prisma/cs2.prisma --script` → bara `CREATE TABLE "Cs2ExternalId"`, dess index och `ALTER TABLE "Cs2Map" ADD COLUMN "statsSource"`. Inget DROP. Annars stopp.
- [ ] **Step 4:** `npx prisma db push --schema prisma/cs2.prisma --skip-generate` → "in sync", sedan `npx prisma generate --schema prisma/cs2.prisma`.
- [ ] **Step 5: Test** `syntheticId(194128) === 1_000_194_128`, `isSyntheticId(245394) === false`, `isSyntheticId(syntheticId(1)) === true`.
- [ ] **Step 6:** Implementera `ids.ts`; `npx vitest run tests/cs2Results.test.ts` → PASS.
- [ ] **Step 7:** Commit `CS2: kopplingstabell och statsSource för molnresultat`.

### Task 2: bo3.gg-klient

**Files:**
- Create: `lib/cs2/results/bo3.ts`
- Create: `tests/fixtures/cs2/bo3/` (sparade svar: `match-aurora-nip.json`, `game-aurora-nip-mirage.json`, `players-194128.json`, plus de två trasiga kartornas game + players och en dagslista; tas ur probe-cachen, trimmade men med verkliga värden)
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Produces (typer, bara fälten vi läser):
  `Bo3MatchRow { id; slug; team1_id; team2_id; team1_score; team2_score; bo_type; start_date: string; status; parsed_status }`,
  `Bo3Game { id; number; map_name; begin_at; winner_clan_name; loser_clan_name; winner_clan_score; loser_clan_score; rounds_count }`,
  `Bo3MatchDetail { id; slug; start_date; bo_type; team1: Bo3Team; team2: Bo3Team; tournament: { name: string }; games: Bo3Game[] }`,
  `Bo3Team { id; slug; name }`,
  `Bo3Round { round_number; winner_clan_name; winner_clan_side: "CT" | "T"; end_reason: string }`,
  `Bo3GameDetail extends Bo3Game { game_rounds: Bo3Round[] }`,
  `Bo3PlayerStat { kills; death; assists; headshots; first_kills; first_death; kast; adr; player_rating; clan_name; team_clan: { team_id: number | null }; steam_profile: { steam_id_64: string; nickname: string; player_id: number | null; player: { id: number; nickname: string } | null } }`.
  `quoteSteamIds(text: string): string`.
  `type Bo3Transport = (url: string) => Promise<{ status: number; body: string }>`; `curlTransport: Bo3Transport`; `scraplingTransport(worker: ScraplingWorker): Bo3Transport`; `transportFromEnv(): Bo3Transport` (`BO3_TRANSPORT=scrapling`, annars curl).
  `class Bo3Client { constructor(transport: Bo3Transport, gapMs = 500); finishedMatches(from: Date, to: Date): Promise<Bo3MatchRow[]>; teams(ids: number[]): Promise<Bo3Team[]>; match(slug: string): Promise<Bo3MatchDetail>; game(slug: string, mapName: string): Promise<Bo3GameDetail>; players(gameId: number): Promise<Bo3PlayerStat[]>; teamMatches(teamId: number, since: Date): Promise<Bo3MatchRow[]>; calls: number }`.
  Endpoints som i specen; `finishedMatches` sidar med `page[offset]` om 100; HTTP ≠ 200 → `Error("bo3.gg <status> <path>")`.

- [ ] **Step 1: Test** `quoteSteamIds('{"steam_id_64":76561198160709585}')` → JSON.parse ger strängen `"76561198160709585"`; `new Bo3Client(fake).players(194128)` med en fake-transport som returnerar fixturen ger 10 rader där sjuush har `kills 15, death 16, steam_profile.steam_id_64 "76561198160709585"`; en transport som svarar 403 → `rejects.toThrow("bo3.gg 403")`.
- [ ] **Step 2:** Kör → FAIL.
- [ ] **Step 3:** Implementera. `curlTransport`: `execFile("curl", ["-s", "-g", "--compressed", "-A", UA, "-H", "Accept: application/json", "-w", "\n%{http_code}", url])`, status ur sista raden.
- [ ] **Step 4:** Kör → PASS.
- [ ] **Step 5:** Commit `CS2: bo3.gg-klient`.

### Task 3: Liquipedia-wikitext

**Files:**
- Create: `lib/cs2/results/liquipedia.ts`
- Modify: `lib/cs2/liquipedia.ts` (`LiquipediaClient` får `wikitext` och `findHltvMatch`)
- Create: `tests/fixtures/cs2/lp-stage3.wiki`, `tests/fixtures/cs2/lp-eslcl-sa4.wiki` (hämtade med `action=query&prop=revisions`)
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Produces: `LpWikiMap { mapName: string; finished: boolean; t1FirstSide: Side | null; t1t: number | null; t1ct: number | null; t2t: number | null; t2ct: number | null; statsId: number | null }`, `LpWikiMatch { hltvId: number; opponent1: string; opponent2: string; date: Date | null; finished: boolean; walkover: boolean; bestOf: number | null; maps: LpWikiMap[] }` (bara spelade kartor i `maps`), `parseWikitextMatches(wikitext: string): LpWikiMatch[]`, `mapRounds(m: LpWikiMap): { t1: number; t2: number } | null`, `LiquipediaClient.wikitext(title: string): Promise<string>`, `LiquipediaClient.findHltvMatch(hltvId: number): Promise<string | null>` (sidtitel via `list=search&srsearch=insource:"hltv=<id>"`). Båda anropen delar en 2 s-spärr skild från parse-spärren.

- [ ] **Step 1: Test** på `lp-stage3.wiki`: matchen med `hltvId 2400757` har `opponent1 "bb team"`, `opponent2 "nemiga"`, `date 2026-12-02T04:00:00Z` (SGT = UTC+8), `finished true`, tre kartor där första är `{ mapName: "inferno", t1FirstSide: "ct", t1t: 7, t1ct: 6, t2t: 6, t2ct: 0, statsId: 245394 }`; `hltvId 2400759` har två kartor (den tredje `finished=skip` utelämnas). På `lp-eslcl-sa4.wiki`: `2400955` har tre kartor med `statsId` 245591, 245602, 245605. `mapRounds` på BB:s Inferno → `{ t1: 13, t2: 6 }`. En karta utan `stats=` → `statsId null`.
- [ ] **Step 2:** Kör → FAIL.
- [ ] **Step 3:** Implementera. Tidszoner i en tabell (SGT +8, CET +1, CEST +2, EET +2, EEST +3, MSK +3, BRT −3, EST −5, EDT −4, PST −8, PDT −7, UTC/GMT 0; okänd → UTC). `bestOf` ur `|bestof=` i blocket, annars antal `mapN=`-platser.
- [ ] **Step 4:** Kör → PASS.
- [ ] **Step 5:** Commit `CS2: tolka Liquipedias matchmallar`.

### Task 4: Parning och kontroller

**Files:**
- Create: `lib/cs2/results/check.ts`
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Consumes: Task 2-typer, Task 3-typer.
- Produces:
  `pairByMaps(lp: LpWikiMatch, candidates: Bo3MatchDetail[]): { detail: Bo3MatchDetail; opp1Bo3Clan: string } | null` — kandidat godkänns när spelade kartor (i ordning, kanoniska namn) och varje kartas rundor stämmer i en och samma orientering; exakt en godkänd → den, annars null. `opp1Bo3Clan` = det bo3.gg-klannamn som har opponent1:s rundor.
  `roundsFromBo3(rounds: Bo3Round[], team1Clan: string): RoundOutcome[]` — `end_reason`: `TargetBombed → bomb_exploded`, `BombDefused → bomb_defused`, `TargetSaved → time`, `CTWin`/`TerroristsWin → elimination`, annat → `unknown`.
  `checkMap(input: { team1Rounds: number; team2Rounds: number; lpSides: { t1t; t1ct; t2t; t2ct } | null; rounds: RoundOutcome[]; players: Array<{ teamSide: 1 | 2; kills: number; deaths: number; known: boolean | null }> }): string | null` — orsak eller null. Ordning: rundantal ≠ summa → `"rundor"`; sidorundor ≠ Liquipedia → `"sidor"`; < 5 eller > 6 spelare för ett lag → `"spelare"`; kills > 5·rundor+2 eller |kills − motståndarnas deaths| > 3 → `"kills"`; färre än 4 `known === true` när laget har ≥ 5 kända spelare → `"fel lag"`.
  `ratingToHltv(bo3: number): number` och `BO3_RATING_FIT = { a: -0.745, b: 0.303, measured: "2026-12-06" }`.

- [ ] **Step 1: Test**
  - Aurora–NiP Mirage (fixtur) passerar `checkMap` → `null`.
  - 245551-fixturen → `"kills"`.
  - 245486-fixturen med BetBoom/Legacy som kända spelare → `"fel lag"` (eller `"rundor"` — testa att den inte är null och att orsaken är en av dem).
  - `pairByMaps` mot två `gamerlegion-vs-saw`-kandidater samma dag väljer den med rätt kartföljd; två identiska kandidater → `null`.
  - `roundsFromBo3` på en `TargetSaved`-runda vunnen av team1 på CT → `{ winner: "team1", side: "ct", reason: "time" }`.
  - `ratingToHltv(6.04)` ≈ 1.085 (±0.01).
- [ ] **Step 2:** Kör → FAIL. **Step 3:** Implementera. **Step 4:** Kör → PASS.
- [ ] **Step 5:** Commit `CS2: parning och kontroller för bo3.gg-kartor`.

### Task 5: Plan för en match (ren) och skrivning

**Files:**
- Create: `lib/cs2/results/plan.ts`, `lib/cs2/results/write.ts`
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Consumes: Task 1 (`syntheticId`), Task 3, Task 4.
- Produces:
  `ResultPlan { match: { id: number; team1Id: number; team2Id: number; team1Name; team2Name; format: "bo1" | "bo3" | "bo5"; startAt: Date; eventName: string | null; score1: number; score2: number; winnerId: number | null; status: "finished" | "cancelled"; lineups }; maps: PlannedMap[]; skipped: Array<{ mapNumber: number; reason: string }>; newPlayers: Array<{ id: number; nickname: string; teamId: number; steamId: string | null; bo3PlayerId: number | null }>; newTeams: Array<{ id: number; name: string; slug: string | null; bo3TeamId: number }> }`,
  `PlannedMap { id: number; mapNumber; mapName; playedAt: Date; team1Rounds; team2Rounds; team1StartSide: Side | null; sides: { team1Ct; team1T; team2Ct; team2T; otRounds } | null; roundHistory: RoundOutcome[] | null; winnerId; statsSource: "bo3" | "liquipedia"; players: Array<{ playerId; nickname; teamId; kills; deaths; assists; headshots; adr; kast; rating; openingDiff }> }`,
  `planMatch(input: { matchId: number; team1Id: number; team2Id: number; lp: LpWikiMatch | null; bo3: { detail: Bo3MatchDetail; team1Clan: string; games: Array<{ game: Bo3GameDetail; players: Bo3PlayerStat[] }> } | null; playerIds: Map<string, number>; known: Map<number, Set<number>>; liquipediaOnly: boolean }): ResultPlan` där `playerIds` nycklas `"<teamSide>:<steamId>"` → cs2-id (upplöst i Task 6).
  `writePlan(db: PrismaClient, plan: ResultPlan, opts: { force: boolean }): Promise<{ maps: number; skippedExisting: number }>`.

- [ ] **Step 1: Test** (`planMatch`, utan databas):
  - BB–Nemiga med Liquipedia + bo3.gg: kart-id = 245394/245398/245403, `statsSource "bo3"`, `score1/score2` = 2/1 enligt kartorna, `players.length === 10` per karta.
  - bo1: `score1/score2` = kartans rundor (13/11).
  - Liquipedia-karta utan `statsId` → `id === syntheticId(game.id)`.
  - `liquipediaOnly: true` → kartor med `statsSource "liquipedia"`, `roundHistory null`, `players []`, sidorundor ur Liquipedia.
  - Karta som fallerar `checkMap` hamnar i `skipped` med orsaken och saknas i `maps`.
  - `walkover` → `status "cancelled"`, inga kartor.
- [ ] **Step 2:** Kör → FAIL. **Step 3:** Implementera `planMatch`; `writePlan` i en transaktion per match: upsert `Cs2Team`/`Cs2Player` för nya, `cs2Match.upsert`, per karta som inte har `statsFetchedAt` (eller `force`): `cs2Map.upsert` med `statsFetchedAt: new Date()`, `cs2PlayerMap.deleteMany` + `createMany` (`side: "all"`), `setLink` för nya lag/spelare/match/kartor, `Cs2SteamLink` (`source: "bo3"`) för nya steam-id. **Step 4:** Kör → PASS.
- [ ] **Step 5:** Commit `CS2: plan och skrivning av ett matchresultat`.

### Task 6: Orkestrering, rankning, trupper, historik, skript

**Files:**
- Create: `lib/cs2/results/vrs.ts`, `lib/cs2/results/run.ts`, `scripts/cs2/results.ts`
- Modify: `package.json` (`"cs2:results": "tsx scripts/cs2/results.ts"`)
- Test: `tests/cs2Results.test.ts`

**Interfaces:**
- Consumes: Task 1–5, `settleProjections` (`lib/cs2/settle.ts`), `matchTeam` (`lib/cs2/propsMatch.ts`), `canonicalMap`.
- Produces: `parseVrs(md: string): Array<{ rank: number; points: number; name: string; roster: string[] }>`; `runResults(db: PrismaClient, deps: { bo3: Bo3Client; lp: LiquipediaClient; fetchText: (url: string) => Promise<string> }, opts: { dryRun: boolean; compare: boolean; force: boolean; days: number; now: Date }, log: (s: string) => void): Promise<ResultsSummary>`; `ResultsSummary { matches; maps; liquipediaOnly; skipped: Array<{ matchId: number; mapNumber: number; reason: string }>; newTeams; newPlayers; settled; backfilled; rankingApplied: string | null; bo3Calls; lpCalls; fatal: string | null }`; `summaryLine(s: ResultsSummary): string`.

Orkestreringens ordning och regler står i specens steg 1–11; här bara det specen lämnar öppet:
- Spelarupplösning: kopplingstabell (`player`, bo3 player id) → `Cs2SteamLink` → `matchPlayer(nick, lagets kända spelare)` där kända = spelare med `teamId` = laget plus spelare i lagets 10 senaste kartor; uteslutning när exakt en bo3-spelare och en känd spelare återstår → annars `syntheticId(bo3 player id)` (eller `syntheticId` av steam-profilens id om player saknas).
- Orientering mot databasens team1: räkna bo3-spelare per lag som löses till spelare som spelat för `team1Id` de senaste 6 mån; flest vinner; lika → kopplingstabell → `matchTeam` på fullständiga namn; fortfarande oklart → ingen bo3-data.
- Trupper: efter skrivning, per lag med ny karta, `teamId` för de fem i senaste kartan; `updateMany` sätter `teamId: null` för lagets övriga spelare utan karta för laget de senaste 30 dagarna.
- Historik vid behov: lag i kommande matcher (48 h) mot bevakat lag med < 10 kartor på 6 mån → `bo3.teamMatches(bo3TeamId, now − 90 d)`, högst 20 matcher per körning, väg b (syntetiska id) med samma kontroller.
- `--compare`: för kartor som redan har HLTV-statistik, jämför kills/deaths/HS per spelare och rundhistorik, skriv ut andelar som i specens tabell; skriver inget.
- Fatal: bo3.gg eller Liquipedia svarar inte alls (första anropet faller två gånger) → `fatal`, exit 1. Fler än hälften av försökta kartor i `skipped` → exit 1.
- `summaryLine`: `"<matches> matcher, <maps> kartor (<liquipediaOnly> utan spelare), <skipped> hoppade över[: första orsak]"`.

- [ ] **Step 1: Test** `parseVrs` på de 20 första raderna av november-filen (fixtur `tests/fixtures/cs2/vrs-2026-11-02.md`): `[0] = { rank: 1, points: 1960, name: "MOUZ", roster: ["PR", "Spinx", "torzsi", "xelex", "xertioN"] }`, `length >= 15`; `summaryLine` för en summering med 2 hoppade (orsak "kills") → `"5 matcher, 12 kartor (1 utan spelare), 2 hoppade över: kills"`.
- [ ] **Step 2:** Kör → FAIL. **Step 3:** Implementera `vrs.ts`, `run.ts`, skriptet (flaggor `--dry-run`, `--compare`, `--force`, `--days N` standard 7; laddar `.env.local` + `.env` som `fixtures.ts`; `transportFromEnv()`; `GITHUB_TOKEN` som Bearer i GitHub-API-anropet om satt). **Step 4:** Kör → PASS; `npx tsc --noEmit -p .` → inga nya fel i ändrade filer.
- [ ] **Step 5:** Commit `CS2: cs2:results — molninläsning av spelade matcher`.

### Task 7: Pseudoveto ur spelade kartor

**Files:**
- Modify: `lib/cs2/veto.ts` (`VetoHistoryRow.w?: number`, vikten multipliceras i `vetoProfile`; ny `pseudoVetoRows`)
- Modify: `lib/cs2/matchup.ts:246-256` (historiken får pseudorader för lagens avslutade matcher utan `Cs2Veto`)
- Test: `tests/cs2Models.test.ts` (befintlig vetosvit)

**Interfaces:**
- Produces: `pseudoVetoRows(m: { format: string; team1Id: number; team2Id: number; at: Date; played: string[]; pool: string[] }): VetoHistoryRow[]` — picks = `played.slice(0, bo3 ? 2 : bo5 ? 4 : 0)` som `pick`, `w: 0.5`, för båda lagen; varje karta i `pool` som inte spelats som `ban`, `w: 0.5`, för båda.

- [ ] **Step 1: Test** bo3 med `played ["mirage","inferno","nuke"]`, pool om 7 → 2 picks × 2 lag + 4 ban × 2 lag = 12 rader, alla `w 0.5`; `vetoProfile` på raderna för team1 ger `pick.mirage === 0.5` (nu = `at`) och `weight === 3`; rader utan `w` väger som i dag (befintliga vetotester gröna).
- [ ] **Step 2:** Kör → FAIL. **Step 3:** Implementera; i `matchup.ts` hämtas lagens avslutade matcher (6 mån) utan veto-rader med kartor, och pool = matchens `pool`. **Step 4:** `npx vitest run tests/cs2Models.test.ts` → PASS.
- [ ] **Step 5:** Commit `CS2: kartval ur spelade kartor när veto saknas`.

### Task 8: HLTV-samexistens och "Uppdaterad"

**Files:**
- Modify: `lib/cs2/ingest.ts` (`applyMatchPage`: ta bort matchens kartor med `isSyntheticId(id)` före kartupserten; sätt `statsSource: "hltv"` i `applyMapStats`)
- Modify: `app/(app)/cs2/page.tsx:239` (`<Freshness job="cs2:results" />`)
- Test: `tests/cs2Hltv.test.ts`

- [ ] **Step 1: Test** `applyMatchPage` med en fake-db (mönster från `tests/cs2DemoRun.test.ts`) där matchen har en karta med id `syntheticId(5)`: `cs2Map.deleteMany` anropas med `{ where: { matchId, id: { gte: SYNTHETIC_ID_BASE } } }`.
- [ ] **Step 2:** FAIL → **Step 3:** implementera → **Step 4:** PASS (`npx vitest run tests/cs2Hltv.test.ts`).
- [ ] **Step 5:** Commit `CS2: HLTV ersätter syntetiska kartor; Uppdaterad läser cs2:results`.

### Task 9: Torrkörning och jämförelse mot HLTV (prod-databasen, ingen skrivning)

- [ ] **Step 1:** `npx tsx scripts/cs2/results.ts --dry-run --days 7` → sammanfattningsrad; inga `fatal`; hoppade kartor har begripliga orsaker.
- [ ] **Step 2:** `npx tsx scripts/cs2/results.ts --compare --days 8` → kills ≥ 95 % lika, rundhistorik ≥ 98 % lika på kartor som HLTV skrivit. Annars: felsök (superpowers:systematic-debugging) innan vidare.
- [ ] **Step 3:** Notera siffrorna i anteckningsfilen och i PR-texten.

### Task 10: Molnet, uppgifterna, PR

**Files:**
- Modify: `.github/workflows/moln-cs2.yml`, `scripts/install-tasks.ps1`
- Modify (minne, utanför repot): `lokala-schemalagda-jobb.md`, `moln-jobb-github-actions.md`, `hltv-blocked.md`, `MEMORY.md`

- [ ] **Step 1:** `moln-cs2.yml`: `steps` blir `cs2:fixtures`, sedan `cs2:results` när `github.event_name == 'workflow_dispatch'` eller `cs2-results` finns i `MOLN_JOBB` (byggs som uttryck i `with.steps`), sedan `cs2:lines`. `max-minutes` 25, `timeout-minutes` 40 oförändrat; `GITHUB_TOKEN` skickas som env till körningen (lägg `GITHUB_TOKEN: ${{ github.token }}` i `moln-jobb.yml`:s `env`).
- [ ] **Step 2:** `install-tasks.ps1`: Cs2Update och CatchUp registreras inte och avregistreras vid ominstallation (samma lista som PR #61 använde).
- [ ] **Step 3:** `npx vitest run` → hela sviten grön; `npx tsc --noEmit -p .` → inga nya fel.
- [ ] **Step 4:** Pusha grenen; `gh workflow run moln-cs2.yml --ref claude/cs2-moln-resultat`; följ körningen (`gh run watch`) → `moln:cs2:results ok` i SyncLog. Faller curl på 403: sätt `BO3_TRANSPORT=scrapling` och lägg till Python + `pip install -r scrapers/requirements.txt` i `moln-jobb.yml` bakom en input `python: true`, kör igen.
- [ ] **Step 5:** Öppna PR mot main med mätningarna, övergångsplanen (specens "Övergång") och att `cs2-results` ska läggas i `MOLN_JOBB` efter merge.
- [ ] **Step 6:** Uppdatera minnesfilerna.
