# Odds och facit: fotboll, NBA och CS2

Jonatan valde upplägget 2026-12-24 ("Alla tre sporter"). Mål: se vad varje marknad
kostar hos varje bolag, och om de egna spelen låg över eller under ett rättvist pris.
Datasetet byggs lokalt och är gratis.

**Kräver Jonatans ja var för sig:** push och merge, första skrivningen av rättvisa
priser på sparade spel, installation av det dagliga jobbet på datorn.

## Ord
- **Stängning:** sista priset som låg ute när matchen började.
- **Kostnad:** det man i snitt förlorar på 100 kr om man spelar blint. För marknader med
  odds på alla utfall är den 1 − 1/S, där S är summan av 1/odds.
- **Rättvist pris:** stängningen med bolagets marginal borttagen.
- **Uppmätt:** marknaden har odds på alla utfall, så marginalen går att räkna ut exakt.
- **Uppskattat:** marknaden har bara en sida (fotbollens spelarlinjer), så marginalen
  är räknad mot facit i många matcher.

## Varför
- Stängningsodds saknas på alla spel i november och december. Jobbet försvann med
  The Odds API.
- Dagens CLV-snitt räknas mot stängningar där marginalen är kvar. Det säger inte om
  spelen var bra: spelarlinjer som slog Svenska Spels stängning med över 5 %
  förlorade ändå 29 % (2 296 linjer).
- Kostnaden skiljer enormt mellan marknader, och det syns inte i appen i dag.

## Vad som är mätt
| | Underlag | Kostnad |
|---|---|---|
| Fotboll, lag | Svenska Spel, 160 PL-matcher | 1X2 2 %, mål, handikapp och BTTS 6 %, hörnor och lagkort 8 % |
| Fotboll, spelare | samma | skott på mål 32 %, skott 29 %, fouls 40 %, kort 36 %, målskytt 31 %, assist 44 % |
| NBA, spelare | Unibet, 701 matcher | **över 10 %, under 3 %** (±1,5), två sidor på nästan alla linjer |
| NBA, spelare | sex bolag, 10 matcher | Svenska Spel, Coolbet, Expekt och Pinnacle 6,5–7 %, NordicBet 8 %, Mr Green 9 %, snitt av båda sidor |
| CS2, lag | fem bolag, 12 matcher | 5–8 %, lägst hos Coolbet och Pinnacle |
| CS2, kills | hämtade matcher | **bara Svenska Spel, och bara från slutet av november** (rättat 2026-12-25, över och under på kills och headshots per karta) |

- **Uppskattningen håller på nya matcher.** Räknad på matcher före 1 november och prövad
  på 72 matcher efter: skott på mål 499 inne mot väntade 476, skott 1 401 mot 1 437,
  fouls 1 304 mot 1 309, mål 113 mot 115, assist 69 mot 75. Kort missade: 234 mot 270.
- **Egna spel i höst:** 69 % av PL-singlarna gick att para med en linje hos bara Svenska
  Spel. Resten är sammansatta spel, lagskott, offside och långtidsspel.
- **Egna spel i våras:** 5 av 41 PL-singlar i 21 provmatcher. Hälften var Bet365:s "spelare
  eller ersättare" och en femtedel lagskott. Ingen av dem finns hos andra bolag i källan.
- **Egna NBA-props:** 175 av 349 hade samma linje öppen vid start hos Pinnacle eller Unibet.
- **Väntat totalt:** 700–900 av cirka 2 070 singlar utan stängning sedan 8 januari, drygt en
  tredjedel. Det är en uppskattning: VM är inte provat, och CS2 är osäkrast. Flest får pris i
  NBA och i höstens fotboll, få i vårens fotboll.
- **Bet builders står som singlar:** 13 % av alla singlar har flera ben i `legs`. Nästan
  alla kommer från Bet365-importen (`lib/bet365.ts`), som sätter `single` på dem.
  Därför betyder **singel** här alltid `betType: "single"` och högst ett ben.
- **Matcher:** 160 av 160 PL-matcher gick att para med ESPN.
- **Namn:** alla spelar-id i NBA-provet och 476 av 478 i PL får namn med ett anrop.
- **CS2 före augusti:** bara Pinnacle, och bara några få linjer.
- **NBA finns redan till stor del.** `.claude/oddspapi-history/` i huvudmappen har 18 GB
  från `scripts/nba/lagScan.ts`: 862 matcher 10 januari–3 november, Pinnacle i 745 och
  Unibet i 701. Unibet och Svenska Spel hade samma sista pris på 558 av 580 linjer.
- **NordicBet och Betsson före juli är trasiga i NBA:** samma pris på alla spelare i 153 av
  225 marknader. I höst 1 av 71.
- **Matchtiden är fel på de flesta Bet365-spel:** `eventAt` är samma som `placedAt`.

## Inte med
- Ingen modell som pekar ut spel. Ett första försök gav −7 % (±14).
- Ingen jämförelse av dagens odds, inga prislarm, inga automatiska spel.
- Kombispel, bet builders, boostade spel, spel lagda efter matchstart och långtidsspel får
  inget pris.
- Att rätta speltypen på gamla bet builders. Det är en egen uppgift.
- LoL, Valorant och övriga sporter.
- Bolag som inte finns i källan: Spelklubben, Smarkets, SpeedyBet, HappyCasino.
  Bet365:s historik är opålitlig och hämtas inte. Spel hos de här bolagen kan ändå få
  ett rättvist pris, eftersom det tas från ett annat bolags samma linje.
- Ingen databasmigrering.

## Får inte hända
- En gissning ser ut som ett uppmätt pris.
- Något skrivs över: ett spel som redan har stängningsodds lämnas orört.
- OddsPapis data eller Jonatans spel hamnar i repot, som är publikt.
- NBA-jobben får slut på anrop i OddsPapis kvot (250 per månad).

## Vägval
| Väg | Fördel | Nackdel |
|---|---|---|
| **A. Arkiv i filer på datorn, sammanställning till appen (vald)** | Gratis, inga tak, allt går att räkna om | Datorn måste vara på; appen ser bara sammanställningen |
| B. Allt i en ny Neon-databas | Appen kan visa enskilda linjer | Taket på 5 GB överföring har redan släckt NBA en gång; kräver migrering |
| C. Bara priser på egna spel | Klart snabbast | Visar inte vad marknaderna kostar, och ensidiga linjer går inte att uppskatta |

Jonatan valde omfattningen, alla tre sporterna. Väg A är mitt val. Ingen SQLite: CI kör
Node 20, som saknar den, och månadsfiler räcker.

## Vad Jonatan ser

**Bets, kolumnen CLV.** Procenten räknas mot rättvist pris. Uppskattade får ett "≈".

    1,95   +3,1 %      uppmätt
    2,40   ≈ −18 %     uppskattat
    1,80   +5,4 %      äldre värde, marginalen kvar (grå)

Vid peka eller tryck: priset, bolaget det kommer från och vilken sort det är.

**Översikt och Analys.** Snitt-CLV räknar bara uppmätta priser. På Analys står de tre
sorterna på var sin rad med antal, snitt och andel över noll. De blandas aldrig.

**Insikter, nytt avsnitt "Vad marknaden kostar"** efter "Bra eller tur". Flikar för
Fotboll, NBA och CS2. Sorterat efter antal egna spel i vald period.

    Marknad                  Sv.Spel  Coolbet  Expekt  Mr Green  NordicBet | Du
    Matchvinnare                2 %      …        …       …         …      | antal  ROI
    Skott på mål, spelare      32 %      …        …       …         …      | antal  ROI
    Poäng, över (NBA)            …       …        …       …         …      | antal  ROI
    Poäng, under (NBA)           …       …        …       …         …      | antal  ROI
    Skott, lag                  –        –        –       –         –      | antal  ROI

- Spelarlinjer med två sidor får en rad för över och en för under.
- "–" betyder att bolaget saknar marknaden eller att underlaget är för litet.
- Pinnacle visas som sista kolumn, i grått, som måttstock. Unibet har ingen kolumn: det
  används för pris på egna spel och för att kontrollera räkningen.
- "Du" är egna singlar i perioden, alla bolag, utan bet builders. ROI visas från 20 spel.
- På mobil: marknad, billigaste bolag, Svenska Spel och "Du".
- Rubriken visar när tabellen räknades. Inga förklarande stycken.

## Del 1: hämta och spara
Filer: `lib/dataset/{config,archive,fetch}.ts`, `scripts/dataset/fetch.ts`.

- **Plats:** `.cache/odds/` i huvudmappen (redan ignorerad av git), går att flytta med
  `ODDS_ARKIV`. Under: `matcher/`, `spelare/`, `ra/<sport>/`, `facit/`, `csv/`.
- **Tävlingar:** PL, La Liga, Serie A, Bundesliga, Champions League och VM 2026 från 8
  januari. NBA från 20 oktober. CS2 från 1 augusti, bara matcher i CS2-databasen.
- **Allsvenskan, Europa League och Nations League:** bara matcher med egna spel. De får
  pris men räknas inte i kostnadstabellen.
- **NBA före 20 oktober** läses in från `.claude/oddspapi-history/` till samma format. Filerna
  har bara match-id och priser, så lag och starttid tas med två `/fixtures`-anrop för
  turnering 132. Matcher med egna spel där Unibet saknas hämtas. Originalen rörs inte.
- **Bolag, två anrop per match:** `svenskaspel,coolbet,pinnacle` och
  `expekt.se,mrgreen,nordicbet`. CS2 bara den första gruppen: Expekt hade samma pris
  som Svenska Spel på 242 av 242 utfall.
- **Sparas:** hela prisserien före start, komprimerad, en fil per match och grupp.
  Livepriser kastas. Start är `trueStartTime`, annars `startTime`, och det noteras vilken.
- **Ordning:** matcher med egna spel först, sedan nyast först.
- **Avbrott:** en match som finns på disk hämtas aldrig igen. Körningen kan stoppas och
  startas om när som helst.
- **Fel:** 429 väntar och försöker igen med `oddspapiRetry`. 404 noteras och prövas en
  gång till efter sju dagar. Fem andra fel i rad stoppar körningen med tydligt besked.
- **Takt:** ett anrop i taget, med klientens paus på 5 s.
- **Namn:** `/players?sportId=10` och `11`, ett anrop var, hämtas om en gång i månaden.
  Nya namn läggs till, gamla tas aldrig bort.

Första hämtningen: cirka 1 650 fotbollsmatcher (5 h), 460 NBA (1,5 h) och 1 200 CS2
(2 h), plus en knapp timme för egna spel i övriga ligor. Totalt runt 9 h i bakgrunden,
4–5 GB över nätet och 1–2 GB på disk. Cirka 35 av månadens anrop. Historiken är gratis.

## Del 2: facit
Filer: `lib/dataset/facit.ts`, `scripts/dataset/facit.ts`.

| Sport | Källa | Ger |
|---|---|---|
| Fotboll | ESPN:s matchsida (`lib/statSources/espn.ts`) | mål, hörnor, kort, skott, start eller bänk, spelarnas skott, skott på mål, fouls, kort, mål, assist |
| NBA | `.cache/nba/history.json`; det som saknas (9–27 november och december) via `lib/nba/espn.ts` | resultat och spelarnas poäng, returer, assist, treor och summor av dem |
| CS2 | CS2-databasen, en läsning per körning av bara nya matcher | kartor, rundor, kills per karta |

- Matcher paras på lag och starttid: fotboll ±3 h, CS2 ±12 h, NBA ±36 h. Går det inte att
  avgöra lämnas matchen utan facit och räknas upp i loggen.
- NBA-filen har id men inga namn. Spelar- och lagnamn läses en gång ur NBA-databasen och
  sparas i arkivet. Poäng = 2 · fgm2 + 3 · fgm3 + ftm, returer = oreb + dreb.
- Fotboll med förlängning får inget facit: `espn.ts` vet inte resultatet efter 90 minuter.
- Fotbollsspelare som inte startade och NBA-spelare som inte spelade får inget facit.
- `result`-marknader i NBA räknar förlängning. `fulltime` i fotboll gör det inte.

## Del 3: rader, kostnad och rättvist pris
Filer: `lib/dataset/{rows,price}.ts`, `lib/marketKey.ts`, `scripts/dataset/build.ts`.

- **Stängning:** sista priset före start, om linjen låg ute då eller drogs in tidigast
  10 minuter före. Annars finns ingen stängning.
- **Starttid:** OddsPapis start är ibland för sen i CS2. Där gäller den tidigaste av
  OddsPapis och CS2-databasens tid, så att livepriser aldrig räknas som stängning.
- **Trasiga priser:** har minst 70 % av spelarna på en linje samma pris (minst tre
  spelare) kastas bolagets spelarlinjer i den matchen.
- **En rad per linje och bolag** i `csv/<sport>-<år-månad>.csv`: match, marknad, spelare
  eller lag, linje, öppning, 24 h, 6 h, 2 h och stängning för varje sida, kostnad,
  rättvist pris, sort och facit. Semikolon, decimalkomma, UTF-8 med BOM, så att Excel
  öppnar den rätt. Räkningen läser samma filer.
- **Marknader**, hela matchen om inget annat står. Allt annat ligger kvar i råfilerna.
  - Fotboll: matchvinnare, insats tillbaka, asiatiskt handikapp, mål, lagmål, BTTS, hörnor
    (match och lag), kort (match och lag). Spelare: skott på mål, skott, fouls, kort,
    målskytt, assist.
  - NBA: matchvinnare, handikapp, total. Spelare: poäng, returer, assist, trepoängare och
    summorna P+R+A, P+R, P+A, R+A.
  - CS2: matchvinnare, karthandikapp, antal kartor, kartvinnare, rundor och rundhandikapp
    per karta. Spelare: kills och headshots per karta, från Svenska Spel och appens egna
    Unibet-linjer.
- **Expekts spelarskott** ligger under andra marknadstyper (`players-shotsongoal` och
  `players-shots`) med utfallen 1+, 2+ och så vidare. 1+ är samma sak som över 0,5.
- **Uppmätt:** potensmetoden, hitta k så att summan av (1/odds)^k blir 1. Den finns för två
  utfall som `devigPower` i `lib/nba/stale.ts`; en version för valfritt antal läggs i
  `lib/fairOdds.ts`. Proportionell metod används bara om den ger lägre logloss på
  arkivets 1X2.
- **Känd skevhet:** över på NBA-spelare gick in 1,7 procentenheter mer sällan än det
  rättvisa priset säger. Priset justeras inte. Skevheten syns i kostnadstabellen.
- **Uppskattat:** logit(p) = a + b · logit(1/odds), en anpassning per bolag och marknad,
  på startande spelare och odds upp till 15. Kräver 1 000 linjer med facit. Finns inte
  det används alla bolags linjer på marknaden tillsammans.
- **Spärr för uppskattat:** räkna fram på de äldsta två tredjedelarna av matcherna och
  pröva på resten. Marknaden används bara om antalet inne ligger inom 10 % från väntat och
  felmarginalen (95 %, per match) är högst 10 %. På dagens 160 matcher klarar skott, skott
  på mål och fouls det. Kort faller. Mål och assist behöver fler matcher.
- **Kostnad i tabellen:** median vid stängning för tvåsidiga marknader, minst 30 linjer.
  För ensidiga: förlusten vid blint spel på odds upp till 6, minst 300 linjer. För
  spelarlinjer med två sidor: förlusten per sida på den jämnaste linjen per spelare,
  minst 1 000 linjer, annars medianen på båda raderna.
- **Val av bolag för rättvist pris:** Pinnacle, Svenska Spel, Unibet, Coolbet, Expekt,
  NordicBet, Mr Green. Första bolag som har exakt samma linje vid start. Uppmätt går före
  uppskattat.
- **CS2-kills:** appens egna Unibet-linjer (`Cs2Line`) sedan oktober läses in som ett
  bolag. Sista priset ligger i median runt 5 h före start. Regeln om stängning gäller
  därför inte, utan priset ska vara taget efter att spelet lades och högst 12 h före
  start. Båda sidor finns, så marginalen räknas exakt och spärren behövs inte, men priset
  märks uppskattat eftersom det inte är en stängning. Raden är inte med i tabellen.

## Del 4: priser på egna spel
Filer: `lib/dataset/link.ts`, `scripts/dataset/price-bets.ts`.

- **Vilka:** singlar med högst ett ben, utan boost och utan stängningsodds, i en match i
  arkivet.
- **Match:** samma lag och start närmast `eventAt`. Är `eventAt` samma som `placedAt`, eller
  saknas, tas lagens första match som startar efter speltiden, inom sju dagar. Möts
  lagen två gånger inom den tiden blir det inget pris.
- **Före start:** avgörs mot arkivets start, inte spelets `eventAt`. Lagt efter start ger
  inget pris.
- **Tolkning:** en egen tolk i `link.ts`. Marknad, sida, linje och spelare läses ur fälten
  och i andra hand ur texten. `findPlayer` i `lib/propsGrading.ts` återanvänds, men inte
  `classifyPropBet`, som säger nej till kort, fouls, matchvinnare och handikapp. Fouls och
  kort delar kategori och skiljs åt i texten. Är något tvetydigt blir det inget pris, med
  skälet i loggen. NBA-kombinationer (poäng + returer och liknande) läses ur texten:
  `marketCategory` är fel på dem.
- **"Spelare eller ersättare"** (Bet365, `/Ersättare` i texten) är en annan marknad än bara
  spelaren och får inget pris.
- **Rimlighet:** skiljer spelets odds och bolagets stängning mer än en faktor 1,7 sparas
  inget, och spelet listas för hand.
- **Skrivs:** `closingOdds` = rättvist pris, `closingCapturedAt` = prisets tid,
  `closingSource` = `fair:<bolag>` eller `est:<bolag>`. Inga andra fält rörs. Villkoret
  `closingOdds: null` står i själva uppdateringen.
- **Torrkörning är standard.** `--confirm` skriver. Varje skrivning sparar id och värden i
  `.cache/odds/skrivet/`, och `--undo <fil>` tar bort just dem.
- **Fil:** `csv/mina-spel.csv` med alla egna spel, pris, sort och skäl när pris saknas.

## Del 5: appen
Filer: `lib/closingKind.ts`, `lib/betting.ts`, `lib/types.ts`, `app/api/metrics/route.ts`,
`components/ClvCell.tsx`, `lib/{betInput,clvScrape,clvOddsPortalBatch}.ts`,
`app/(app)/{page,bets/page,analytics/page,insights/page}.tsx`,
`app/api/market-cost/route.ts`, `components/MarketCostCard.tsx`, `lib/marketCost.ts`,
`app/styles/pages/insights.css`.

- `closingKind(source)`: `fair:*` och `bethero_fair` är uppmätta, `est:*` uppskattade,
  allt annat inklusive tomt är äldre.
- **Källan får aldrig bli fel.** Alla som skriver `closingOdds` skriver också källan: manuell
  ändring `manual`, OddsPortal `oddsportal` (`lib/clvScrape.ts`, `lib/clvOddsPortalBatch.ts`).
  Hämtknappen i `ClvCell` visas inte på spel med rättvist pris, och hämtningen vägrar
  skriva över ett sådant.
- `closingSource` läggs till i DTO:n. Den korta listan (`BetListDTO`) får antal ben, räknat på
  servern, eftersom `legs` inte skickas med där.
- `computeMetrics` räknar snittet på uppmätta och ger antal, snitt och andel över noll per
  sort.
- Boostade spel hålls utanför även i `toKeyed` och `monthlyAll`, som i dag släpper
  igenom dem.
- Kostnadstabellen lagras som en rad i `SyncLog` med `kind` `dataset:kostnad` och JSON i
  `summary`. Raden ersätts vid varje körning, så det finns alltid högst en.
  `scripts/agent/cronStatus.ts` hoppar över den.
- `/api/market-cost` kräver inloggning och svarar tomt om raden saknas. Då visas inte
  avsnittet.
- Bara Oddstavlans CSS-variabler. Tabellen byggs med `ap-table`-klasserna, som "Per
  bookmaker" i `components/stats.tsx`. På mobil läggs raden om som i "Bra eller tur".

## Del 6: dagligt jobb
Filer: `scripts/dataset/daily.ts`, `scripts/install-tasks.ps1`, `package.json`.

- `dataset:daily` kl. 11:00 på datorn, tas igen när den slås på. `ExecutionHours` är 3.
  En vanlig dag tar det 5–15 minuter.
- Ett anrop till `/fixtures` med ett fönster på högst 47 h ger alla sporters matcher.
  Har datorn varit av tas ett fönster i taget, högst fem per körning.
- Sedan i ordning: råpriser, facit, rader, priser på egna spel. På måndagar även
  kostnadstabell och uppskattning.
- Även matcher i andra fotbollsligor hämtas när det finns ett eget spel på dem. De får
  pris men räknas inte i kostnadstabellen.
- **Kvot:** cirka 32 anrop i månaden. Finns färre än 60 kvar hoppar jobbet över med
  koden 75 (`SKIPPED_EXIT`), så att NBA-jobben alltid går före.
- Fel ger notis som övriga jobb via `run-job.cmd`.
- Jobbet skriver pris på egna spel först när Jonatan har godkänt den första skrivningen.

## Ändrat under bygget
Det här gäller före texten ovan. Skälen är uppmätta på arkivet.

- **Marginalen** räknas bort med potensmetoden. Proportionell används bara när den är säkert
  bättre på 1X2 (1,96 medelfel, parat per match).
- **Uppmätt pris** används bara när den rättvisa sannolikheten är 0,10–0,90.
- **Uppskattat pris** bara till och med odds 5,0 (inte 15), inte över sannolikheten 0,80 och
  aldrig lägre än bolagets eget odds. Vid odds 4–5 är det 5–7 % för generöst.
- **Fel i källan** kastas: linjer där minst 70 % av spelarna har samma pris (bolagets alla
  spelarlinjer först när fem spelare eller två linjer är drabbade), CS2-handikapp med omvänt
  tecken och linjer som strider mot minst två andra bolag. Expekt, Svenska Spel och Unibet
  delar källa och räknas som en röst.
- **Starttid:** fotboll och CS2 använder den tidigaste kända tiden. NBA använder faktiskt
  avkast. En match utan facit ger inget pris.
- **CS2-kills:** Svenska Spel har kills och headshots per karta sedan slutet av november, med
  båda sidor. De är uppmätta. Unibets linjer ur appen är uppskattade som tidigare.
- **Kostnad för spelarlinjer:** en metod per kolumn. NBA och CS2: blint per sida på den
  jämnaste linjen, minst 1 000 linjer, annars ingen siffra. Fotboll: blint på över till
  odds 6. Är felmarginalen större än kostnaden visas siffran dämpad med ≈.
- **Kontrollista:** är spelets odds mer än 10 % högre än bästa priset när det lades får det inget
  pris utan hamnar på listan. Då är det oftast en boost som inte är markerad, eller fel linje.
- **Tömt pris:** tar Jonatan bort ett stängningspris för hand fylls det inte i igen.
- **"Du" i kostnadstabellen** räknas på servern med samma läsning av spelen som prissättningen.
- **Dagsjobbet:** `matcher/senast.json` flyttas när matchlistan är sparad. Övriga delar går ur
  listorna på disk och tar igen sig nästa dag. Noll matcher i ett fönster är ett fel. Matcher i
  andra fotbollsligor sparas i 14 dagar och prövas mot egna spel varje dag.
- **Ångra betyder stopp:** jobbet skriver priser bara när Jonatan har skrivit för hand efter den
  senaste ångringen. Kostnadstabellen räknas vid veckans första körning, namn och marknader
  vid månadens första.

## Byggaren väljer
Interna typer, filnamn på råfiler, hur tolkningen av speltext delas upp, exakt
kolumnordning i CSV och hur flikarna ritas.

## Klart när
- Alla matcher i tävlingarna är hämtade eller uppräknade med skäl.
- Minst 95 % av fotbolls- och NBA-matcherna har facit.
- Arkivets kostnader i PL stämmer med tabellen ovan inom en procentenhet för lag och
  inom felmarginalen för spelare.
- Uppskattningen klarar spärren för skott på mål, skott och fouls.
- Räkningen ger 10 % på över och 3 % på under för Unibets NBA-linjer före 4 november, inom
  felmarginalen.
- 50 slumpade egna spel med pris är kontrollerade för hand mot match, marknad, linje och
  sida, utan fel.
- Torrkörningen visar hur många spel som får pris per sport, och Jonatan har sett den.
- En andra körning ändrar ingenting.
- Alla tester och `tsc` går igenom, och vyerna är kontrollerade på 375 × 812 och dator.
