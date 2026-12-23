# 📱 Lägg appen i molnet (så du kan använda den på telefonen)

Den här guiden tar dig från "appen kör bara på datorn" till "öppna den var som helst på
telefonen, även när datorn är av". Allt nedan görs **en gång**.

Du behöver: ett **GitHub**-konto (repot finns redan där), ett **Vercel**-konto (gratis),
och ca 15 minuter.

---

## 1. Skapa molndatabasen (Neon Postgres via Vercel)

1. Gå till [vercel.com](https://vercel.com) → logga in med GitHub.
2. **Add New… → Project** → importera repot `jonatans-betting-journal`.
   - Klicka **inte** Deploy än — gör steg 2 och 3 först (annars failar första bygget pga
     saknad databas). Om du redan klickat Deploy och det failade: gör klart stegen och
     tryck **Redeploy**.
3. I projektet: **Storage → Create Database → Postgres (Neon)** → välj region nära dig
   (t.ex. Frankfurt) → **Create**. Vercel kopplar in databasens connection-strings
   automatiskt som env-variabler (`DATABASE_URL`, `POSTGRES_*` m.fl.).

## 2. Sätt app-hemligheterna (env-variabler)

I Vercel: **Settings → Environment Variables**. Lägg till (Environment: *Production* +
*Preview* + *Development*):

| Namn | Värde |
|------|-------|
| `AUTH_SECRET` | En lång slumpsträng (se kommando nedan) — signerar sessionscookies |
| `INVITE_CODE` | Koden som krävs för att skapa konto — dela bara med folk du vill ha in |
| `DIRECT_URL` | Samma som `DATABASE_URL` men **utan** `-pooler` i hostnamnet *(se nedan)* |
| `ANTHROPIC_API_KEY` | (valfritt) driver **Från kvitto** — läser spelkvitto-skärmdumpar och förifyller bet-formuläret |

Generera `AUTH_SECRET` lokalt:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**Om `DIRECT_URL`:** Neon ger två strängar. Den med `-pooler` i hosten = `DATABASE_URL`
(redan satt). Ta samma sträng, ta bort `-pooler` ur hostnamnet, och spara som `DIRECT_URL`.
(Behövs av `prisma db push`. Om du bara har en sträng funkar det oftast att sätta
`DIRECT_URL` = `DATABASE_URL`.)

## 3. Skapa tabellerna + flytta in din historik

Det här körs **från datorn** (en gång), mot molndatabasen:

1. Hämta connection-strings: i Vercel **Storage → din databas → .env.local / Connect**,
   kopiera `DATABASE_URL` (och `DIRECT_URL`).
2. I projektmappen, skapa filen **`.env`** med:
   ```
   DATABASE_URL="...pooler-strängen..."
   DIRECT_URL="...direkt-strängen..."
   ```
3. Kör:
   ```bash
   npm install
   npm run db:push     # skapar tabellerna i molnet
   ```
   Har du redan historik i en backup: läs in den enligt [Backup och återställning](#backup-och-återställning).

## 4. Deploya

Tryck **Deploy** (eller **Redeploy**) i Vercel. När det är klart får du en URL, t.ex.
`https://jonatans-betting-journal.vercel.app`.

## 5. På telefonen

1. Öppna URL:en i webbläsaren.
2. Logga in med ditt användarnamn + lösenord (eller skapa konto med inbjudningskoden).
3. **Lägg till på hemskärmen:**
   - iPhone (Safari): Dela-knappen → *Lägg till på hemskärmen*.
   - Android (Chrome): meny (⋮) → *Lägg till på startskärmen / Installera appen*.

Nu startar den som en egen app-ikon, i helskärm.

### Logga bets från spelkvitton på telefonen

Med `ANTHROPIC_API_KEY` satt (steg 2) finns knappen **Från kvitto** på Bets-sidan: välj
skärmdumpen på spelkvittot, så läser Claude av bookmaker, match, spel, odds, insats och
avspark och förifyller formuläret — du kontrollerar och sparar. Flera bets i samma bild
köas en och en. Kunde varumärket inte läsas lämnas bookmakern **tom och markerad** i
stället för att gissa, eftersom fel bookmaker ger fel stängningsodds vid CLV-hämtning.

Utan nyckeln svarar knappen att tolkningstjänsten inte är konfigurerad; manuell loggning
påverkas inte.

---

## Löpande: importera nya bet365-kontoutdrag

PDF-importen läser en fil från datorns disk och fungerar därför **från datorn**, men nu mot
molndatabasen (eftersom `.env` pekar dit):

```bash
# lägg kontoutdraget som statement.pdf i projektmappen, sedan:
npm run import:bet365 -- --confirm --user <ditt-användarnamn>
```

Ändringarna syns direkt på telefonen efter en omladdning.

Knappen i appen lägger bara till och rättar. Att radera allt och läsa om från PDF:en går
bara från terminalen (`--confirm --wipe`), vägrar om PDF:en ger 0 spel och görs i en
transaktion. Ta en backup först.

## Backup och återställning

`npm run backup` sparar användare, inställningar, spel, rättningshistorik och synkloggar i
**en krypterad fil** (AES-256-GCM). Filen läses tillbaka och kontrolleras (antal per tabell
och kontrollsumma) direkt efter skrivning. Ger databasen 0 spel, eller klart färre än förra
filen i mappen, blir det fel och ingen ny fil. Efter en avsiktlig rensning:
`npm run backup -- --allow-fewer`.

### Variabler (i `.env.local` på datorn, inte i `.env` och inte i Vercel)

| Namn | Värde |
|------|-------|
| `BACKUP_KEY` | 32 slumpade byte som hex eller base64. **Spara en kopia i lösenordshanteraren**: utan nyckeln går ingen backup att öppna. |
| `BACKUP_DIR` | (valfritt) målmapp. Förval `.claude/backups/journal/` (ignoreras av git). `--out <mapp>` går före. |

Generera nyckeln på samma sätt som `AUTH_SECRET` ovan. Lägg den i `.env.local`, eftersom
`gh secret set -f .env` annars skickar den till GitHub tillsammans med resten.

```bash
npm run backup                      # skriv och kontrollera
npm run backup -- --prune           # gallra: behåll 30 dagliga + 12 månatliga
npm run backup:verify               # kontrollera nyaste filen (rör ingen databas)
npm run backup:verify -- --file <sökväg>
```

Gallringen tar bara bort filer som heter `betting-backup-ÅÅÅÅMMDDTTTMMSSZ.btbk`.

### Återställning

Målet anges som **namnet på en env-variabel**, aldrig som sträng på kommandoraden. Målets
tabeller ska finnas och vara tomma. Allt läses in i en transaktion. Utan `--confirm` skrivs
ingenting.

```powershell
$env:RESTORE_URL = "<anslutningssträng till en tom databas>"
if (-not $env:RESTORE_URL) { throw "RESTORE_URL saknas" }   # annars träffar db push .env
# skapa tabellerna i målet, och ta sedan bort de tillfälliga variablerna igen
$env:DATABASE_URL = $env:RESTORE_URL; $env:DIRECT_URL = $env:RESTORE_URL
npx prisma db push --skip-generate
Remove-Item Env:DATABASE_URL, Env:DIRECT_URL

npm run backup:restore -- --target-env RESTORE_URL             # torrkörning
npm run backup:restore -- --target-env RESTORE_URL --confirm   # läs in
```

Pekar målet på samma databas som `DATABASE_URL` vägrar skriptet utan `--confirm`.
Öva återställningen en gång mot en tom Neon-gren eller en lokal Postgres.

### Var ska filerna ligga?

Inget schemaläggs automatiskt, det är ett eget beslut. Repot är publikt, så filerna ska
aldrig in i git och inte heller bli artefakter i GitHub Actions.

- **Bara på datorn** (förvalet): enklast, men försvinner med disken.
- **Synkad mapp** (OneDrive, Google Drive): `BACKUP_DIR` dit. Ger kopia utanför datorn
  utan mer arbete, och filen är redan krypterad. Nyckeln får inte ligga i samma mapp.
- **Extern disk:** `--out E:\backuper` för hand då och då. Inget moln, men glöms lätt.
- **Objektlagring** (t.ex. privat bucket): går att köra utan datorn, men kräver ett nytt
  konto, en uppladdning som inte finns än och nycklar att sköta.

Daglig körning: `npm run install:tasks` i huvudmappen lägger in `BettingTracker-Backup`
(12:00, `backup:daily`) med logg i `.claude/logs/backup.log` och ntfy-notis vid fel.

## Spärren mot lösenordsgissning

10 misslyckade försök per konto och IP, 30 per IP (inbjudningskoden: 10 per IP) på 15
minuter ger `429` med `Retry-After`. Den behöver tabellen `LoginAttempt`. Utan den fungerar
inloggningen som förut, men ingenting spärras och serverloggen visar `[rate-limit]`.

Kontrollera vad som skulle ändras **innan** du pushar schemat mot produktion. Det enda
väntade är `CREATE TABLE "LoginAttempt"` och dess två index:

```bash
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script
npm run db:push
```

## Kassaboken (/kassa)

Saldon, insättningar och uttag per spelbolag ligger i tabellen `CashEntry`. Utan den visar
sidan "Kassaboken är inte påslagen än"; resten av appen påverkas inte. Den krypterade
backupen läser tabellen, så skapa den **innan** koden når mappen där backupen körs. Äldre
backupfiler, från före tabellen, går fortfarande att kontrollera och läsa tillbaka.

Samma ordning som ovan: `prisma migrate diff` ska bara visa `CREATE TABLE "CashEntry"`, ett
index och en främmande nyckel mot `User`. Kör sedan `npx prisma db push --skip-generate`.

## Valfritt: CS2-modulen (/cs2)

CS2-sidorna läser från en egen databas. Utan den visar `/cs2` bara hur den ställs in.
Resten av appen påverkas inte.

1. I Vercel: skapa en ny Neon-databas med **Custom Prefix `CS2`**. Det ger
   `CS2_DATABASE_URL` och `CS2_DATABASE_URL_UNPOOLED`. Vill du använda samma databas
   som appen går det också, men lägg då till `&schema=cs2` sist i båda strängarna och
   sätt dem för hand. Utan eget schema raderar nästa steg appens tabeller.
2. Lägg samma två rader i `.env` / `.env.local` på datorn och kör en gång:
   ```bash
   npm run db:push:cs2
   ```
3. Datan hämtas **från datorn**. HLTV skrapas med Playwright och demos tolkas lokalt:
   ```bash
   npm run cs2:capture                     # kontrollera parsrarna först
   npm run cs2:ingest -- --confirm         # topp 50, senaste 6 månaderna
   npm run cs2:demos -- --confirm --upcoming --max-gb 20
   ```
   Schemalägg `npm run cs2:update` en gång per dygn i Schemaläggaren i Windows.
   Peka åtgärden på `npm.cmd`, med argumenten `run cs2:update` och projektmappen som
   "Starta i".
4. Skärmdumpsimporten av props använder samma `ANTHROPIC_API_KEY` som bet-importen.

---

## Felsökning

- **Första bygget failar med databas-/Prisma-fel:** env-variablerna saknades vid bygget.
  Lägg in dem (steg 1–2) och tryck **Redeploy**.
- **"Inloggning är inte konfigurerad":** `AUTH_SECRET` saknas i Vercel.
- **"Registrering är inte konfigurerad":** `INVITE_CODE` saknas i Vercel.
- **Utloggad hela tiden:** `AUTH_SECRET` skiljer sig mellan Production och Preview — sätt
  samma värde i alla miljöer.
- **Glömt lösenord:** det finns ingen självbetjäning — ägaren får sätta ett nytt hash direkt
  i databasen (eller skapa ett nytt konto och importera om).
