# CS2-resultat i molnet (HLTV pensioneras) — design

2026-12-06 · Status: utkast, väntar på Jonatans godkännande · Gren: `claude/cs2-moln-resultat`

## Varför

`cs2:update` (HLTV via Scrapling) är det sista modelljobbet som kräver Jonatans dator. När datorn sover kommer
spelade matcher inte in: senaste `lokal:cs2:update` i SyncLog var 2026-12-03 16:40 UTC, så Stage 3 R4–R5 av
PGL Major saknades i tre dagar. Modellens ratings, kills-historik, facit och kommande matchers motståndare bygger på
de spelade kartorna. Jonatan vill att datan kommer in utan datorn och har valt att **pensionera HLTV helt**
(2026-12-06), efter mätningen nedan.

## Vad mätningarna visade (2026-12-06)

Detaljer och skript: anteckningsfilen `cs2-moln-ingest-recon-2026-12-06.md` i sessionernas notes-mapp och
worktreens `.claude/tmp/{bo3probe,vetotest,ablation,lpcover}.ts`.

**bo3.gg mot HLTV-raderna i databasen, 2026-11-28 → 12-04 (70 avslutade matcher, 160 kartor):**

| | Utfall |
|---|---|
| Matcher som finns på bo3.gg | 66/70 (4 namnmissar i tier 2–3) |
| Rundhistorik (vinnare + sida per runda) identisk | 157/158 kartor |
| Rundor per lag och sida identiska | 156/158 |
| Kills identiska | 95,5 % av 1 542 spelare-kartor; 54 är bo3 −1, ~10 övriga |
| Deaths / headshots identiska | 98 % / 98 % |
| ADR | bo3 +1,1 i snitt (median +0,6) |
| Assists | 59 % lika (olika definition) |
| Spelare kopplade till HLTV-id | 1 106 via `Cs2SteamLink`, 436 via nick i kartans tio, 39 okopplade (steam-namn som "snw666") |
| Trasig bo3-data | 2 kartor: 245551 alla siffror exakt dubblade; 245486 en annan matchs spelare och 1–13 i stället för 10–13 |
| Veto | 0/66 hos bo3.gg (databasen har veto för 66/66) |

**Modellen utan HLTV:**
- Kills-modellen läser bara `side = "all"`-kills: −1 kill på 3,5 % av spelare-kartorna = −0,035 kills per karta,
  mot modellens MAE 4,2.
- Backtest 12 mån (8 097 kartor, 532 med demofakta): med demos kills-MAE 4,209 / log-score 3,0747, utan demos
  4,205 / 3,0738. Kartvinnare och rundor rör inte demos. Demos tillför alltså inget mätbart.
- Vetohistorik, walk-forward på 2 074 matcher med fullt veto (sedan 2026-08-08): log-loss för vilken karta som blir
  karta 1 — HLTV-veto 1,803, "bara spelade kartor" 1,818, ingen historik 1,946. Per karta 1,782 / 1,840 / 1,946.
  Spelade kartor behåller ~90 % av vinsten på karta 1 och ~65 % totalt. HLTV:s team1 börjar vetot bara i 37 % av
  matcherna, så kartordningen säger inte vem som valde.
- bo3.gg:s rating korrelerar 0,92 med HLTV:s per spelare och karta; HLTV ≈ −0,745 + 0,303 · bo3 (residual-sd 0,14).
- HLTV:s `openingDiff` är null i alla färska rader (parsern fyller den inte längre).

**Liquipedia** (wikitext via `action=query`, 2 s-regeln, inte parse-regelns 30 s): matchmallarna har `hltv=<match-id>`,
per karta `map=`, `t1firstside`, `t1t/t1ct/t2t/t2ct` och `stats=<HLTV:s mapstatsid>`; `finished=skip` för ospelade.
`list=search insource:"hltv=<id>"` hittade 30/30 stickprov (Major, ESL CL Europa + Sydamerika, ROG JOURNEY, CCT).
Inget veto i wikitexten. Spelarsidor har `steam64ID`, inget HLTV-id.

**bo3.gg-API:t** (`api.bo3.gg/api/v1`): Node:s `fetch` får Cloudflare-403 även med webbläsar-UA, curl med samma UA
får 200; molnprovet 2026-12-04 nådde det via Scrapling-workerns http-läge. `steam_id_64` är ett 17-siffrigt
JSON-tal och måste citeras före `JSON.parse`. Bra slutpunkter: `/matches?filter[...]` (dagens avslutade),
`/matches/<slug>?scope=show-match&with=games`, `/matches/<slug>/games/<de_karta>` (rundor med sida, slutorsak,
lagdata per runda), `/games/<id>/players_stats`, `/games/<id>/rounds/<n>/players_stats` (per spelare och runda →
CT/T går att räkna fram), `/games/<id>/kills_matrix` (vem dödade vem). Inga HLTV-id någonstans.

## Mål

1. Spelade matcher (serie, kartor, rundhistorik, rundor per sida, spelarnas scoreboard) kommer in i CS2-databasen
   från GitHub Actions inom ~2 timmar efter matchslut, utan Jonatans dator.
2. Samma id som i dag: HLTV:s match- och kart-id när Liquipedia har dem, så kommande matcher, Unibet-linjer och
   projektioner hänger ihop med resultatet och Facit avgör dem.
3. Inget skrivs som inte stämmer: bo3.gg-kartan kontrolleras mot Liquipedia (resultat, rundor per sida) och mot
   sig själv innan den sparas.
4. Rankning, trupper och motståndares historik sköts också i molnet.
5. Kartvalsmodellen behåller det mesta av vetohistorikens värde när nya veton slutar komma.
6. Windows-uppgifterna BettingTracker-Cs2Update, -Cs2MajorEvening och -CatchUp stängs av när molnjobbet visat sig
   hålla (Jonatans ja per uppgift).

## Inte nu (icke-mål)

- Betald källa. Sökt 2026-12-06: GRID (officiell ESL/BLAST/CCT-data, bara kommersiella avtal, betting kräver
  betting-plan), PandaScore (statistik kostar, villkoren förbjuder betting), balldontlie CS ($39,99/mån; samma
  bo3.gg-siffror, enda tillskottet är veto per match), Cito ($19–59/mån; "not an official or rights-cleared feed",
  troligen HLTV-skrap), FACEIT Data API (gratis men bara FACEIT-ligor). Inget slår bo3.gg + Liquipedia gratis.
  balldontlie-veto kan läggas till senare om kartvalet visar sig kosta i Facit.
- Demos, roller och gameplan-docens demofakta: slutar uppdateras. Befintliga rader och manuella roller ligger kvar.
- CT/T-rader per spelare (`side = "ct" | "t"` i `Cs2PlayerMap`): fylls inte. Går att räkna fram ur
  `/rounds/<n>/players_stats` (ett anrop per runda) om spelarsidan behöver dem; inte modellen.
- Kills-matrisen (killdueller) och bo3.gg:s ekonomi per runda: möjliga modellförbättringar, inte del av bytet.
- Att ta bort HLTV-koden. `cs2:update` finns kvar för manuella körningar.

## Får inte hända (anti-mål)

- En bo3.gg-karta paras ihop med fel match och avgör spel mot fel resultat.
- Samma match eller karta skrivs två gånger med olika id.
- Ett körningsfel syns inte: jobbet säger "ok" fast inget kom in.
- Hemligheter eller personuppgifter i de publika Actions-loggarna, eller i anrop till bo3.gg/Liquipedia.
- Windows-uppgifterna stängs av innan molnjobbet har `ok`-rader och stämmer mot HLTV.

## Vägar som vägdes

| Väg | För | Emot | Beslut |
|---|---|---|---|
| **A. Liquipedia ger id och kontroll, bo3.gg ger siffrorna** | HLTV:s id → linjer/projektioner hänger ihop; Liquipedia kontrollerar bo3.gg | två källor per match; Liquipedias `stats=` kan komma sent | **vald av Jonatan** |
| B. bo3.gg ensamt, paras på lagnamn och tid | en källa, enklare | namnparning gick fel i första provet (Falcons–100T ↔ MOUZ-match); bara intern kontroll | nej |
| C. Byt databasens id till bo3.gg:s | en källa utan id-problem | skriver om 8 000 kartor, alla linjer och projektioner | nej |
| D. HLTV fyller på när datorn är på | inget tappas | lokal uppgift kvar, två skrivare | nej — Jonatan valde molnet helt |

## Design

### Nytt skript `cs2:results` (`scripts/cs2/results.ts`, logik i `lib/cs2/results/`)

Körs i molnet mellan `cs2:fixtures` och `cs2:lines`. Ordning i en körning:

1. **Rankning.** Senaste `live/<år>/standings_global_*.md` från ValveSoftware/counter-strike_regional_standings.
   Filen hämtas via `raw.githubusercontent.com`; listningen via GitHub-API:t med `GITHUB_TOKEN` när den finns
   (runnerns IP delas, och utan token är taket 60 anrop/h). Tillämpas bara när filens datum är nyare än senast
   tillämpade (lagras som `Cs2ExternalId` med `kind = "vrs"` eller motsvarande; byggarens val). Lag paras med
   `matchTeam` mot `Cs2Team`; topp 50 blir `tracked` som i `applyRanking`. Ett topp 50-lag som saknas skapas via
   bo3.gg-uppslag på namn (syntetiskt id, se nedan).
2. **Vilka matcher.** Två vägar in, i den här ordningen:
   - **a. Matcher som redan finns:** `status` scheduled/live och `startAt` mellan 7 dagar och 1 timme sedan
     (skapade av `cs2:fixtures` eller tidigare av HLTV). De har HLTV:s id och söks på Liquipedia med
     `list=search insource:"hltv=<id>"`; turneringssidans wikitext hämtas en gång per sida och körning.
   - **b. Matcher som saknas:** bo3.gg:s avslutade matcher de senaste 3 dygnen där ett lag är bevakat eller har en
     kommande match mot ett bevakat lag ("vid behov", som HLTV-pipelinen), och som inte parades i a. Finns en
     databasmatch med samma två lag (via kopplingstabellen eller `matchTeam`) inom ±12 h paras den dit; annars får
     matchen syntetiska id. Dessa paras inte mot Liquipedia.
3. **Liquipedia-matchen.** Ur wikitexten (`action=query&prop=revisions`, högst ett anrop per 2 s, UA som i
   `lib/cs2/liquipedia.ts`): HLTV-id, lagens mallnamn, datum, `finished`, och per spelad karta: kartnamn,
   `t1firstside`, rundor per lag och sida, `stats=`. Formatet tas ur `bestof=` om det finns, annars ur antalet
   kartplatser (som `cs2:fixtures`).
4. **bo3.gg-matchen.** bo3.gg:s avslutade matcher listas per dygn en gång per körning (bara lag-id och
   serieresultat). Kandidater för en Liquipedia-match: datum ±1 dygn och samma serieresultat; för dem hämtas
   matchdetaljen. Parning sker på *kartföljd + kartresultat*: samma kartor i samma ordning med samma resultat (i
   någon lagordning) är i praktiken unikt. Lagnamnen kontrolleras dessutom med `matchTeam`, men avgör inte ensamma.
   Hittas ingen eller flera kandidater skrivs ingen bo3.gg-data (se steg 7).
5. **Lag och spelare.**
   - Orientering: vilket bo3.gg-lag som är Liquipedias opponent1 avgörs av rundorna per karta (opponent1:s
     `t1t + t1ct` = lagets rundor). Vilket som är databasens team1 avgörs först av spelarna (steam-länkade spelare
     som spelat för team1 tidigare), sedan av kopplingstabellen, sedan av `matchTeam` på bo3.gg:s fullständiga
     lagnamn. Går orienteringen inte att avgöra skrivs ingen bo3.gg-data.
   - Lag: kopplingstabell → databasmatchens lag-id (orienterade enligt ovan) → `matchTeam` mot `Cs2Team` →
     nytt lag med syntetiskt id. Kopplingen sparas.
   - Spelare: kopplingstabell (bo3.gg-spelar-id) → `Cs2SteamLink` (steam-id) → nick bland lagets kända spelare
     (senaste kartorna + `Cs2Player.teamId`), med uteslutning när fyra av fem är kända → ny spelare med syntetiskt id.
     Nya kopplingar sparas i kopplingstabellen och, för steam-id, i `Cs2SteamLink` (`source = "bo3"`).
   - **Syntetiska id** = 1 000 000 000 + bo3.gg-id (lag, spelare, match, karta). Positiva, så sidornas
     `Number(params.id)` fungerar, och långt över HLTV:s id (spelare ~25 k, kartor ~246 k, matcher ~2,4 M).
6. **Kontroll per karta innan något skrivs.** Alla måste hålla, annars hoppas kartan över och försöks igen nästa
   körning:
   - bo3.gg:s karta och resultat = Liquipedias (orienterat).
   - Antal rundor i bo3.gg:s rundlista = summan av resultatet; rundor per lag och sida = Liquipedias när de finns.
   - Fem spelare per lag (sex tillåts vid byte under kartan).
   - Per lag: kills ≤ 5 · rundor + 2, och lagets kills ≈ motståndarnas deaths (±3). Fångar den dubblade kartan.
   - När laget är känt: minst fyra av fem spelare kopplas till lagets kända spelare. Fångar fel match i bo3.gg.
7. **Skriva.**
   - `Cs2Match`: `status = "finished"`, resultat (bo1 i rundor som HLTV), `winnerId`, `format`, `eventName`
     (bo3.gg:s turneringsnamn), `lineups` ur spelarna. `pageFetchedAt` lämnas (det är HLTV-sidans stämpel).
   - `Cs2Map`: id = Liquipedias `stats=`, annars syntetiskt. Kartnamn till kanonisk nyckel (`Dust II` → `dust2`),
     `playedAt` = bo3.gg:s `begin_at`, rundor, rundor per sida, `team1StartSide`, `roundHistory`
     (`RoundOutcome`, slutorsak mappad från bo3.gg:s `end_reason`), `otRounds` och sidorundorna via befintliga
     `summarizeRounds`, `winnerId`, `statsFetchedAt`, `pickedById = null`, ny kolumn `statsSource = "bo3"`.
   - `Cs2PlayerMap`, bara `side = "all"`: kills, deaths, assists, headshots, ADR, KAST (·100), `rating` omräknad till
     HLTV-skala (−0,745 + 0,303 · bo3, konstanterna i en namngiven konstant med mätdatum), `openingDiff` =
     first_kills − first_death, `flashAssists = null`.
   - Säger Liquipedia att matchen är spelad men bo3.gg saknar den eller kontrollen fallerar och `startAt` är mer
     än 2 dygn sedan: skriv
     matchen och kartorna ur Liquipedia (resultat, rundor per sida, `statsSource = "liquipedia"`, ingen
     rundhistorik, inga spelarrader). Matchen blir avslutad och kart-/rundmarknader kan avgöras. Walkover → `cancelled`.
   - En karta som redan har statistik (`statsFetchedAt` satt) skrivs inte om, om inte `--force`. HLTV-skrivna kartor
     rörs alltså inte medan Windows-uppgiften fortfarande kör.
8. **Trupper.** Efter skrivningen får de fem som spelade lagets senaste karta `teamId` = laget. En spelare med
   `teamId` = laget som inte spelat för det på 30 dagar och inte var med senast kopplas loss.
9. **Historik vid behov.** Ett lag med kommande match mot ett bevakat lag och färre än 10 kartor de senaste
   6 månaderna läses in bakåt 3 månader ur bo3.gg (lagets avslutade matcher), högst 20 matcher per körning.
   Dessa paras inte mot Liquipedia (för många anrop); de får syntetiska id och samma interna kontroller.
10. **Facit.** `settleProjections` körs sist, som i `cs2:update`. Roller körs inte.
11. **Sammanfattning** (sista raden blir SyncLog-raden): `N matcher, M kartor (K ur Liquipedia utan spelare),
    S hoppade över (orsak: …)`. Exit 1 om bo3.gg eller Liquipedia inte gick att nå alls, eller om fler än hälften
    av kartorna föll på kontrollen.

### Transport mot bo3.gg

Node:s `fetch` spärras. Byggaren provar på en GitHub-runner, i den här ordningen: `curl` med webbläsar-UA som
underprocess (ingen Python behövs), annars Scrapling-workerns http-läge (`scrapers/worker.py`, bevisat i molnprovet).
Högst ett anrop per 0,5 s, ingen identitet i anropen. Svaren cachas inte mellan körningar.

### Vetot utan nya veton (`lib/cs2/veto.ts`, `lib/cs2/matchup.ts`)

`vetoProfile` får en vikt per rad. För lagens avslutade matcher (6 mån) som saknar `Cs2Veto`-rader läggs
pseudorader in: varje valt kartnummer (bo3: karta 1–2, bo5: 1–4) som pick med vikt 0,5 för båda lagen, och varje
ospelad karta i poolen som ban med vikt 0,5 för båda. Matcher med riktiga HLTV-veton använder dem som i dag.
Mätskriptet `vetotest.ts` görs om till ett test som håller log-lossen under "ingen historik".

### Databas (`prisma/cs2.prisma`)

- Ny tabell `Cs2ExternalId { source, kind, externalId, cs2Id }`, primärnyckel `(source, kind, externalId)`, index
  `(kind, cs2Id)`. `kind` = team | player | match | game.
- Ny kolumn `Cs2Map.statsSource String?` (`hltv` | `bo3` | `liquipedia`; null = gammal HLTV-rad).
- Ordning: `prisma migrate diff` granskas → `npm run db:push:cs2` → först därefter
  `npx prisma generate --schema prisma/cs2.prisma` (worktreen delar huvudmappens `node_modules`, och den lokala
  `cs2:update` får inte möta en kolumn som inte finns).
- `applyMatchPage` (HLTV) tar bort matchens kartor med syntetiskt id innan den skriver riktiga, så en manuell
  HLTV-körning inte dubblerar.

### Molnet

- `.github/workflows/moln-cs2.yml`: stegen blir `cs2:fixtures`, `cs2:results`, `cs2:lines`. `cs2:results` körs
  bara när `cs2-results` finns i repo-variabeln `MOLN_JOBB` (eller vid handkörning), så `cs2-lines` fortsätter som i
  dag tills Jonatan slår på resultaten. Samma `concurrency`-grupp, varannan timme.
- `/cs2`:s "Uppdaterad"-indikator läser `cs2:results` (lokal: eller moln:) i stället för `cs2:update`.
- `scripts/install-tasks.ps1` slutar registrera Cs2Update och CatchUp och avregistrerar dem vid ominstallation
  (samma mönster som PR #61). Påverkar inget förrän Jonatan kör `npm run install:tasks` från main.

### Prov och test

- Enhetstester (vitest) på riktiga, sparade svar: Liquipedias matchmall (bo1, bo3 med `finished=skip`, övertid,
  saknad `stats=`), bo3.gg-match/karta/spelare (även den dubblade och den förväxlade kartan), parning, kontrollerna,
  rundorsaker, rating-omräkningen, pseudovetot.
- Torrkörning i worktreen mot prod-databasen (`--dry-run`): skriver ut vad som skulle skrivas, ingenting sparas.
- `--compare`: för kartor som HLTV redan skrivit, jämför bo3.gg-siffrorna med HLTV:s och skriv ut överensstämmelsen
  (samma mått som tabellen ovan). Körs på senaste veckan före merge och under provperioden.
- Handkörning i GitHub Actions från grenen (`gh workflow run moln-cs2.yml --ref claude/cs2-moln-resultat`), som
  också avgör transporten.

### Övergång

1. Merge → Jonatan lägger till `cs2-results` i `MOLN_JOBB`. HLTV-uppgiften kör fortfarande; molnjobbet fyller bara
   kartor som HLTV inte hunnit, och `--compare` mäter överensstämmelsen på de andra.
2. Efter minst 3 dygn med `moln:cs2:results ok` och kills ≥ 95 % lika mot HLTV: fråga Jonatan, stäng sedan av
   BettingTracker-Cs2Update och -CatchUp (`Disable-ScheduledTask`). Cs2MajorEvening tar bort sig själv efter 13/12.
3. Minnesfilerna (`lokala-schemalagda-jobb`, `moln-jobb-github-actions`, `hltv-blocked`) uppdateras.

## Beslutat av Jonatan

- 2026-12-06: molnet helt, HLTV pensioneras ("Yes, cloud-only"), efter mätningen ovan.
- 2026-12-06: väg A, Liquipedia + bo3.gg, med uppdraget att söka bättre alternativ (gjort, se Inte nu).

## Mina beslut (kan rättas)

- Ingen betald källa nu; balldontlie-veto ($39,99/mån) är det enda betalda tillskottet värt att pröva senare.
- Syntetiska id = 1 000 000 000 + bo3.gg-id, och en kopplingstabell som dedupliceringsnyckel.
- bo3.gg:s rating omräknad till HLTV-skala i `rating`; CT/T per spelare lämnas tomt.
- Parning på kartföljd + resultat + datum, lagnamn bara som kontroll; orientering först via spelare.
- Ingen läsning av Liquipedias matchticker för resultat: databasens förfallna matcher (skapade av `cs2:fixtures`)
  plus bo3.gg:s dagslista räcker.
- Liquipedia-reserv: efter 2 dygn utan godkänd bo3.gg-karta skrivs matchen utan spelarrader.
- Historik vid behov: 3 månader, högst 20 matcher per körning, utan Liquipedia-parning.
- Trupp = de fem i lagets senaste karta.
- Pseudoveto med vikt 0,5 som mätt.
- `cs2:results` slås på separat med `cs2-results` i `MOLN_JOBB`.

## Kvar åt byggaren

- Exakt mappning av bo3.gg:s `end_reason` till `RoundEndReason` (läs typen i `lib/cs2/types.ts`).
- Hur bo3.gg:s lagmatcher listas för historik vid behov (filter på lag-id, en eller två anrop).
- Kontrollera att Kambi-linjernas spelarparning (`propsMatch`/`lineStore`) hittar spelare med syntetiskt id via
  `lineups`/`teamId`.
- De fyra matcherna som inte hittades på bo3.gg (fnatic–BRUTE, BRUTE–Betclic, MOUZ NXT–LFO 10, MEIA NOITE–BESTIA):
  se om kartföljdsparningen tar dem.
- Liquipedia-sidor med flera matchmallar per lag samma dag (Swiss): parningen sker på HLTV-id, inte lagnamn.

## Risker

- bo3.gg och Liquipedia är oofficiella/frivilliga källor; bo3.gg kan ändra API:t eller spärra. Jobbet ska då falla
  med notis, inte skriva halvt. Liquipedia-reserven håller matcherna avslutade under tiden.
- Kills −1 på ~3,5 % av spelare-kartorna ger lite brus i Facit för kills-linjer (bo3.gg räknar troligen inte kills
  efter egen död eller lagdödningar som HLTV).
- Vetohistoriken från HLTV klingar av (halveringstid 90 dagar); pseudovetot bär sedan kartvalet ensamt (~65 % av
  dagens värde per karta).
- Nya spelare och lag får syntetiska id; körs HLTV någon gång igen blir de dubbletter med HLTV-id. Accepterat.
