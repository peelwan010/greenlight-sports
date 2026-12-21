# GreenLight Sports

Personal football and basketball prediction dashboard. Data comes from ESPN's public feed plus bundled model history in `data/`; no API keys or database are needed.

## Automation

`.github/workflows/auto-refresh.yml` keeps the site current without manual steps:

- Every 15 minutes the workflow runs `python3 pipeline/build.py` (football ratings/profiles and basketball team + player ratings), validates the output (`pipeline/validate.py`), and only commits/deploys when the numbers actually changed.
- A failed or invalid sport build never overwrites the previous good `data/*.json`; the workflow still marks the run failed so GitHub notifies the owner.
- Data commits are pushed to `main` with `[skip ci]`; code pushes to `main` and manual dispatches rebuild and deploy straight away.
- Build and deploy use the `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1, Account Settings read) and `CLOUDFLARE_ACCOUNT_ID` repository secrets.
- Live data refreshes in the browser every 5 s on `/live` (requests run one at a time) and every 20 s on Overview / Football / Basketball; live server and edge caches hold responses for at most 4 s, and board APIs / ESPN fetches cache for at most 20 s.
- `.github/workflows/learn.yml` runs daily (and on demand): it settles due predictions, then `POST /api/learn` compares the champion settings with a challenger fitted on settled predictions (chronological train/holdout split, Platt calibration + green-probability threshold). The challenger replaces the champion only when its holdout hit rate beats the champion by at least 1pt without dropping below 33% of the champion's tip count; every experiment is logged in D1 (`model_experiments`) and the active settings live in `model_settings` (`lib/model-settings.ts`, `lib/learn.ts`).

## Web

```bash
npm install
npm run dev        # http://localhost:3000
npm run build && npm start
```

## Install as an app (Windows and iPhone)

The site is a PWA (`public/manifest.webmanifest`, icons in `public/icons/`, `app/icon.png`, `app/apple-icon.png`, metadata in `app/layout.tsx`).

- **Windows:** open the site in Chrome or Edge → click the Install icon in the address bar (or menu → Apps → Install this site as an app). It opens in its own window with a taskbar, Start menu and desktop shortcut.
- **iPhone:** open the site in Safari → Share → **Add to Home Screen**. It opens full-screen with the GreenLight icon and no browser bar.
- Both always run the latest version of the app, because nothing is installed locally.

Icons are regenerated with `npm run icons` (`tools/make-icons.mjs`).

## Betting intelligence upgrade

The Today tab is a decision desk, not a list of tips. Shared rules live in `lib/odds.ts` and `lib/decision.ts`; validated model changes live in `lib/football.ts`, `lib/basketball.ts` and `lib/opportunities.ts`.

- **Odds math:** power-method no-vig fair probabilities, expected value, fractional Kelly (quarter Kelly, capped at 5% stake) and closing line value (`lib/odds.ts`).
- **Market intelligence:** ESPN odds parsing now reads opening and closing snapshots and the best available price across every book in the feed (`lib/espn.ts`), so edge can be measured against fair value rather than the model's own guess.
- **Decisions:** every selection is `BET`, `LEAN` or `NO BET`. A `BET` needs a real price, expected value of at least +2.5%, an edge larger than half its estimation uncertainty, historical reliability for that market and data quality of at least 50%. No price means `NO BET` — player props are projections only. Usage-gap lift is capped and flagged as unvalidated.
- **Calibration:** football 1X2 fair probabilities are anchored to no-vig market odds (the market beat the model on every held-out match); goals markets use a walk-forward Platt fit; basketball props use per-stat Platt fits. Numbers and methodology: `docs/UPGRADE_REPORT.md`, reproduced with `python3 scripts/validate_upgrades.py`.
- **Bookmaker independence:** bookmaker odds, implied probabilities and line movement are never used as model features, calibration targets or training inputs; they are only compared against the independent forecast. Odds remain stored for grading and market-opportunity comparison, and the learning loop rejects any market-blend weight.
- **Recommendations and watchlist:** opportunities filter obvious low-value favourite bets, require a measurable edge above uncertainty and data-quality thresholds, and surface underdog or overlooked prices with reasons and risks (`lib/opportunities.ts`, `lib/decision.ts`). Unpriced or unusual model views appear on the **Model Watchlist** as analysis, never as bets.
- **Overview track record:** every published Overview recommendation is saved in D1 (`migrations/0008_overview_picks.sql`, `lib/overview-picks.ts`, `app/api/overview-picks/route.ts`) and graded independently; replaced or removed picks keep their historical record, and pending results are shown as pending, not lost.
- **Model tracking:** `/record` and `GET /api/model-tracking` show rolling 30-day accuracy (Brier, log loss, calibration error) against the earlier baseline, per model version, with a drift status (`lib/model-tracking.ts`).
- **Today tab:** ranked opportunities with price, fair odds, market implied, EV, edge, uncertainty, reliability, data quality, injury status, reasons and risks; a "No bet and why" panel; upcoming opportunities; recent ledger performance; and data/model status (feed freshness, cache fallback, model versions).
- **Freshness:** ESPN responses cache for 180 s, retry once with an 8 s timeout, and fall back to the last good response marked as stale when a refresh fails.

## Live intelligence

`/live` is the real-time board for football and NBA. The server combines ESPN (primary), TheSportsDB and OpenLigaDB (secondary/failover), normalizes teams and scores, removes duplicates, records cross-provider conflicts, ignores stale feeds when a fresh source exists, and exposes provider health in the UI.

- **Refresh speed:** the page polls `/api/live` every 2.5 s with non-overlapping requests; the server and Pages-proxy caches hold live responses for 1 s, and manual Refresh forces an end-to-end fetch. Provider cadences are respected per source (the live engine polls providers on their own intervals and reuses recent fetches), so a faster browser timer does not mean faster provider feeds. The page shows IST clock time, last successful update, last attempt, provider data time and last content change; failed attempts never advance the successful-update timestamp.
- **Providers:** Football — ESPN (primary), TheSportsDB and OpenLigaDB (failover); Basketball — ESPN and NBA CDN scoreboard/boxscore (primary/failover), TheSportsDB (failover). Providers are normalized and deduplicated, with cross-provider conflict reporting and last-known-good fallback on failure.
- **Source limits:** Stake.com is not used because it has no documented public API, its robots rules disallow live sportsbook pages, and automated requests receive a Cloudflare challenge (403). An account login does not change those access limits. NBA CDN is an unofficial public endpoint and is treated as best-effort failover.

- **Football:** score- and clock-aware Poisson engine with live shot-quality proxy, momentum from key events and stats, red-card and game-state effects, next goal, another goal, BTTS, over/under, expected final and top scorelines (`lib/live-football.ts`).
- **Basketball:** pace/efficiency-adjusted win probability, projected final/total/margin, margin distribution, overtime and blowout risk, comeback probability, next score, period projection and run momentum (`lib/live-basketball.ts`).
- **Player projections:** rotation-aware minutes with foul trouble, score script, teammate availability, Bayesian live rate updates and correlated Monte Carlo for points, rebounds, assists and PRA, with over/under probabilities and 80% intervals (`lib/live-player-projections.ts`).
- **Data and validation:** `lib/live-data.ts`, `scripts/fetch_live_validation.py`, `data/live_validation.json`. Methodology, validation numbers and limitations: `docs/LIVE_INTELLIGENCE_REPORT.md`.

## Actual bet tracker

Log real bets and see profit/loss, ROI, win rate, average odds, drawdown, closing line value and breakdowns by sport and market.

- UI: `/bets` (nav: **My bets**).
- API: `app/api/bets/route.ts` — `GET /api/bets` returns `{ storage, stats, bets }`; `POST` creates; `PATCH` updates result, closing odds or notes; `DELETE /api/bets?id=...` removes. Validation errors use `{ error: { code, message, details } }`.
- Storage: D1 table `actual_bets` from `migrations/0003_bets.sql` in the same `LEDGER` database (falls back to in-memory storage without the binding).

```bash
curl -s -X POST http://localhost:3000/api/bets \
  -H 'Content-Type: application/json' \
  -d '{"sport":"football","match":"Arsenal vs Chelsea","market":"Match result","selection":"Arsenal to win","bookmaker":"Example","oddsDecimal":2.1,"stake":10}'
curl -s http://localhost:3000/api/bets
```

Apply the new migration before deploying:

```bash
npx wrangler d1 migrations apply greenlight-ledger --remote
npx wrangler d1 migrations apply greenlight-ledger --local
```

## Prospective prediction ledger

Every actionable pick the app shows is recorded with its timestamp, probability, verdict, odds and model/rule version, then graded once the event finishes. See `docs/MILESTONE_1_REPORT.md` for what is stored and the backtest evidence.

- Storage is a Cloudflare D1 database `greenlight-ledger` (id `68817ad9-07b0-4b7f-87d2-421c459fa2b2`) bound as `LEDGER` in `wrangler.jsonc` (schema: `migrations/0001_predictions.sql` plus `migrations/0002_fractional_outcomes_and_closing_odds.sql`, which allows quarter-line half-wins/half-losses and records closing odds). Without the binding — tests, or a local checkout before the local migration — rows go to an in-memory store in the same process.
- Record and settle run automatically after `GET /api/football` and `GET /api/basketball`; a ledger failure never breaks the board.
- Inspect: `GET /api/ledger` (summary + recent rows), `GET /api/ledger?settle=1` or `POST /api/ledger` (run settlement now).

The D1 database exists and its remote and local migrations are applied. To set the same thing up on another Cloudflare account:

```bash
npx wrangler d1 create greenlight-ledger
# copy the returned database_id into wrangler.jsonc under d1_databases, binding "LEDGER"
npx wrangler d1 migrations apply greenlight-ledger --remote
npx wrangler d1 migrations apply greenlight-ledger --local   # for local dev
npm run cf:deploy
```

Troubleshooting: if `/api/ledger` answers `"storage":"memory"`, the `LEDGER` binding is missing (not deployed yet, wrong binding name, or migration not applied). Settlement only grades matches still within 14 days of kickoff and needs ESPN to report the event as finished.

## Deploy on Cloudflare Workers

The app is configured for Cloudflare Workers with `@opennextjs/cloudflare` (`wrangler.jsonc`, `open-next.config.ts`). Bundled data in `data/` is imported at build time so the worker needs no filesystem.

```bash
npm run cf:build      # Next build + worker bundle in .open-next/
npm run cf:preview    # run the worker locally
npm run cf:deploy     # deploy to your Cloudflare account (needs `npx wrangler login` or CLOUDFLARE_API_TOKEN)
```

### Short link on Cloudflare Pages

The site is also served at https://greenlight-sports.pages.dev: a Pages project (`greenlight-sports`) whose `cloudflare/pages-proxy/_worker.js` forwards every request to the Worker above. To recreate or update it:

```bash
npx wrangler pages project create greenlight-sports --production-branch=main
npx wrangler pages deploy cloudflare/pages-proxy --project-name=greenlight-sports --branch=main
```

Only the Worker needs redeploying when the app changes; the Pages proxy stays as is.

## Checks

```bash
npm run typecheck && npm run lint && npm test && npm run build
python3 scripts/validate_upgrades.py   # walk-forward calibration evidence
```

## Troubleshooting

- **Today tab shows "No bet qualifies right now"** — this is the decision rule at work: no selection's best price beats fair value by enough. Nothing is forced.
- **Player props show NO BET** — the feed has no prop prices, so value cannot be measured. They remain projections with a calibrated probability.
- **"Serving last-good cached ESPN response"** — ESPN failed or timed out, so the app is showing the previous cached payload; refresh later.
- **`/api/bets` or `/api/ledger` reports `"storage":"memory"`** — the `LEDGER` D1 binding is missing or migrations are not applied (see above). Data in memory is lost when the process restarts.
- **Closing line value shows "—"** — closing odds were not recorded for that bet yet; add them in the bet history or wait for ledger settlement to capture the close.
