# Paket 3, del 1: byggplan för Dagsläget

**Spec:** `docs/superpowers/specs/2026-12-22-paket-3-dagslaget-design.md`, del 1.
**Genomförs** i samma session, uppgift för uppgift, med en fristående granskning på slutet.
**Ramar:** bara Oddstavlans CSS-variabler, svensk tid, inga databasändringar, ingen
förklarande text i vyn, ingen `npm run build/generate` i worktreen.

## Granska särskilt
1. Klockan passerar 06:00 med sidan öppen: vyn byter dag och hämtar om.
2. En match som startade 05:30 försvinner inte kl. 06:10 innan den kan rättas.
3. Två olika kombispel med samma rubrik slås inte ihop till en rad.
4. Ett spel rättat före avspark (cashout) hamnar bland klara, inte bland kommande.
5. Sommartidsnätterna flyttar inte 06-gränsen.
Alla fem har test i uppgift 1, utom omhämtningen i 1 som kontrolleras i webbläsaren.

## Uppgift 1: reglerna
`lib/today.ts` (ny), `lib/time.ts` (+`lacksClockTime`, `clockTime`, `swedishHour`),
`lib/scores.ts` (importerar `lacksClockTime`), `tests/today.test.ts` (ny).
- `bettingDay(bet): string`, `bettingDayOf(now): string`
- `buildDay(bets: DayBet[], now: number): DayView`
- `groupByMatch(bets): DayBet[][]`
- `selectDayBets(rows, now)`, `lastBettingDay(rows, now)`: serverns urval

## Uppgift 2: datan
`app/api/metrics/route.ts` och `lib/useData.ts`: `dayBets` och `lastDay` ersätter `openBets`.

## Uppgift 3: vyn
`components/today/DayPanel.tsx`, `components/today/DayRows.tsx`,
`app/styles/pages/today.css`, `app/(app)/page.tsx`. Ersätter `OpenBetsPanel` och
"Senaste bets". Perioden flyttar till rubriken ovanför nyckeltalen.

## Uppgift 4: kontroll
Mobil 375 × 812 och dator, tom dag, lång dag, rättning av testspel, alla tester, `tsc`, granskning.
