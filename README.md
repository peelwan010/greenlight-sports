# GreenLight Sports

Personal football and basketball analytics dashboard for forecasting match outcomes, live in-play probabilities and player projections. Data comes from ESPN's public feed plus bundled model history in `data/`. Boards and read endpoints are public; the write actions and `/settings` use a 6-digit access-code login (see [Access code login](#access-code-login)).

## Automation

`.github/workflows/auto-refresh.yml` keeps the site current without manual steps:

- Every 15 minutes a refresh gate (`scripts/refresh-gate.mjs`) reads the public overview and skips the pipeline when no match is live, starts within 2 hours or finished within 3 hours (push and manual runs always run). When it runs, `python3 pipeline/build.py` (football ratings/profiles and basketball team + player ratings) validates the output (`pipeline/validate.py`) and only commits/deploys when the numbers actually changed; `pipeline/.cache` is kept between runs with `actions/cache`.
- A failed or invalid sport build never overwrites the previous good `data/*.json`; the workflow still marks the run failed so GitHub notifies the owner. Scheduled workflows (auto-refresh, learn, backup) post a failure alert to `ALERT_WEBHOOK_URL` when that secret is set and open or update a GitHub issue labelled by workflow title.
- Before `Apply D1 migrations`, `scripts/migration-guard.mjs` estimates the row writes of every pending migration (rows × indexes) from D1 analytics and stops the deploy when that exceeds the remaining daily D1 write allowance.
- Data commits are pushed to `main` with `[skip ci]`; code pushes to `main` and manual dispatches rebuild and deploy straight away.
- Build and deploy use the `CLOUDFLARE_API_TOKEN` (Workers Scripts, D1, Account Settings read) and `CLOUDFLARE_ACCOUNT_ID` repository secrets.
- Live data refreshes in the browser every 2.5 s on `/live` and every 20 s on Overview / Football / Basketball; live server and edge caches hold responses for at most 1 s, and board APIs / ESPN fetches cache for at most 20 s. Providers are polled often (2.5–45 s) only while matches are live, at a medium cadence from 90 minutes before kickoff to 30 minutes after, and slowly (10–60 minutes) when nothing is live or near.
- `.github/workflows/learn.yml` runs daily (and on demand): it settles due predictions, then `POST /api/learn` compares the champion settings with a challenger fitted on settled predictions (chronological train/holdout split, Platt calibration + green-probability threshold). A run is skipped until at least 20 new graded results arrived since the last experiment; the challenger replaces the champion only when its holdout hit rate beats the champion by at least 1pt without dropping below 33% of the champion's tip count. Every experiment is logged in D1 (`model_experiments`) and the active settings live in `model_settings` (`lib/model-settings.ts`, `lib/learn.ts`).
- `.github/workflows/ci.yml` runs typecheck, lint, unit/integration tests, `npm run build` and HTTP end-to-end checks (`scripts/e2e.mjs`, `npm run e2e`) on every pull request and code push to `main`.
- `.github/workflows/backup.yml` exports the D1 database daily to a gzipped SQL file and uploads it as a private GitHub Actions artifact (retention 14 days, `backups/` is gitignored; nothing is written to a public location).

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

## Quantitative analysis engine

The Today view is a model-backed analysis desk, not a list of tips. Shared rules live in `lib/odds.ts` and `lib/decision.ts`; validated model changes live in `lib/football.ts`, `lib/basketball.ts` and `lib/opportunities.ts`.

- **Probability and value math:** power-method fair probabilities, expected value, fractional Kelly sizing and closing-line value (`lib/odds.ts`).
- **Market intelligence:** ESPN parsing reads opening and closing snapshots and the best available price across sources (`lib/espn.ts`), so model edge is measured against market-implied fair value rather than the model's own guess.
- **Decision framework:** every selection is rated **Strong**, **Lean** or **Pass**. A Strong rating needs a real market price, expected value of at least +2.5%, an edge larger than half its estimation uncertainty, historical reliability for that market and data quality of at least 50%. No price means Pass — player props are projections only. Usage-gap lift is capped and flagged as unvalidated.
- **Calibration:** football 1X2 fair probabilities are anchored to market-implied fair odds (the market beat the model on every held-out match); goals markets use a walk-forward Platt fit; basketball props use per-stat Platt fits. Numbers and methodology: `docs/UPGRADE_REPORT.md`, reproduced with `python3 scripts/validate_upgrades.py`.
- **Independent modeling:** market odds, implied probabilities and line movement are never used as model features, calibration targets or training inputs; they are only compared against the independent forecast. The learning loop rejects any market-blend weight.
- **Ranked opportunities and watchlist:** opportunities filter low-value obvious favourites, require a measurable edge above uncertainty and data-quality thresholds, and surface overlooked or underdog views with reasons and risks (`lib/opportunities.ts`, `lib/decision.ts`). Unpriced or unusual model views appear on the **Model Watchlist** as analysis.
- **Overview track record:** every published Overview recommendation is saved in D1 (`migrations/0008_overview_picks.sql`, `lib/overview-picks.ts`, `app/api/overview-picks/route.ts`) and graded independently; replaced or removed picks keep their historical record, and pending results are shown as pending, not lost.
- **Model tracking:** `/record` and `GET /api/model-tracking` show rolling 30-day accuracy (Brier, log loss, calibration error) against the earlier baseline, per model version, with a drift status (`lib/model-tracking.ts`).
- **Today tab:** ranked opportunities with price, fair odds, market implied, EV, edge, uncertainty, reliability, data quality, injury status, reasons and risks; a "no action and why" panel; upcoming opportunities; recent ledger performance; and data/model status (feed freshness, cache fallback, model versions).
- **Freshness:** ESPN responses short-cache in memory, retry once with an 8 s timeout, and fall back to the last good response marked as stale when a refresh fails. Failed requests never advance the last successful update timestamp and are reported as partial or failed.
- **Match cards and coverage:** collapsed football and basketball cards highlight GreenLight's top qualifying market (or "No qualifying opportunity"), while expanded views keep decimal bookmaker odds, best-price comparisons and detailed reasoning. Football covers the eight model-backed leagues plus registered cups, continental and international competitions from `lib/competitions.ts`. Every provider-backed competition reuses the existing models and ratings: domestic cups use that country's league model, continental and international competitions use the pooled eight-league model, teams are matched across leagues by ESPN identity, neutral venues remove home advantage, and unrated teams use an explicit fallback rating with a lower evidence-quality label. See `docs/QUANTITATIVE_INTELLIGENCE_2_0.md` for the framework.

## Live intelligence

`/live` is the real-time board for football and NBA. The server combines ESPN (primary), TheSportsDB and OpenLigaDB (secondary/failover), normalizes teams and scores, removes duplicates, records cross-provider conflicts, ignores stale feeds when a fresh source exists, and exposes provider health in the UI.

- **Refresh speed:** the page polls `/api/live` every 2.5 s with non-overlapping requests; the server and Pages-proxy caches hold live responses for 1 s, and manual Refresh forces an end-to-end fetch. Provider cadences are respected per source (the live engine polls providers on their own intervals and reuses recent fetches), so a faster browser timer does not mean faster provider feeds. The page shows IST clock time, last successful update, last attempt, provider data time and last content change; failed attempts never advance the successful-update timestamp.
- **Providers:** Football — ESPN (primary), TheSportsDB and OpenLigaDB (failover); Basketball — ESPN and NBA CDN scoreboard/boxscore (primary/failover), TheSportsDB (failover). Providers are normalized and deduplicated, with cross-provider conflict reporting and last-known-good fallback on failure. NBA CDN is an unofficial public endpoint and is treated as best-effort failover.
- **Football:** score- and clock-aware Poisson engine with live shot-quality proxy, momentum from key events and stats, red-card and game-state effects, next goal, another goal, BTTS, over/under, expected final and top scorelines (`lib/live-football.ts`).
- **Basketball:** pace/efficiency-adjusted win probability, projected final/total/margin, margin distribution, overtime and blowout risk, comeback probability, next score, period projection and run momentum (`lib/live-basketball.ts`).
- **Player projections:** rotation-aware minutes with foul trouble, score script, teammate availability, Bayesian live rate updates and correlated Monte Carlo for points, rebounds, assists and PRA, with over/under probabilities and 80% intervals (`lib/live-player-projections.ts`).
- **Data and validation:** `lib/live-data.ts`, `scripts/fetch_live_validation.py`, `data/live_validation.json`. Methodology, validation numbers and limitations: `docs/LIVE_INTELLIGENCE_REPORT.md`.

## Prediction ledger

Every actionable pick the app shows is recorded with its timestamp, probability, rating, odds and model/rule version, then graded once the event finishes. See `docs/MILESTONE_1_REPORT.md` for what is stored and the backtest evidence.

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

## Access code login

The boards and all read endpoints stay public. Actions that write data — `POST /api/ledger`, `GET /api/ledger?settle=1`, `/api/learn`, `/api/self-heal`, `/api/settings/sports`, `/api/overview-picks` and the `/settings` page — need either a signed session cookie from `/login` or the automation header `x-api-secret`.

- **One code, one setup per device:** open `/login`, enter the 6-digit code stored in the Worker secret `ACCESS_CODE`. A correct code sets the signed `gl_auth` cookie (HttpOnly, Secure, SameSite=Lax, 400 days, renewed on each visit). The cookie is verified by signature only, with no D1 query; `SESSION_SECRET` signs it.
- **Counted before verification:** every login attempt is counted atomically in D1 (`login_attempts`, migration `migrations/0016_login_attempts.sql`) before the code is checked. These counter writes are included in the D1 write budget (`provider_quota`).
- **Both limits enforced in the same transaction:** 5 attempts from one client (hashed IP) lock that client for 15 minutes; 25 attempts across the site in one UTC day cap all logins until 00:00 UTC. Once a client is locked or the daily cap is reached, the request is rejected with `429` before any counter or write-budget row is written.
- **Owner not locked out by strangers:** once the site-wide daily cap is reached, a client with no recent failures still gets one strict try (handled in memory with no D1 writes, at most 10 extra slots per instance per day). A correct code signs in; a wrong code locks that client until UTC midnight. Clients with recent failures remain blocked.
- **Degraded mode when D1 writes are unavailable:** if the daily D1 write limit is reached or the write budget denies the counter reservation (or the transaction fails), a much stricter in-memory throttle per Worker isolate applies: 2 attempts lock a client for 1 hour, and 5 attempts cap the isolate per UTC day. The correct code is still accepted; counters return to D1 as soon as writes are allowed again.
- **Routing guard:** `proxy.ts` protects `/settings` (Next.js 16 uses `proxy.ts`; `middleware.ts` is its deprecated predecessor).
- **Automated jobs:** `.github/workflows/auto-refresh.yml` and `.github/workflows/learn.yml` send the `x-api-secret` header from the GitHub Actions secret `API_SECRET`; the Worker secret must have the same value.

Setup for a new deployment:

```bash
npx wrangler d1 migrations apply greenlight-ledger --remote
npx wrangler d1 migrations apply greenlight-ledger --local
npx wrangler secret put ACCESS_CODE     # 6 digits
npx wrangler secret put SESSION_SECRET  # long random string, signs the session cookie
npx wrangler secret put API_SECRET      # same value as the GitHub Actions secret API_SECRET
```

Add `API_SECRET` under GitHub repository Settings → Secrets and variables → Actions.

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
npm run e2e                            # production build: pages, login, APIs, /api/health, security headers
npm run restore-drill -- backups/<file>.sql.gz   # restore a D1 export into an isolated local database
python3 scripts/validate_upgrades.py   # walk-forward calibration evidence
```

`GET /api/health` returns `200 {"ok":true,"status":"ok","storage":"d1"|"memory"}` when the ledger database answers `SELECT 1`, and `503 {"ok":false,"status":"degraded","error":"database_unavailable"}` when it does not. Baseline security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS and a framing/base-uri CSP) are set for every route in `next.config.ts`. The daily backup workflow restores each export into an isolated local database and compares the restored `predictions` row count with the live count before uploading it.

## Troubleshooting

- **Today tab shows "No action right now"** — this is the decision rule at work: no selection clears the fair-value threshold. Nothing is forced.
- **Player props show Pass** — the feed has no prop prices, so value cannot be measured. They remain projections with a calibrated probability.
- **"Serving last-good cached ESPN response"** — ESPN failed or timed out, so the app is showing the previous cached payload; refresh later.
- **`/api/ledger` reports `"storage":"memory"`** — the `LEDGER` D1 binding is missing or migrations are not applied (see above). Data in memory is lost when the process restarts.
- **Closing line value shows "Insufficient data"** — fewer than 30 settled picks have closing odds (currently free feeds record no closing lines at all); the note under the table explains it and no CLV value is shown.
- **`/login` shows "Login is not configured on the server."** — set both Worker secrets `ACCESS_CODE` (exactly 6 digits) and `SESSION_SECRET`.
- **`/login` returns "Login is temporarily unavailable"** — the `login_attempts` table is missing; apply `migrations/0016_login_attempts.sql` (remote and local) or check the `LEDGER` D1 binding.
- **Workflows get `401 Sign in required` on write routes** — the GitHub Actions secret `API_SECRET` is missing or differs from the Worker secret `API_SECRET`.
