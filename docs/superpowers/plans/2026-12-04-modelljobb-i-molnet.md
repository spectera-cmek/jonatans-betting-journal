# Modelljobben i molnet — implementationsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** NBA:s fem jobb, CS2-linjerna (med kommande matcher från Liquipedia) och skottmodellen (från ESPN) körs på schema i GitHub Actions, med `moln:`-rader i SyncLog och ntfy vid fel.

**Architecture:** Samma npm-skript som i dag körs av `scripts/runJob.ts` i en GitHub-runner (`--origin moln`). En återanvändbar workflow gör setup, hemligheter, NBA-cache och tyst loggning; en liten workflow per jobb sätter schema och spärras av repo-variabeln `MOLN_JOBB`. Två nya inläsningar ersätter källor som spärrar molnet: `cs2:fixtures` (Liquipedia) och `shots:ingest:espn` (ESPN).

**Tech Stack:** TypeScript (tsx), Prisma 5 (fyra scheman), cheerio, vitest, GitHub Actions (`actions/cache`).

**Spec:** `docs/superpowers/specs/2026-12-04-modelljobb-i-molnet-design.md`

## Global Constraints

- SyncLog-kind för molnkörningar: `moln:<npm-skript>`; lokala behåller `lokal:<npm-skript>`.
- Inga personuppgifter i User-Agent mot Liquipedia/ESPN: `BettingTracker/1.0 (personal non-commercial model)`.
- Liquipedia: `action=parse` högst 1 anrop per 30 s, övriga anrop ≥ 2 s isär, alltid gzip.
- NBA-historiken `.cache/nba/history.json` återställs före och sparas efter varje NBA-körning.
- Konsolen i GitHub visar bara sammanfattningsraden, vid fel de sista 40 raderna. Inga artefakter.
- Kör aldrig `npm run generate`/`build` i worktreen, bara `npx prisma generate --schema prisma/<cs2|nba|shots>.prisma`.
- Schema-tider i UTC = svensk vintertid − 1 h, på udda minuter.
- De lokala Windows-uppgifterna rörs inte förrän molnversionen av samma jobb har en `ok`-rad i SyncLog.

## Review Focus

1. Liquipedia-sidan saknar HLTV-länk för en kommande match → matchen hoppas över, inget skrivs med påhittat id.
2. En match som HLTV redan skrivit (finns i `Cs2Match`) skrivs aldrig över av `cs2:fixtures`, inte ens namn eller tid.
3. ESPN-match med lag som saknar alias → nytt `espn_t_<id>`, ingen krasch; samma match körd två gånger → en rad, inte två.
4. NBA-cachen saknas (första körningen eller borttagen) → körningen går ändå, men loggar "ur cachen 0" så att det syns.
5. `runJob` utan `--origin` beter sig exakt som i dag (`lokal:`), så Windows-uppgifterna påverkas inte av mergen.

---

### Task 1: Körarens ursprung och färskhet för båda

**Files:**
- Modify: `lib/localJobs.ts` (`syncKind`, `parseRunArgs`)
- Modify: `scripts/runJob.ts`
- Modify: `app/api/freshness/route.ts`
- Test: `tests/localJobs.test.ts`

**Interfaces:**
- Produces: `type JobOrigin = "lokal" | "moln"`; `syncKind(script: string, origin: JobOrigin = "lokal"): string`; `parseRunArgs(argv) → { maxMinutes, origin: JobOrigin, script, args }` där `--origin <x>` och `--max-minutes N` får komma i valfri ordning före skriptet; `freshnessKinds(job: string): string[]` → `["lokal:<job>", "moln:<job>"]`.

- [ ] **Step 1: Failing tests** — `syncKind("cs2:lines", "moln") === "moln:cs2:lines"`, `syncKind("cs2:lines") === "lokal:cs2:lines"`; `parseRunArgs(["--origin","moln","--max-minutes","25","cs2:lines"])` → `{ origin: "moln", maxMinutes: 25, script: "cs2:lines", args: [] }`; `parseRunArgs(["cs2:lines"]).origin === "lokal"`; `parseRunArgs(["--origin","x","a:b"])` kastar; `freshnessKinds("nba:update")` → `["lokal:nba:update","moln:nba:update"]`.
- [ ] **Step 2:** `npx vitest run tests/localJobs.test.ts` → FAIL.
- [ ] **Step 3:** Implementera. `runJob.ts`: använd `origin` i båda `syncKind`-anropen och i notistiteln (`"<skript> misslyckades (moln)"` när moln). Skriv dessutom en sista rad till stdout: `<skript> · <summary>` (bara den raden; resten går som i dag bara till loggfilen). Freshness-routen: `where: { kind: { in: freshnessKinds(job) } }`.
- [ ] **Step 4:** `npx vitest run tests/localJobs.test.ts` → PASS; `npx tsc --noEmit -p .` utan nya fel.
- [ ] **Step 5:** Commit.

### Task 2: Återanvändbar workflow + CS2-linjer i molnet

**Files:**
- Create: `.github/workflows/moln-jobb.yml` (`on: workflow_call`)
- Create: `.github/workflows/moln-cs2.yml`

**Interfaces:**
- Produces (workflow_call-inputs): `job` (sträng, namn i `MOLN_JOBB`), `steps` (sträng: en `npm-skript [args]` per rad, körs i ordning via `npx tsx scripts/runJob.ts --origin moln --max-minutes <max> <rad>`), `max-minutes` (nummer), `nba-cache` (bool, standard false), `timeout-minutes` (nummer). Hemligheter: `secrets: inherit`.

- [ ] **Step 1:** `moln-jobb.yml`: ubuntu-latest, Node 22 med npm-cache, `npm ci` (alla `*_DATABASE_URL*`, `DIRECT_URL`, `NTFY_TOPIC`, `ODDSPAPI_KEY`, `ODDSPAPI_BOOKMAKER` från secrets på jobbnivå), valfri `actions/cache/restore` (`path: .cache/nba/history.json`, `key: nba-history-${{ github.run_id }}`, `restore-keys: nba-history-`), stegen, `actions/cache/save` med `if: always() && inputs.nba-cache`. Ett avslutande steg `if: failure()` skriver `tail -n 40` av `.claude/logs/*.log`. Exit-koden från runJob fäller steget.
- [ ] **Step 2:** `moln-cs2.yml`: `schedule: cron "7 */2 * * *"` + `workflow_dispatch`; jobbets `if: github.event_name == 'workflow_dispatch' || contains(format(',{0},', vars.MOLN_JOBB), ',cs2-lines,')`; `concurrency: moln-cs2`; anropar `moln-jobb.yml` med `steps: "cs2:lines"` (Task 3 lägger till `cs2:fixtures` före), `max-minutes: 25`.
- [ ] **Step 3:** Verifiera syntax: `npx --yes @action-validator/cli .github/workflows/moln-cs2.yml` (eller `actionlint` om den finns) utan fel.
- [ ] **Step 4:** Commit.

### Task 3: Kommande CS2-matcher från Liquipedia (`cs2:fixtures`)

**Files:**
- Create: `lib/cs2/liquipedia.ts`
- Create: `scripts/cs2/fixtures.ts`; Modify: `package.json` (`"cs2:fixtures": "tsx scripts/cs2/fixtures.ts"`)
- Test: `tests/cs2Liquipedia.test.ts`, fixtures `tests/fixtures/cs2/liquipedia-matches.html`, `tests/fixtures/cs2/liquipedia-stage3.html` (nedkortade utdrag av riktiga svar, några kort/rutor)
- Modify: `.github/workflows/moln-cs2.yml` (`steps: "cs2:fixtures\ncs2:lines"`)

**Interfaces:**
- Consumes: `matchTeam(name, teams)` från `lib/cs2/propsMatch.ts`.
- Produces:
  - `interface LpTickerCard { startAt: Date; team1: string; team2: string; bestOf: number | null; tournamentPage: string }` — `parseMatchTicker(html: string): LpTickerCard[]` (sidan `Liquipedia:Matches`, `.match-ticker-card`, `data-match-timestamp`, `.team-name`, `Bo\d`, turneringslänkens title utan `#…`).
  - `interface LpMatch { hltvId: number; startAt: Date | null; team1: string; team2: string; bestOf: number | null }` — `parseTournamentMatches(html: string): LpMatch[]` (varje `.brkts-match-info-popup`: första `data-timestamp`, de två `.team-name`, `(Bo\d)`, `hltv.org/matches/(\d+)`; rutor utan HLTV-länk utelämnas).
  - `class LiquipediaClient { parse(page: string): Promise<string> }` — håller 30 s mellan parse-anrop, gzip, UA enligt Global Constraints.
  - `planNewMatches(matches: LpMatch[], existingIds: Set<number>, teams: {id:number;name:string;tracked:boolean}[], now: Date, hours = 48): Prisma.Cs2MatchCreateManyInput[]` — bara matcher som saknas, startar inom `hours`, och där minst ett lag är bevakat; `format = bo${bestOf}` (null → `"bo3"`), `status "scheduled"`, `team1Id/team2Id` via `matchTeam` (null om okänt).
- [ ] **Step 1: Failing tests** — `parseMatchTicker(fixture)` ger kortet G2 Esports–Legacy, `startAt = 2026-12-04T04:00:00Z`, `bestOf 3`, `tournamentPage "PGL/2026/Singapore/Stage 3"`; `parseTournamentMatches(fixture)` innehåller `{ hltvId: 2400776, team1: "FUT Esports", team2: "Team Spirit", bestOf: 3, startAt: 2026-12-04T09:00:00Z }`; en ruta utan HLTV-länk ger ingen rad; `planNewMatches` hoppar över id i `existingIds`, matcher utanför 48 h och matcher utan bevakat lag, och sätter `team2Id` för "Team Spirit" mot `{id: 7020, name: "Spirit"}`.
- [ ] **Step 2:** `npx vitest run tests/cs2Liquipedia.test.ts` → FAIL.
- [ ] **Step 3:** Implementera parsers och `planNewMatches` (cheerio som i `lib/cs2/hltv/parse.ts`). `scripts/cs2/fixtures.ts`: parse `Liquipedia:Matches` → kort inom 48 h med bevakat lag → unika turneringssidor (högst 4) → parse var och en → `planNewMatches` → `createMany({ skipDuplicates: true })`. Sista raden: `N nya matcher från Liquipedia (M turneringssidor)`. `--dry-run` skriver bara ut.
- [ ] **Step 4:** Tester PASS; `npx tsx scripts/cs2/fixtures.ts --dry-run` mot riktiga Liquipedia listar dagens majormatcher med HLTV-id som redan finns (0 nya) utan fel.
- [ ] **Step 5:** Uppdatera `moln-cs2.yml`, commit.

### Task 4: NBA-jobben i molnet

**Files:**
- Create: `.github/workflows/moln-nba-update.yml`, `moln-nba-closing.yml`, `moln-nba-lineups.yml`, `moln-nba-smarkets.yml`, `moln-nba-live.yml`

**Interfaces:**
- Consumes: `moln-jobb.yml` (Task 2) med `nba-cache: true`.

- [ ] **Step 1:** Fyra DB-skrivande workflows med `concurrency: { group: moln-nba, cancel-in-progress: false }`, `MOLN_JOBB`-namn `nba-update`, `nba-closing`, `nba-lineups`, `nba-smarkets`, scheman (UTC): update `7 12 * * *`; closing `37 22 * * *`; lineups `7,37 23 * * *` + `7,37 0-2 * * *` + `7 3 * * *`; smarkets `5 11-23 * * *` + `5 0-2 * * *`. `max-minutes` 25 (update 40).
- [ ] **Step 2:** `moln-nba-live.yml`: tre scheman `3 11 * * *`, `3 17 * * *`, `3 23 * * *`; steget väljer `--until` ur `github.event.schedule` (11→18, 17→0, 23→6; dispatch-input `until`); egen `concurrency: moln-nba-live`; `max-minutes 355`, `timeout-minutes 360`, `nba-cache: false`.
- [ ] **Step 3:** Validera workflowsyntax som i Task 2, commit.

### Task 5: Skottmodellen från ESPN (`shots:ingest:espn`)

**Files:**
- Modify: `prisma/shots.prisma` (ny `ShotTeamAlias`)
- Create: `lib/shots/espn.ts`, `lib/shots/espnTeams.ts`, `scripts/shots/ingestEspn.ts`; Modify: `package.json` (`"shots:ingest:espn": "tsx scripts/shots/ingestEspn.ts"`)
- Test: `tests/shotsEspn.test.ts`, fixtures `tests/fixtures/espn/soccer-scoreboard-eng1.json`, `tests/fixtures/espn/soccer-summary.json`
- Create: `.github/workflows/moln-shots.yml`

**Interfaces:**
- Produces:
  - `model ShotTeamAlias { source String; externalId String; teamId String; name String; leagueKey String; createdAt DateTime @default(now()); @@id([source, externalId]) }`
  - `ESPN_LEAGUES: Record<string, string>` = `{ "premier-league": "eng.1", laliga: "esp.1", allsvenskan: "swe.1", "europa-league": "uefa.europa" }`
  - `interface EspnFixture { eventId: string; kickoffAt: Date; status: "scheduled"|"live"|"finished"|"postponed"|"cancelled"; home: { id: string; name: string }; away: { id: string; name: string } }` — `parseSoccerScoreboard(json): EspnFixture[]`
  - `parseSoccerStats(json): ShotTotals | null` — samma `ShotTotals` som `lib/sofascore/parse.ts` (`totalShots`, `shotsOnTarget`, `wonCorners`, `possessionPct`; xG null); null när boxscore saknar lag/statistik.
  - `buildAliases(espn: EspnFixture[], rows: {id:string;kickoffAt:Date;homeTeamId:string;awayTeamId:string;homeTeamName:string;awayTeamName:string}[]): Map<string, {teamId:string; name:string}>` — kandidater = rader med avspark ± 2 h; välj den med högst namnlikhet för båda lagen; röst per ESPN-lag; godta vid ≥ 2 röster och ≥ 80 % enighet.
  - `findExisting(f: EspnFixture, home: string, away: string, rows): string | null` — rad med samma lag-id och avspark ± 36 h.
- [ ] **Step 1: Failing tests** — scoreboard-fixturen ger Everton–Liverpool `eventId "401879229"`, status `finished`; summary-fixturen ger `{ homeShots: 14, awayShots: 21, homeSot: 4, awaySot: 3, homeCorners: 5, awayCorners: 9, homeXg: null }`; `buildAliases` mappar ESPN-lag till `ss_t_…` efter två samstämmiga matcher och lämnar ett lag med en enda röst omappat; `findExisting` hittar `ss_`-raden flyttad 30 h men inte 40 h.
- [ ] **Step 2:** `npx vitest run tests/shotsEspn.test.ts` → FAIL.
- [ ] **Step 3:** Implementera. Skriptet per liga: hämta månaderna `YYYYMM` för (nu − 3 d) … (nu + 10 d) (`?dates=YYYYMM`), läs alias ur DB, bygg nya alias ur ESPN-data för innevarande + föregående månad mot raderna med statistik, spara nya alias, omappade lag → `espn_t_<id>`. För varje fixture: befintlig rad (`findExisting`) uppdateras med tid/status, annars skapas `espn_<eventId>` (`competitionId "espn_<liga>"`). Spelade matcher utan `statsFetchedAt` → summary → statistik + `statsFetchedAt`; ingen statistik efter 2 dygn → `statsFetchedAt` ändå (som Sofascore-skriptet). Utan `--confirm` bara räkning. Sista raden: `N fixtures, M matchstatistik, K nya lag-alias`.
- [ ] **Step 4:** `npx prisma generate --schema prisma/shots.prisma`; `npx prisma migrate diff --from-url "$SHOTS_DATABASE_URL_UNPOOLED" --to-schema-datamodel prisma/shots.prisma --script` visar bara `CREATE TABLE "ShotTeamAlias"`; först då `npx prisma db push --schema prisma/shots.prisma`.
- [ ] **Step 5:** Tester PASS; `npx tsx scripts/shots/ingestEspn.ts` (utan `--confirm`) listar alla fyra ligor, alias för ≥ 90 % av lagen i PL/LaLiga/Allsvenskan, 0 dubbletter. Sedan `--confirm` en gång lokalt.
- [ ] **Step 6:** `moln-shots.yml` (`7 8 * * *`, `MOLN_JOBB`-namn `shots`, `steps: "shots:ingest:espn --confirm"`, `max-minutes 25`), commit.

### Task 6: PR, hemligheter och verifiering (drift)

- [ ] **Step 1:** `npm test` (hela sviten) PASS i worktreen. Push grenen, öppna PR mot main.
- [ ] **Step 2:** Jonatan kör `gh secret set -f .env` i huvudmappen (lägger alla nycklar i `.env` som repo-hemligheter).
- [ ] **Step 3:** Efter merge: kör varje workflow en gång med `gh workflow run moln-<jobb>.yml`, kontrollera `moln:<skript>`-raden i SyncLog och att GitHub-loggen bara visar sammanfattningen.
- [ ] **Step 4:** Med Jonatans ok, ett jobb i taget: lägg jobbets namn i `MOLN_JOBB` (`gh variable set MOLN_JOBB`) och stäng av motsvarande Windows-uppgift (`Disable-ScheduledTask`). Shots: lokala uppgiften stängs först när ESPN-jobbet haft en `ok`-rad.
