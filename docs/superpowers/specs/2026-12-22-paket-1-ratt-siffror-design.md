# Paket 1: rätt siffror och skyddad data

Godkänt av Jonatan 2026-12-22 ("Ja, kör paket 1"). Mål: inga spel rättas tyst fel,
samma mått ger samma siffra på alla sidor, och spelen går att få tillbaka.

**Kräver Jonatans ja var för sig:** push/merge, schemaändring i produktion, varje
ändring av sparade spel eller matcher, var backupen ska lagras.

## Inte med
Ny design, nya sidor, spelarprops i kön, rättning ben för ben, Next-uppgradering.

## Vägval
- **Osäker rättning blir manuell.** Alternativet, att gissa bättre, ger färre
  klick men tysta fel. Fel P/L är värre än ett klick.
- **Gamla fel rättas inte automatiskt.** Ett skript listar misstänkta spel; Jonatan
  godkänner listan.
- **Backup som fristående skript** som inte bryr sig om var filen hamnar. Repot är
  publikt, så lagringsplatsen är ett eget beslut.

## Delar och filägare

### A. Rättning
`lib/grading.ts`, `lib/scores.ts`, `lib/sync.ts`, `lib/gradingQueue.ts`,
`components/GradingQueue.tsx`, `app/api/sync/route.ts`,
`scripts/auditSettlements.ts` (ny) och deras tester.
1. Kvartslinjer (±0,25/0,75) delas i två halvor: win, half_win, half_loss, loss, push.
2. `inferSelection`: över/under/ö/u/over/under/o/u, decimalkomma, och
   "Lag -0,5" / "Lag +1.5". Ovisst ger tomt svar.
3. Matchval: matchen vars start ligger närmast `eventAt`. Saknar `eventAt`
   klockslag och flera matcher passar: null (manuell), aldrig en gissning.
4. Bara Matchvinnare, Totalt (mål/poäng) och Handikapp på matchnivå får rättas på
   slutresultatet. Hörnor, kort, skott och lagtotaler blir manuella.
5. Orättbara och framtida spel filtreras bort före `take`, så kön inte fastnar.
   Synkens svar visar bara den inloggades spel.
6. Spel utan ligakoppling visas som manuella med Granska-knapp.
7. `scripts/auditSettlements.ts`: läser bara, listar rättade spel som 1, 3 och 4 kan
   ha träffat, med nuvarande och förväntat utfall.

### B. Formulär, boost och fiktiva spel
`components/AddBetModal.tsx`, `lib/betInput.ts`, `lib/betslipExtract.ts`,
`lib/types.ts`, `app/api/bets/route.ts`, `app/api/bets/[id]/route.ts`,
`app/api/bets/export/route.ts`, `app/(app)/bets/page.tsx` och deras tester.
1. Ingen förvald sida. Kan utfallet inte tolkas sparas spelet som manuellt, inte som hemmaseger.
2. Kryssruta "Oddsboost", ifylld från kvittot när det framgår.
3. Fiktiva spel (`FABRICATED_TAG`) räknas inte i listans API; sidorna visar samma summa.
4. Datum i svensk tid; avsparkens klockslag behålls när datumet inte ändras.
5. Ändrad matchtext uppdaterar hemma- och bortalag.
6. Kvittokön: "Hoppa över" och "Avbryt kön" är egna knappar, inget försvinner tyst.

### C. Skydd av data och konto
`lib/bet365.ts`, `app/api/import/bet365/route.ts`, `components/ImportPanel.tsx`,
`scripts/importBet365.ts`, `scripts/exportData.ts`, `scripts/importData.ts`,
`scripts/backup*.ts` och `lib/backup.ts` (nya), `prisma/seed.ts`,
`prisma/schema.prisma`, `app/api/login`, `app/api/register`, `app/login/page.tsx`,
`lib/rateLimit.ts` (ny), `package.json`, `.github/workflows/moln-jobb.yml`.
1. "Full återställning" bort ur app och API. I skriptet: vägra vid 0 tolkade spel.
2. Backup: alla fem tabeller, krypterad (AES-256-GCM), kontrollerad efter skrivning.
   Återläsning till en angiven databas, aldrig till produktion utan `--confirm`.
3. Spärr mot lösenordsgissning, per konto och IP. Saknas tabellen släpps inloggningen igenom.
4. `next dev` bara på 127.0.0.1. Seed kräver `SEED_PASSWORD` och `--confirm`.
5. `?next=` får bara peka inom appen. Molnjobbens nycklar finns inte under `npm ci`.

### D. CS2 och NBA-larm (huvudagenten)
1. Akademi- och damlag är aldrig samma lag som A-laget. Redan sparade fel-id
   ignoreras vid inläsning.
2. "Fel lag" på alla kartor fylls aldrig ut från Liquipedia.
3. Körningen blir röd när minst tre matcher väntat över ett dygn, inte av en enda.
4. NBA-larm: ett eget fönster per bolag.

## Klart när
Alla tester är gröna, varje punkt ovan har ett test som föll före ändringen, och en
fristående granskning är gjord.
