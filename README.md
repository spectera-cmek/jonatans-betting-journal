# 🎯 Betting Översikt

> A personal sports betting journal. Log bets in **units**, track **ROI** and
> **bankroll** over time, and **auto-settle** results from a bet365 account statement
> or free score feeds (ESPN, NHL). Runs locally, or deployed to Vercel + Postgres as an installable
> PWA with per-account login.

<p align="left">
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-14-black?logo=next.js&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white">
  <img alt="Prisma" src="https://img.shields.io/badge/Prisma-Postgres-2D3748?logo=prisma&logoColor=white">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind-3-38BDF8?logo=tailwindcss&logoColor=white">
  <img alt="Tests: Vitest" src="https://img.shields.io/badge/tests-Vitest-6E9F18?logo=vitest&logoColor=white">
  <img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-green.svg">
</p>

<p align="center">
  <img src=".github/assets/dashboard.png" alt="Dashboard — bankroll curve, ROI, win rate and monthly P/L" width="100%">
</p>

---

## ✨ Features

- **Unit-based staking** with decimal (European) odds — `1U`, `1.25U`, `2.6U` …
  Unit value in your currency is configurable in Settings.
- **Dashboard** with bankroll-over-time curve, total P/L, ROI, win rate, sport
  distribution, monthly P/L bars and form/streak records.
- **Bet log** — add, edit, delete and quick-settle bets (Win / Loss / Push / Void),
  with CSV export.
- **Analytics** — profit & loss broken down by market, league, sport and odds band.
- **Insights & calendar** — streaks, best/worst days, average stake, and a calendar
  heatmap of results.
- **Quick search** — `Ctrl`/`⌘` + `K` (or `/`) jumps to any page or runs an action
  (log a bet, sync, switch between dark and light).
- **Auto-settling, two ways:**
  - Import a **bet365 account-statement PDF** — parses every slip and settles from the
    *actual payout* (after tax), never recomputed.
  - Free, keyless **ESPN** scores grade finished singles; `props:grade` settles props
    and stat totals from ESPN and the NHL API. Closing odds for CLV come from a local
    OddsPortal scrape.
- **Your own instance** — one Postgres database you control (Neon via Vercel, or any
  Postgres locally). Registration is gated behind an invite code and every query is
  scoped to the signed-in account, so accounts never see each other's bets.
- **No paid data APIs** — grading uses ESPN and the NHL API (open, no key); only the
  betslip screenshot import uses a key (Anthropic API), and it is opt-in: leave it unset
  and the app falls back to manual entry.

## 🖼️ Screenshots

| Bet log | Analytics |
|---------|-----------|
| ![Bet log](.github/assets/bets.png) | ![Analytics](.github/assets/analytics.png) |

## 🛠️ Tech stack

**Next.js 14** (App Router) · **TypeScript** · **Prisma + Postgres** (Neon) ·
**Tailwind CSS** · hand-rolled **SVG charts** · **Vitest** · **pdfjs-dist** (statement
parsing) · **Scrapling** (local OddsPortal, HLTV and Sofascore fetching) · **patchright** (HLTV demos).

## 🚀 Quick start

> Requires **Node.js 18.18+** and a **Postgres** database. A free
> [Neon](https://neon.tech/) project is the quickest way to get one.

```bash
cp .env.example .env   # then fill in DATABASE_URL, DIRECT_URL and AUTH_SECRET
npm install            # install dependencies (once)
npm run db:push        # create the tables
npm run db:seed -- --confirm   # needs SEED_PASSWORD (optional) load demo bets so the dashboard isn't empty
npm run dev            # start the dev server
```

Open **http://localhost:3000**.

`db:seed` inserts a handful of **fictional demo bets** so you can explore the app
immediately — replace them with your own from the **Logga bet** button.

> 📱 **On your phone.** Deploy to Vercel + Neon Postgres and the app installs as a PWA,
> with per-account login (username + password, invite-code registration) so several
> people can each track their own bets. See **[DEPLOY.md](DEPLOY.md)**.

## 📜 Scripts

| Command | What it does |
|---------|--------------|
| `npm run dev` | Start the development server |
| `npm run build` / `npm start` | Production build / run it |
| `npm test` | Run the unit tests (Vitest) |
| `npm run db:push` | Create / sync the Postgres schema |
| `npm run db:seed -- --confirm` | Insert demo bets (needs `SEED_PASSWORD`) |
| `npm run db:studio` | Browse the database in Prisma Studio |
| `npm run sync` | Auto-settle finished singles from ESPN scores |
| `npm run scrape:clv` | Batch OddsPortal CLV for featured markets (local) |
| `npm run backfill:clv-scrape` | 90d OddsPortal CLV backfill (`--confirm`) |
| `npm run import:bet365` | Import / sync bets from a bet365 statement PDF |
| `npm run import:unibet` | Import bets from a Unibet transaction-history CSV |
| `npm run db:push:cs2` | Create / sync the CS2 schema (`CS2_DATABASE_URL`) |
| `npm run cs2:capture` | Check the HLTV parsers against live pages (local) |
| `npm run cs2:ingest` | HLTV → teams, rosters, matches, vetoes, map stats (local, `--confirm`) |
| `npm run cs2:demos` | Download + parse HLTV demos → demo facts (local, `--confirm`) |
| `npm run cs2:update` | Daily run: ingest + demos for upcoming matches + settle lines |
| `npm run cs2:backtest` | Walk-forward backtest of the CS2 model (`--save` → Facit tab) |
| `npm run backfill:bookmakers` | Fold bookmaker spelling variants onto one name (`--confirm`) |
| `npm run scrapling:setup` | Install the Scrapling fetcher into `.venv` (Python 3.10+) |
| `npm run scrapling:check` | Check the Scrapling chain against a harmless page |
| `npm run purge:thestatsapi` | Clear leftover TheStatsAPI links on bets (`--confirm`) |
| `npm run props:grade` | Grade props/stat totals from Sofascore (`--confirm` settles) |
| `npm run sofascore:capture` | Check the Sofascore parsers against live data (local) |

## 🗂️ Pages

| Page | What |
|------|------|
| **Idag** (Today) | The day so far and its open bets, ROI, total P/L, win rate, bankroll curve, breakdowns |
| **Bets** | Full bet log — quick-settle, edit, delete, CSV export |
| **Bets → Kalender** (Calendar) | Calendar heatmap of daily results |
| **Rättning** (Settling) | The queue of played bets waiting for a result |
| **Analys** (Analytics) | P/L by market, league, sport and odds band |
| **Analys → Insikter** (Insights) | Streaks, best/worst days, averages |
| **Analys → VM 2026** | Tournament hub for bets tagged with the World Cup league |
| **CS2** | Teams, players, per-map gameplan (T/CT), match pricing and props angles, own database |
| **NBA** | Player-based Monte Carlo simulation blended with the market (moneyline, spread, total), own database |
| **Verktyg → Fair odds** | De-vig, combo, correlation and Poisson calculators |
| **Verktyg** (Tools) | Cashout, hedge, Asian-handicap matrix, bonus value, Kelly |
| **Inställningar** (Settings) | Unit value, currency, starting bankroll, sync |

> The UI is in **Swedish** 🇸🇪 — it's a personal journal — but the codebase and docs
> are in English.

## 🔄 Auto-settling

### From a bet365 statement (no API needed)

Export your **account statement** as PDF, drop it in the project root as `statement.pdf`
(or point `BET365_PDF` at it), then:

```bash
npm run import:bet365                                  # dry-run: parse + print stats, DB untouched
npm run import:bet365 -- --confirm --user <username>   # incremental import into that account
```

It matches on each slip's reference, so it never wipes manually-added bets and is safe
to re-run. Profit comes from the **actual payout column**, after tax. Statement files
are git-ignored — they never leave your machine.

### From final scores (ESPN, no key)

**Synka** (or `npm run sync`, and the nightly `/api/cron/grade`) settles finished
single H2H / totals / spreads bets from ESPN's free scoreboard. Props and stat markets
are settled with `npm run props:grade` (ESPN + the NHL API, see below).

### Automatic CLV via OddsPortal (local scrape batch)

Primary free CLV path for featured markets after kickoff. The pages are fetched by
[Scrapling](#️-scrapling-fetcher-local), so run `npm run scrapling:setup` once first:

```bash
npm run scrape:clv -- --list                         # candidates only
npm run scrape:clv -- --confirm --limit 30            # post-kickoff batch
npm run scrape:clv -- --confirm --since 2026-01-01 --limit 2000   # a whole year; saved bet by bet, rerun resumes
npm run clv:coverage                                  # where closing odds are missing, and why
npm run backfill:clv-scrape -- --limit 50             # 90d backfill (writes DB)
```

Schedule `npm run scrape:clv -- --confirm` hourly via Task Scheduler. Per-bet refresh
in the UI still works. Prefers the bet’s bookmaker, then Pinnacle → bet365.

Requires local Node and Python — not suited for serverless. The Scrapling worker and its
browser live outside the project, so they are never part of a serverless bundle: on a
Vercel deployment the per-bet CLV button is hidden and the endpoint answers `501
scrape_unavailable` rather than failing a browser launch. Manual closing odds and
`npm run scrape:clv` on your own machine both work as before. Props/niche markets may
need manual closing odds.

| Market | Auto-settled? |
|--------|---------------|
| H2H / Moneyline (incl. draw) | ✅ |
| Totals (Over/Under) | ✅ (exact line = push) |
| Spread / Handicap | ✅ (whole lines can push) |
| Other (BTTS, props, …) | ✍️ Settle manually |

## 🎮 CS2 module (`/cs2`)

A separate CS2 database (teams, players, matches, vetoes, per-map scoreboards and
facts parsed from demos), a per-map **GAMEPLAN** view per team and side, and a model
that prices map/match winner, handicaps, total rounds, total maps, pistol, first kill,
player kills/headshots and per-map kill duels (player vs player, tie = void) against
the lines you enter (by hand, from a screenshot, or fetched from Unibet/Kambi).

**Data flow**

```
HLTV (patchright or Scrapling, your PC) → HTML cache (.cache/cs2/html) → parsers → CS2 DB
HLTV demos (.rar/.zip)     → demoparser2 → facts (.cache/cs2/demos/norm) → CS2 DB
CS2 DB → profiles · gameplan · ratings/veto/map/kill models → /api/cs2 → /cs2
```

**Setup (once)**

1. Set `CS2_DATABASE_URL` / `CS2_DATABASE_URL_UNPOOLED` in `.env.local` (see
   `.env.local.example`). Recommended: a separate Neon database (Custom Prefix
   `CS2` in Vercel). The same endpoint with `&schema=cs2` also works. **Never** point
   it at the bet log's schema: `db push` drops tables that are not in
   `prisma/cs2.prisma`.
2. `npm run db:push:cs2`
3. `npm i` installs patchright, which uses your Chrome or Edge.
   `npm i @laihoe/demoparser2` for demos (an optional native module).
4. `npm run cs2:capture`: checks every parser against live HLTV pages and prints a
   report. Any missing field means a selector needs fixing before you ingest.

**Running it**

```bash
npm run cs2:ingest                                 # dry-run: page budget only
npm run cs2:ingest -- --confirm                    # top 50 (VRS), last 6 months
npm run cs2:demos -- --confirm --upcoming --max-gb 20
npm run cs2:update                                 # daily: all of the above + settle lines
npm run cs2:backtest -- --save                     # model track record → Facit tab
```

Schedule `npm run cs2:update` once a day in Windows Task Scheduler. Every HLTV page is
cached on disk, so an interrupted run resumes where it stopped. A parser fix is applied
with `npm run cs2:ingest -- --confirm --reparse`, which needs no network. Demo archives
are deleted after parsing. The compressed facts stay in `.cache/cs2/demos/norm`, so new
metrics can be computed with `cs2:demos -- --confirm --reanalyze`.

**Caveats**

- Scraping and demo download run **locally only**. HLTV is behind Cloudflare and its
  terms do not allow scraping. Keep the default throttle (4–8 s per page) and page budget.
- The scripts use `patchright` (Playwright without the automation traces Cloudflare
  looks for) and your installed Chrome or Edge when available.
- The scripts open a visible browser window by default, because Cloudflare rarely lets a
  hidden one through. Click the check when it appears; `--headless` hides the window.
- **No clicking:** add `--scrapling` (or set `CS2_FETCHER=scrapling`) and the pages are
  fetched through [Scrapling](#️-scrapling-fetcher-local), which solves the Cloudflare
  check by itself in a hidden window (`--headed` shows it). Same cache, pace and page
  budget. Demo downloads still use patchright.
- If the Cloudflare check keeps coming back after a click, start your own Chrome or Edge
  with `--remote-debugging-port=9222` and set `CS2_CDP_URL=http://localhost:9222`
  (see `.env.local.example`).
- A series is ~0.3–1 GB of demos, so cap each run with `--max-gb`.
- The model needs real history before its prices mean anything. Run `cs2:backtest`
  and check the Facit tab. Until the map-winner log-loss beats 0.693 (coin flip) on a
  few hundred maps, treat the edges as hints, not bets.
- Books differ on overtime and on maps 1–2 rules. Set "inkl. OT" per line.

## 🏀 NBA module (`/nba`)

A player-based simulation of every NBA game. It produces our own prices for moneyline,
spread and total, blends them with the market and shows the edge against any price
(Pinnacle via OddsPapi, DraftKings via ESPN, or your own book's odds entered by hand).

**How the model works (`lib/nba/`, version nba-v4)**

0. **Team ratings** (`teamRatings.ts`). Offensive and defensive efficiency (points per
   100 possessions) and pace for every team, solved against the opponents each team has
   actually faced. Recent games weigh most (40-day half-life). They set 60 % of the
   scoring level and the pace; the player model below sets the other 40 %. Playoff games
   get lower pace and efficiency and 1.5 points per 100 of extra home court, and a team
   on a back-to-back loses 3 points per 100. Both estimates are shrunk, so the blend
   understates the gap between teams: the difference is stretched by 6 % (25 % more in
   the playoffs, where rotations shorten). Home court and back-to-backs are not stretched.
   Finally the level is pulled 40 % toward the **market's own rating** (`marketRatings.ts`):
   team strengths solved from earlier games' closing spreads (Pinnacle, else DraftKings —
   never tonight's line). The box-score level differed from the closing line by ~3 points
   without saying anything about the result; tonight's lineup terms below go on top.
0. **Player impact (RAPM)** (`stints.ts`, `rapm.ts`). Lineups are rebuilt from ESPN's
   play-by-play, substitution by substitution, into stints (the same ten players on
   court). Each stint is checked against the box score's minutes before it is saved. A
   ridge regression over two seasons of stints gives every player's effect on offense
   and defense. Tonight's lineup minus the lineup the ratings were built on adjusts the
   scoring level (30 % of it), so a missing defender counts too. Two lineup terms come on
   top: minutes going to players with little NBA data count as replacement level, not
   league average (16 points per 100 for a lineup of only unknowns — tanking teams'
   G-League call-ups), and each share of the normal rotation that sits out costs 8 points
   per 100, since RAPM shrinks every player toward average.
1. **Player rates** (`ratings.ts`). Each player gets per-minute rates (2PA, 3PA, FTA,
   turnovers, offensive rebounds) and shooting percentages from his recent games.
   Recent games weigh more, and each rate is shrunk toward his position's average.
2. **Minutes** (`minutes.ts`). Each player's recent average, adjusted by ESPN's injury
   list (Out = 0, Questionable = half) and then by your overrides on the match page.
   Starters play less when the spread is large (blowout risk). Once ESPN publishes the
   starting five (~30 min before tip), each player's average in tonight's role is used.
   The rest of the roster is rescaled so the team plays 240 minutes: surplus minutes come
   mostly off the bench (weight m·(48−m)²), and when players are out the bench takes most
   of the freed minutes (weight (48−m)²) instead of stars going to the 42-minute cap.
3. **Team in this game** (`project.ts`). The players' rates, weighted by minutes, give
   the team's offence. It is adjusted for the opponent's defence, home court, back-to-backs
   and the usage/efficiency trade-off: a team missing its creators gets a penalty.
4. **Simulation** (`sim.ts`). 20 000 games, possession by possession, with overtime. A
   "rubber band" keeps the spread of the margin at NBA levels without moving the
   favourite's expected margin, and pulls harder the larger the expected margin (lopsided
   games have less spread: rested starters, garbage time). The overall scoring level is
   calibrated to the league's actual points per possession.
5. **Picks in points** (`picks.ts`). The model's spread and total are compared with the
   market line, e.g. "model −7.2 vs market −6.5 → pick −6.5 (0.7)". The first line the
   model sees is locked (`NbaPick`) and never re-priced. Results and CLV are graded
   against that line and shown per edge bucket (all, 3+, 6+) in the Facit tab.
6. **Player props** (`props.ts`, `propsPipeline.ts`). Points, rebounds, assists, threes
   and PRA. Each player is simulated 5 000 times: minutes (±18 %), a nightly usage and
   shooting form, Poisson attempts and binomial makes, scaled by the game's pace and the
   opponent's defence. The match page shows the distribution over simulated nights
   against the line, every book's price and a field for your own book's line. The
   probability is blended 15 % with the de-vigged line, since no historical prop lines
   exist to backtest against. Props come from OddsPapi in the same request as the game
   odds, when your plan includes them.
7. **Pricing** (`pricing.ts`). The simulated probability is blended with the de-vigged
   market price (`priceTwoWay`, shared with CS2). Edge is EV per unit staked. Prices with
   edge ≥ 5 % at odds ≤ 4.0 are flagged.

**Data flow**

```
ESPN (free): scoreboard, box scores, injuries, DraftKings lines → NBA DB
OddsPapi: 1 request/day = every NBA game's prices (Pinnacle)     → NBA DB
NBA DB → ratings · minutes · simulation · blend → NbaProjection → /api/nba → /nba
```

**Setup (once)**

1. Set `NBA_DATABASE_URL` / `NBA_DATABASE_URL_UNPOOLED` in `.env.local` (own Neon
   database, or the CS2 endpoint with `&schema=nba`), plus `ODDSPAPI_KEY`.
2. `npm run db:push:nba`
3. `npm run oddspapi:discover`. It costs about 3 requests and writes
   `lib/oddspapi/ids.json`: the NBA tournament id, the basketball market ids and the
   football league ids for the next model. Check the output (especially that every market
   type was found and which books your plan includes), then commit the file.
4. `npm run nba:ingest`. It backfills from 2025-10-21 and takes about 15 minutes; it can
   be resumed.

**Running it**

```bash
npm run nba:update                    # daily: results, injuries, odds, projections, settle
npm run nba:closing                   # ~1 h before tip-off: injuries + closing odds
npm run nba:lineups                   # free (ESPN only): starting fives, re-price near tip
npm run nba:backtest -- --save        # walk-forward vs closing lines → Facit tab
npm run nba:backtest -- --param usageK=0.8 --param rubberBand=0.05   # try parameters
npm run nba:props-backtest            # props vs real box scores (no prop lines needed)
npm run nba:odds-history -- --from 2026-01-01 --confirm   # Pinnacle at bet time + close (free history)
npm run nba:backtest -- --line bet    # backtest vs Pinnacle 12 h before tip, with CLV
npm run nba:smarkets                  # free: Smarkets ladder + main lines (hourly via the tasks)
npm run nba:stale-lines               # backtest: your books' price vs Pinnacle fair, no model
npm run nba:lag-scan                  # every price change: how often/long books lag Pinnacle
npm run nba:live-watch -- --once      # live: Kambi vs Pinnacle now (check the matching)
npm run nba:live-watch                # live watch until 06:00, phone alerts via ntfy
npm run nba:live-report               # what the alerts were worth vs Pinnacle's close
# Player props from Kambi (Unibet/Paf) are fetched free in nba:update and nba:smarkets
# (book "kambi"); the props page picks the best line among books you can bet,
# never Pinnacle (the reference) unless nothing else exists.
npm run oddspapi:books -- unibet betsson   # OddsPapi names of your books (free)
npm run nba:odds-history -- --confirm --books unibet.se,betsson,bet365   # your books' history
npm run nba:backtest -- --line bet --bet-books unibet.se,betsson,bet365  # picks at your books
```

Schedule both with `npm run install:tasks` (Windows Task Scheduler, run from the main
checkout; it also installs the shot-model and CS2 jobs): `nba:update`
daily at 13:00 (last night's results, tonight's lines) and `nba:closing` at 23:30,
before the first tip-off. Change the times with
`npm run install:tasks -- -UpdateAt 12:00 -ClosingAt 23:00`. Every job runs through
`scripts/run-job.cmd`: logs go to `.claude/logs/<area>.log` (here `nba.log`), each run
leaves a `lokal:<script>` row in `SyncLog` (the pages' "Uppdaterad" indicator) and a
failure sends an ntfy alert (`NTFY_TOPIC`), at most one per job and day. That is ~60 OddsPapi requests a month out of the free 250.
The tasks also run `nba:lineups` every 30 min from 00:00 and `nba:smarkets` every hour
12:00–03:00. Smarkets is not in OddsPapi and has no price history, so we build our own:
the full ladder goes to `NbaSmarketsQuote` (only changed lines), the main line to `NbaOdds`
as book `smarkets`, and the app prices it after Smarkets' 2 % commission.

**Status and caveats**

- nba-v4 (backtest Jan 2025–Nov 2026, 2 272 games, 1 168 with a Pinnacle or DraftKings
  closing line): margin MAE 11.10 over all games (market 11.19 on its games; 11.33 for
  the model on the same games), and the result scales 1.00 with the model's margin
  (nba-v3: 1.22, so underdogs got far too high a chance). The facit is Pinnacle (or
  DraftKings) only: the OddsPapi history also holds bet365, whose lines there are often
  reversed, and earlier runs picked it by accident — that, not the model, was the
  spread "edge" in older backtests. The model does **not** beat a closing line yet:
  the market alone gives the lowest log loss, and a 10 % model weight is break-even.
  `npm run nba:backtest -- --top-edges 10` lists the largest edges game by game.
  The real test is whether the model beats the line at *bet time* — run
  `nba:odds-history` and `nba:backtest -- --line bet`, which measures CLV. The blend weight is
  therefore 10 %, so the model nudges the market price rather than replacing it. Raise it
  (`DEFAULT_NBA_BLEND_W` in `lib/nba/params.ts`) only when a backtest says so.
- Props backtest (5 414 player-games in 342 games, Dec 2025–Jun 2026): the model beats each player's
  last-10 average on every stat, e.g. points MAE 4.99 vs 5.09 and log loss 0.669 vs 0.701
  at a line on that average. It cannot be tested against real prop lines yet.
- Edges mostly appear against soft prices, i.e. your own book's odds entered on the match
  page, when they differ from Pinnacle.
- The backtest knows which players played (as the injury list does before a real game),
  but not their minutes. Against the bet-time line (`--line bet`) it instead uses the
  team's previous game, since late scratches move the line after 13:00 and would fake CLV.
- Slow lines (`nba:lag-scan`, Jan–Nov 2026, 862 games): windows where Kambi or Betsson
  priced at least 2 % better than Pinnacle's fair price on the same line, open ≥ 5 min,
  were worth +1.4 % (Kambi totals) to +5.7 % (Betsson spread) against Pinnacle's close,
  t 3–14; Kambi caught up in 54–62 % of cases. `nba:live-watch` alerts on these live
  (Kambi's and Pinnacle's public web APIs, every 30 s, task 12:00–06:00) and logs each
  alert in `NbaLiveAlert` so its real value can be measured.
- Bet-time test (Jan–Nov 2026, 693 games vs Pinnacle 12 h before tip, previous-game
  lineups): spread CLV ≈ 0 (no edge); totals CLV +0.34 points (+0.49 at edge 3+), with
  blend weight 0.3 best for totals. Check `CLV-koll`'s "modellens bidrag" before trusting
  it: it removes line drift and line shopping.

## 🕷️ Scrapling fetcher (local)

The local scrapers can fetch pages through [Scrapling](https://github.com/D4Vinci/Scrapling),
a Python library that drives a stealth Chromium and solves Cloudflare checks by itself.
**Python fetches, TypeScript parses:** a small long-lived worker (`scrapers/worker.py`)
hands raw HTML/JSON back to the TS scripts (`lib/scrapling.ts`), so all parsers, models
and database writes stay where they were.

```bash
npm run scrapling:setup     # once: .venv + scrapling (pinned) + its Chromium. Needs Python 3.10+
npm run scrapling:check     # fetch a harmless page in HTTP and browser mode
```

| Uses Scrapling | How |
|----------------|-----|
| HLTV (CS2) | `--scrapling` on `cs2:capture` / `cs2:ingest` / `cs2:update`, or `CS2_FETCHER=scrapling` |
| Props grading (fallback source) | `npm run props:grade` uses ESPN and the NHL API first; Sofascore only for leagues they don't cover |
| Parser check (Sofascore) | `npm run sofascore:capture` — saves live fixtures and reports missing fields |
| OddsPortal CLV | `npm run scrape:clv` and the per-bet CLV button in the app |

**Props grading.** `npm run props:grade` finds each open bet's match, reads the team or
player statistic and grades over/under with the app's own rules. Sources, in order:
**ESPN** for football (every league ESPN follows, Allsvenskan included) and NBA/WNBA,
the **official NHL API** for NHL — open JSON, no key, no scraping — and **Sofascore**
(via Scrapling) only for leagues those don't cover; `--no-sofascore` skips it. It writes
`.claude/tmp/results-props-<date>.json` (the format `scripts/agent/settleBets.ts` reads)
and touches nothing until `--confirm`. Cards, combos, quarter lines, players who did not
play, 90-minute markets in games that went to extra time, and fields not seen in the
match's data are listed and left for manual settling.

**OddsPortal.** Played matches are found through the league's results page and the
two teams' head-to-head page (OddsPortal's search only lists upcoming games), upcoming
ones through the search. The odds tables are read as page text instead of CSS classes,
which OddsPortal renames often. Clicking a line open ("Over/Under +2.5") shows odds per
bookmaker, so O/U and Asian handicap closing comes from the bet's bookmaker or Pinnacle
rather than the site average. 1X2/moneyline, Over/Under (goals) and Asian handicap only:
props, corners, cards and team totals answer `market_not_found`.

The scripts find `.venv` on their own; `SCRAPLING_PYTHON` points them at another Python.
Same rules as the other scrapers: local only, slow pace, cache everything, personal use.

## 🧪 Testing

```bash
npm test
```

Covers profit/ROI/CLV math and auto-grading (win/loss/push/half/void, draws,
totals-push, spread half-lines), plus insights and score parsing.

## 📁 Project structure

```
app/            Pages + API routes (App Router)
components/     UI components and charts
lib/            betting.ts (math) · grading.ts (auto-settle) · bet365.ts (PDF parse)
                oddsApi.ts · sync.ts · insights.ts
lib/cs2/        CS2 module: hltv/ (scrape + parse) · demo/ (demo pipeline) ·
                ratings · veto · mapModel · killModel · pricing · backtest · settle
prisma/         schema.prisma + seed.ts (demo data) · cs2.prisma
scripts/        sync.ts · importBet365.ts (CLI tools) · cs2/ (CS2 scripts)
tests/          Unit tests for the math and grading
```

## ⚠️ Disclaimer

This is a personal record-keeping tool, **not** betting advice and **not** a guarantee of
profit. Gamble responsibly, only with money you can afford to lose. If betting stops being
fun, seek help (in Sweden: [Stödlinjen](https://www.stodlinjen.se/), 020-81 91 00).

## 📄 License

[MIT](LICENSE) © Jonatan

---

<details>
<summary>🇸🇪 <strong>Svenska</strong> — klicka för svensk beskrivning</summary>

<br>

## 🎯 Betting Översikt

En **lokal** betting-journal. Logga bets i **units** med decimalodds, följ **ROI** och
**bankrulle** över tid, och **auto-rätta** resultat från ett bet365-kontoutdrag eller
gratis resultatflöden (ESPN, NHL) — utan betalda API-nycklar.

### ✨ Funktioner

- **Unit-staking** med decimalodds (`1U`, `1.25U`, `2.6U` …). Enhetsvärde i valuta
  sätts i Inställningar.
- **Idag** med dagens spel, bankrulle-graf, total P/L, ROI, win rate, fördelning per sport,
  P/L per månad och form/svit-rekord.
- **Bet-logg** — lägg till, redigera, ta bort och snabb-rätta (Vinst/Förlust/Push/Void)
  med CSV-export.
- **Analys** — P/L per marknad, liga, sport och odds-band.
- **Insikter & kalender** — svit, bästa/sämsta dag, snittinsats och kalender-heatmap.
- **Auto-rättning:** importera ett **bet365-kontoutdrag (PDF)** — vinst tas från den
  *faktiska utbetalningen* efter skatt — eller låt ESPN och NHL:s API rätta singlar och
  props. Stängningsodds (CLV) hämtas från OddsPortal på datorn.
- **Din egen instans** — en Postgres-databas du äger. Registrering kräver inbjudningskod
  och varje konto ser bara sina egna bets.

### 🚀 Snabbstart

> Kräver **Node.js 18.18+**.

```bash
npm install        # installera beroenden (en gång)
npm run db:push    # skapa tabellerna (kräver DATABASE_URL i .env)
npm run db:seed -- --confirm   # kräver SEED_PASSWORD (valfritt) lägg in demo-bets
npm run dev        # starta på http://localhost:3000
```

`db:seed` lägger in **påhittade demo-bets** så appen inte är tom — byt ut mot dina egna
via **Logga bet**.

### 🔄 Auto-rättning från bet365

Exportera ditt **kontoutdrag** som PDF, lägg det i projektroten som `statement.pdf`
(eller peka `BET365_PDF` på det):

```bash
npm run import:bet365                                       # dry-run: parsar + skriver statistik
npm run import:bet365 -- --confirm --user <användarnamn>    # inkrementellt in på det kontot
```

Matchar på varje slips referens — rör aldrig manuellt tillagda bets och är säker att
köra om. Kontoutdrag är git-ignorerade och lämnar aldrig din dator.

### 🔄 Auto-rättning via slutresultat (ESPN, ingen nyckel)

**Synka** (eller `npm run sync`, och nattens `/api/cron/grade`) rättar färdigspelade
singlar (1X2, över/under, handikapp) via ESPN. Props och statistikmarknader rättas med
`npm run props:grade` (ESPN + NHL:s API).

### Automatisk CLV via OddsPortal (lokal batch)

```bash
npm run scrape:clv -- --list
npm run scrape:clv -- --confirm --limit 30
npm run backfill:clv-scrape -- --limit 50
```

Schemalägg `npm run scrape:clv -- --confirm` varje timme (Task Scheduler). Per-bet
refresh i UI fungerar fortfarande.

Fungerar lokalt (`next dev`) — inte på serverless. Props/udda marknader kan kräva
manuell closing.

### 🎮 CS2 (`/cs2`)

En egen CS2-databas med lag, spelare, matcher, veton, scoreboards per karta och fakta
ur demos. Varje lag får en GAMEPLAN per karta och sida (T/CT), med docens rubriker.
En modell prissätter de linjer du lägger in för hand eller via skärmdump.

1. Skapa en egen Neon-databas i Vercel med Custom Prefix `CS2`, och lägg
   `CS2_DATABASE_URL` och `CS2_DATABASE_URL_UNPOOLED` i `.env.local`. Peka **aldrig**
   på speljournalens databas.
2. `npm run db:push:cs2`
3. `npm run cs2:capture`: kontrollerar parsrarna mot riktiga HLTV-sidor.
4. `npm run cs2:ingest -- --confirm` och sedan
   `npm run cs2:demos -- --confirm --upcoming --max-gb 20`.
5. Schemalägg `npm run cs2:update` en gång per dygn.
6. `npm run cs2:backtest -- --save` visar modellens facit under fliken Facit.

Skrapning och demos körs bara lokalt. HLTV:s villkor tillåter inte skrapning, så behåll
den låga takten. Lita inte på modellens edge förrän backtestet slår myntkast på några
hundra kartor.

### 🏀 NBA (`/nba`)

En spelarbaserad simulering av varje NBA-match. Den ger egna priser på vinnare, spread
och total, viktar dem mot marknaden och visar edge mot alla priser: Pinnacle via
OddsPapi, DraftKings via ESPN eller ditt eget bolags odds.

- Spelarnas takter (skott, straffar, turnovers, returer) viktas med förväntade minuter.
  ESPN:s skadelista sätter minuterna automatiskt, och du kan ändra dem på matchsidan
  och trycka **Simulera om**.
- Matchen spelas 20 000 gånger, possession för possession, med förlängning.

1. Lägg `NBA_DATABASE_URL`, `NBA_DATABASE_URL_UNPOOLED` och `ODDSPAPI_KEY` i `.env.local`.
2. `npm run db:push:nba` och `npm run oddspapi:discover` (cirka 3 anrop, en gång).
3. `npm run nba:ingest` läser in historik från ESPN, gratis.
4. Schemalägg `npm run nba:update` på morgonen och `npm run nba:closing` på kvällen.
5. `npm run nba:backtest -- --save` visar facit under fliken Facit.

Props (poäng, returer, assist, trepoängare, PRA) simuleras 5 000 kvällar per spelare.
Matchsidan visar fördelningen mot linjen, och fliken Props listar alla spelare.
Backtesten mot riktiga boxscores slår spelarens snitt på alla fem.

Ärligt läge: backtesten (1 026 matcher) visar att modellen inte slår DraftKings
stängningslinje än. Modellvikten är därför 10 %. Edges dyker främst upp mot mjukare
bolag som du matar in själv.

### ⚠️ Friskrivning

Detta är ett verktyg för att föra bok över egna bets — **inte** spelråd och **ingen**
garanti för vinst. Spela ansvarsfullt, bara för pengar du har råd att förlora. Om spelandet
slutar vara kul: [Stödlinjen](https://www.stodlinjen.se/), 020-81 91 00.

</details>
