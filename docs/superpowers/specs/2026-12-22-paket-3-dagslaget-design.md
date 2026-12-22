# Paket 3: Dagsläget, tätare lista, flera kvitton, kortare meny

Status: godkänd av Jonatan 2026-12-22 ("Ja, bygg del 1").
Riktning vald 2026-12-22: tidslinjen A3 "Dagsläget".

Mål: startsidan svarar på "hur går det i dag och vad står på spel", och de tre
vanligaste sysslorna (logga, hitta, rätta) tar färre tryck.

## Underlag (mätt i produktion 2026-12-22, bara läst)

| | okt | nov | dec (t.o.m. 22) |
|---|---|---|---|
| Spel per speldag, median | 20 | 12 | 7 |
| Högsta tiondelen, från | 34 | 29 | 17 |
| Som mest | 61 | 49 | 34 |
| Med klockslag | 95 % | 93 % | 90 % |

274 av spelen startade 00–06. Av 36 öppna är 19 långtidsspel, 5 har redan
spelats och inget startar inom ett dygn. Vyn måste alltså klara både långa och
tomma dagar.

## Inte med
Nya varningar om hur Jonatan spelar, CLV på boostade spel, förklarande text i
resultatytor, ändringar i databasen, ny färg eller typografi. Oddstavlan gäller.

## Vägval
- **A1 Nästa upp:** svagt när många spel startar samtidigt. Bort.
- **A2 Dygnsbandet:** oläsligt över cirka tio spel, och mediandagen är 7–20. Bort.
- **A3 Dagsläget:** vald. Långa dagar löses med hopfällning, se del 1.
- **Data:** dagens spel läggs i `/api/metrics`, som redan har alla spel i minnet.
  Ett eget anrop skulle ge en extra databasfråga och två siffror som kan skilja sig.

## Del 1: Dagsläget (`/`)

Uppifrån och ner:
1. **Dagens resultat** stort i enheter, kronor under. Mätaren visar lägsta och
   högsta möjliga slut på dagen: resultatet hittills minus alla öppna insatser,
   respektive plus alla öppna vinster.
2. **Att rätta**, gul rad med antal. Leder till `/rattning`. Visas bara när det finns något.
3. **Tidslinjen:** klara spel med resultat, "nu"-linjen, kommande spel med vad
   vart och ett kan ge och kosta. Tryck på en rad öppnar rättningsrutan.
4. **Senare** (öppna spel efter i dag) och **Långtidsspel**, hopfällda med antal och insats.
5. Tilt-vakten, när den har något att säga, och sedan dagens innehåll på startsidan i oförändrat skick: period, sex nyckeltal,
   kurvan, månader, sport och mål.

"Öppna spel" och "Senaste bets" ersätts av 2–4. Closing-odds för öppna spel
fylls i från spellistan. På bred skärm ligger 4 till höger om tidslinjen,
och där syns de fem närmaste matcherna under "Senare" utan att fälla ut.

Regler:
- Dagen går **06:00 till 06:00** svensk tid, så att nattens matcher hör till kvällen före.
  Därför kan siffran skilja sig från kalendern, som bryter vid midnatt.
- Spel utan klockslag ligger först under "Utan tid" på sitt datum. Midnatt
  (UTC eller svensk) är tvetydigt: basket och hockey tolkas som en riktig start,
  om spelet inte lades mer än fyra timmar efteråt. Allt annat är utan tid.
- En kombi som märkts som långtidsspel räknas som ett vanligt spel om den
  avgörs inom en vecka. Kvittoimporten märker annars "Trippel: A / B / C" fel.
- "Att rätta" = öppet, inte långtidsspel, och start för mer än tre timmar sedan.
  Utan klockslag: när datumet har passerat. Sådana spel från i dag räknas
  fortfarande i mätaren, äldre gör det inte.
- Fler än fem klara spel fälls ihop till en rad: "14 klara · +3,4u".
- Två eller fler spel på samma match blir en rad med antal och summa, som går att fälla ut.
- Mätaren summerar varje spel för sig. Spel som utesluter varandra räknas inte bort.
- Tom dag: "Inga spel i dag", nästa spel med datum och senaste speldagens resultat.

Kod: ren logik i `lib/today.ts` (tar emot spel och `now`), vyn i
`components/today/`, stil i egen CSS-fil. `lacksClockTime` flyttar till `lib/time.ts`.

## Del 2: Tätare spellista (`/bets`, mobil)
- Två textrader per spel: spel, sedan tid och match. Odds, insats och resultat till höger.
- Rubrik per dag med antal och resultat. Summan gäller hela dagen i det valda
  filtret, även när listan bara visar en del av den.
- Tryck fäller ut CLV, bolag, taggar och samma knappar som i dag.
- Öppna spel behåller vinst- och förlustknapp utan utfällning.
- Bred skärm behåller tabellen och får samma dagsrubriker.

## Del 3: Flera kvitton på en gång
I dag går kön ett spel i taget genom formuläret. I stället visas alla i en lista:
- **Klar:** förvald. **Behöver svar:** saknat bolag, odds eller insats, eller osäker
  tolkning; sparas inte förrän det är ifyllt. **Finns redan:** avbockad, går att välja ändå.
- "Spara N klara" sparar de valda. Det som inte sparas ligger kvar i listan med orsak.
- Tryck på en rad öppnar dagens formulär. Ett ensamt kvitto går direkt dit, som nu.
- Bolag gissas aldrig när kvittot är tvetydigt.

## Del 4: Menyn, 13 till 9
Idag, Bets, Rättning, Analys, Skottmodell, CS2, NBA, Verktyg, Inställningar.
- Kalender blir en vy i Bets, Insikter och VM 2026 flikar i Analys, Fair odds en
  flik i Verktyg.
- Gamla adresser fungerar fortfarande. Inget innehåll tas bort.
- Mobilens flikar: Idag, Bets, Rättning, Analys, Mer.

## Ordning och leverans
En PR per del, i ordningen ovan. Varje push och merge kräver Jonatans ja.

## Klart när
- Reglerna i del 1 har tester: 06-gränsen, sommartid, utan tid, natt-NBA, mätaren,
  tom dag, 61 spel.
- Del 2: minst åtta spel syns på en mobilskärm (375 × 812), mot tre i dag.
- Del 3: test för klar, behöver svar, dubblett och en sparning som misslyckas.
- Del 4: alla 13 gamla adresser leder rätt.
- Varje del är kontrollerad i webbläsaren i mobil- och datorbredd, och alla tester är gröna.
