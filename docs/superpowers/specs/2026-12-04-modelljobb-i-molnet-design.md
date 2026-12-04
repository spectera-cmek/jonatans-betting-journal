# Modelljobben i molnet — design

Datum: 2026-12-04. Godkänd av Jonatan ("Ja, kör planen") efter genomgång av molnprov och alternativa källor.

## Varför

Jonatan vill att modelldatan (NBA, CS2, skott) hämtas löpande utan att hans dator är på. Sedan 2026-11-18 kör
Windows Schemaläggare alla jobb lokalt (`scripts/run-job.cmd` → `scripts/runJob.ts`). Datorn sover ibland,
uppgifter missas, och under PGL Major Singapore saknades dagens matcher kl 05 eftersom HLTV lade ut ronden
efter kvällsjobbet. Han har sagt nej till fler lokala körningar.

## Vad proven visade (2026-12-04)

GitHub Actions-runners (Azure-IP:er), se `moln-jobb-inventering-2026-12-04.md` i sessionsanteckningarna:

- Öppna från molnet: Kambi, ESPN (NBA och fotboll), Smarkets, OddsPapi, ntfy, Pinnacle guest-API (som
  spärrar Jonatans hem-IP — NbaLive har legat nere sedan 1/12), Liquipedia, bo3.gg, Valve VRS på GitHub.
- Spärrar molnet: Sofascore (0/32 anrop), HLTV:s kartstatistik (timeout på alla 8 IP:er; övriga HLTV-sidor
  släpper in ungefär hälften av IP:erna).
- ESPN fotboll = Sofascore: 44 matcher i skott-DB:n, skott lika 43/44, skott på mål 43/44, hörnor 42/44.
- Liquipedias matchmallar har HLTV:s match-id även för kommande matcher (`hltv=2400776` = CS2-DB:ns id).

## Mål

1. NBA:s fem jobb och CS2-linjerna körs i molnet på schema.
2. Skottmodellen läser från ESPN i stället för Sofascore och körs i molnet.
3. Kommande CS2-matcher skapas från Liquipedia i molnet, med HLTV:s match-id, så att Kambi-linjerna fångas
   även när HLTV-inläsningen inte hunnit (majorns morgonglapp).
4. Varje molnkörning lämnar en SyncLog-rad `moln:<npm-skript>` och skickar ntfy vid fel, som de lokala.
5. Sidornas "Uppdaterad"-indikator räknar både `lokal:` och `moln:`.

## Inte nu (icke-mål)

- HLTV-statistiken (kartor, spelare, veto, demos) stannar lokalt (`cs2:update`). Ett byte till bo3.gg är ett
  eget, senare steg.
- Ingen proxy, ingen extra dator, ingen Vercel-flytt av jobben.

## Får inte hända (anti-mål)

- NBA-databasens 5 GB-överföringskvot får inte sprängas igen: historikcachen måste följa med mellan körningar.
- Inga hemligheter eller modellutskrifter i de publika körloggarna (repot är publikt).
- De lokala Windows-uppgifterna rörs inte förrän molnversionen av samma jobb är bekräftat körd.
- Inget jobb öppnar fönster på Jonatans dator (gäller fortsatt de lokala).

## Vägar som vägdes

| Väg | För | Emot | Beslut |
|---|---|---|---|
| GitHub Actions på schema | samma skript oförändrade, 6 h per körning, actions/cache för NBA-historiken, gratis (publikt repo) | schemat kan släpa 5–20 min; loggar publika; hemligheter måste läggas i GitHub | **valt** |
| Vercel Schedules/cron | finns redan `/api/cron/<job>` | Hobby: 300 s tak (nba:update ~7 min), ingen disk för cachen, 15 min jitter, skripten måste skrivas om till routes | nej |
| Hemmadator/proxy för Sofascore/HLTV | allt som i dag | kostnad, underhåll, proxy kringgår spärrar | nej — ersatt av ESPN resp. HLTV kvar lokalt |

## Design

### Körare
- `scripts/runJob.ts` får `--origin moln` (standard `lokal`). Ursprunget styr SyncLog-kind (`moln:<skript>`),
  notisens titel och ntfy-spärren (en notis per jobb, ursprung och dygn).
- I GitHub skriver körarens logg till `.claude/logs/<område>.log` som i dag. Konsolen visar bara
  sammanfattningsraden; vid fel de sista 40 raderna. Inget laddas upp som artefakt.
- `/api/freshness` läser både `lokal:<jobb>` och `moln:<jobb>`.

### Workflows (`.github/workflows/moln-*.yml`)
- Gemensam setup (checkout, Node 22, `npm ci`), DB-URL:er och nycklar från repo-hemligheter.
- Varje jobb kan startas för hand (`workflow_dispatch`). Schemat gäller bara när jobbet är påslaget via
  repo-variabeln `MOLN_JOBB` (kommaseparerad lista, t.ex. `cs2-lines,nba-smarkets`), så att jobben kan slås
  på ett i taget samtidigt som motsvarande Windows-uppgift stängs av.
- `concurrency` per jobb (ingen dubbelkörning). nba-update, -closing, -lineups och -smarkets delar grupp så
  att de inte skriver samtidigt; nba-live har en egen (den går i 6 h).
- Tider i UTC (vintertid = svensk tid − 1 h), på udda minuter för att undvika GitHubs köer vid hel timme.

| Workflow | npm-skript | Schema (svensk vintertid) |
|---|---|---|
| moln-cs2 | `cs2:fixtures` (Liquipedia) + `cs2:lines` | varannan timme dygnet runt (ersätter Cs2Lines, Cs2MajorMorning) |
| moln-nba-update | `nba:update` | 13:07 |
| moln-nba-closing | `nba:closing` | 23:37 |
| moln-nba-lineups | `nba:lineups` | var 30:e min 00:07–04:07 |
| moln-nba-smarkets | `nba:smarkets` | varje timme 12:05–03:05 |
| moln-nba-live | `nba:live-watch --until 18/0/6` | tre pass: 12–18, 18–00, 00–06 |
| moln-shots | `shots:ingest:espn --confirm` | 09:07 |

NBA-historiken (`.cache/nba/history.json`, ~28 MB) återställs med `actions/cache/restore` (nyckelprefix
`nba-history-`) och sparas med unik nyckel efter varje körning, även misslyckade.

### CS2: kommande matcher från Liquipedia (`cs2:fixtures`)
- En `action=parse` av `Liquipedia:Matches` (högst 1 per 30 s enligt Liquipedias villkor) → matchkort med
  tid, lag, BoN och turneringslänk. Behåll kort inom 48 h där ett lag är bevakat (`Cs2Team.tracked`).
- Turneringssidornas wikitext (`action=query&prop=revisions`, flera titlar per anrop, ≥ 2 s mellan anrop) →
  `{{Match}}`-block med `hltv=`, datum + tidszon, motståndarmallar.
- Lagmallar → namn via `Template:TeamTemplate/<kod>` (batchat), namn → `Cs2Team` med befintlig namnmatchning.
- Skapar bara matcher som saknas (`id` = HLTV:s match-id, `status: scheduled`, format ur kartplatserna). Rör
  aldrig en match som HLTV-inläsningen redan skrivit; HLTV-jobbet fyller resten senare.
- Generisk User-Agent utan personuppgifter, gzip.

### Skott: ESPN (`shots:ingest:espn`)
- Ligor: `eng.1`, `esp.1`, `swe.1`, `uefa.europa` ↔ `premier-league`, `laliga`, `allsvenskan`, `europa-league`.
- Per körning: ESPN:s scoreboard för de senaste 3 och kommande 10 dagarna; summary för spelade matcher
  som saknar statistik.
- Lagkoppling ESPN → befintliga `ss_t_<id>` byggs automatiskt ur historiken (samma avsparkstid ± 2 h och
  identiska skott/hörnor), sparas i en ny tabell i skott-DB:n, och nya lag utan motsvarighet får `espn_t_<id>`.
- En ESPN-match som redan finns som `ss_`-rad (samma lag, avspark ± 36 h) uppdateras; annars skapas
  `espn_<eventId>`. Ingen dubbelräkning per liga.
- Fyller skott, skott på mål, hörnor, possession (`homeXg/awayXg` lämnas tomma). `statsFetchedAt` som i dag.

## Beslutat av Jonatan
- Vägen: NBA + CS2-linjer till GitHub Actions, skott till ESPN, kommande CS2-matcher från Liquipedia, HLTV
  kvar lokalt tills vidare.

## Mina beslut (kan rättas)
- GitHub Actions framför Vercel (se tabellen).
- Tysta loggar i stället för privat repo (privat ger 2 000 min/mån, NBA-jobben behöver mer).
- `MOLN_JOBB`-variabeln för att slå på jobb ett i taget.
- CS2-linjerna varannan timme dygnet runt i stället för tillfälliga majoruppgifter.
- Generisk User-Agent mot Liquipedia (ingen kontaktuppgift utan Jonatans ok).

## Kvar åt byggaren
- Exakt HTML-tolkning av Liquipedia:Matches och tidszonsförkortningar.
- ESPN:s datumintervall och sidindelning per liga.
- Jonatan lägger in repo-hemligheterna själv (`gh secret set -f .env`).

## Risker
- GitHubs schema kan släpa eller hoppa över körningar vid hög last; scheman i publika repon stängs av efter
  60 dagar utan aktivitet i repot (GitHub mejlar först).
- Pinnacle, Kambi, ESPN, bo3.gg är odokumenterade API:er som kan ändras.
- NbaLive i tre 6-timmarspass på gratisminuter är en gråzon i GitHubs villkor.
- Sommartid flyttar alla tider en timme senare i svensk tid tills schemat justeras.
