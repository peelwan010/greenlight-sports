# Changelog

## 2026-12-25 — Full-ledger accuracy, security headers and health

### Added
- `GET /api/health` (`lib/health.ts`, `app/api/health/route.ts`): `200 {"ok":true,"status":"ok","storage":"d1"|"memory"}` when D1 answers `SELECT 1` (or the app runs in memory mode), `503 {"ok":false,"status":"degraded","error":"database_unavailable"}` when the check fails.
- Baseline security headers for every route (`lib/security-headers.ts`, `next.config.ts`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, HSTS and a framing/base-uri/form-action/object-src CSP.
- Closing-line value now carries `status` (`ok` | `insufficient_data`), `minimumSample` (30) and a `note`; the Accuracy panel shows "Insufficient data" plus a per-sport note instead of a number when fewer than 30 settled picks have closing odds.
- Local D1 restore drill (`scripts/restore-drill.mjs`, `npm run restore-drill -- <backup.sql[.gz]>`): restores a dump into an isolated `wrangler --local --persist-to` database and checks restored row counts; the daily backup workflow runs it and compares restored `predictions` rows with the live count before uploading.
- Dependabot config (`.github/dependabot.yml`) for weekly npm and GitHub Actions updates.

### Changed
- `GET /api/accuracy` builds the report from one SQL aggregate query over the entire `predictions` table (`lib/ledger-aggregate.ts`, `lib/accuracy-report.ts:buildAccuracyReportFromGroups`, `lib/accuracy-data.ts`) instead of the newest 5,000 rows.
- `GET /api/ledger` computes the summary from full-ledger SQL aggregates grouped by sport, verdict, market group and model version, and fetches only the newest 50 rows for `recent`; removed the unused 5,000-row `ledgerOverview` helper from `lib/ledger-settle.ts`.
- `evaluateRows` shares additive stats and slice finalization (`EvalStats`, `sliceFromStats`) with the SQL aggregation path so both produce the same slices.

### Measured
- Live D1 before the change: 48,417 predictions (47,060 basketball, 1,357 football), so `/api/accuracy` sampled at most 5,000 rows (~10% of the ledger). After: report `total` equals the full ledger count, with parity between SQL aggregates and row evaluation tested on 5,050 synthetic rows.
- Restore drill on a synthetic 2-row dump: `restore drill ok: predictions=2 migrations=1`.

### Required on deploy
- No new migrations or secrets. Security headers and routes apply on the next Worker deploy; the backup workflow uses the restore drill automatically.

## 2026-12-25 — Budget safety, smart jobs, accuracy report and reliability

### Added
- Migration write guard (`scripts/migration-guard.mjs`, wired into `auto-refresh.yml` before `Apply D1 migrations`): estimates pending migration writes from D1 table rows × affected indexes and stops the deploy when the estimate exceeds today's remaining D1 write allowance.
- Per-sport accuracy report: `GET /api/accuracy` (`lib/accuracy-report.ts`) and an Accuracy / calibration / closing-line value panel on `/settings/operations` showing decided picks, hit rate, mean probability, ECE, Brier, CLV sample size, mean CLV and beat-close rate per sport.
- CI workflow (`.github/workflows/ci.yml`) on pull requests and code pushes, HTTP end-to-end checks (`scripts/e2e.mjs`, `npm run e2e`: public pages, login gate, signed cookie, settings, accuracy and ledger APIs, protected write endpoints).
- Daily private D1 backup workflow (`.github/workflows/backup.yml`): `wrangler d1 export` gzipped and uploaded as an actions artifact (14-day retention, `backups/` gitignored).
- Failure alerts for scheduled workflows (`scripts/ci-alert.sh`): optional `ALERT_WEBHOOK_URL` webhook plus an opened/updated GitHub issue when a run fails.
- Job inventory and before/after numbers in `docs/jobs.md`.

### Changed
- Scheduled pipeline and settle runs are skipped when no match is live, starts within 2h or finished within 3h (`scripts/refresh-gate.mjs`); the pipeline download cache is persisted between workflow runs.
- Live providers poll slowly (10–60 min) when nothing is live or near kickoff, at the medium cadence near kickoff, and fast only during live games; kickoffs are learned from provider scoreboards already fetched.
- D1 writes only when values change: `day_fixtures` compares before upserting, `predictions` fingerprints are checked before reserving budget/inserting, `feed_snapshots` skips identical payloads, `player_closing_lines` skips unchanged lines. Settle stays limited to finished, unsettled predictions.
- Learning runs only after at least 20 new graded results since the last experiment; the holdout champion/challenger rule is unchanged.
- Board API responses (`/api/football`, `/api/basketball`, `/api/sports/[sport]`, `/api/days`) are cached for 10–15 s; a daily budget warning is logged once per day at 70% of a provider or D1 write allowance (`lib/daily-budget.ts`).
- Split `lib/live-data.ts` into provider fetchers (`lib/live-feed/providers.ts`), shared types/constants (`lib/live-feed/types.ts`) and the polling/caching orchestrator (`lib/live-data.ts`), which re-exports the old API; no behaviour change.
- Kept `proxy.ts` (Next.js 16 renamed middleware to proxy; `middleware.ts` is deprecated and would trigger a build error/warning).

### Fixed
- Login: strangers can no longer lock the owner out. After the site-wide daily cap, a client with no recent failures still gets one strict try (in-memory, no D1 writes); a wrong code locks that client until UTC midnight. Clients with recent failures stay blocked.
- When D1 throttling is unavailable (write budget denied or transaction failure), the in-memory fallback now uses much stricter limits: 2 tries, 1-hour lock, 5 attempts per UTC day per instance (previously the same 5 tries / 25 per day as the D1 path).

### Measured
- Post-deploy D1 rows written per UTC hour on 2026-12-25 (Cloudflare D1 analytics): 11:00 = 1,415, 12:00 = 84, 13:00 = 35, 14:00 = 0, 15:00 = 0. (The 10:00 hour's 145,415 writes were the earlier migration index build, before this change deployed at 14:56 UTC.)

### Required on deploy
- No new migrations or secrets required. Optional: add repository secret `ALERT_WEBHOOK_URL` for webhook alerts (GitHub issue alerts work without it).

## 2026-12-25 — Access-code login for write actions

### Added
- 6-digit access-code login (`/login`, `POST /api/auth/login`) backed by Worker secrets `ACCESS_CODE` and `SESSION_SECRET`, with a signed HttpOnly, Secure, SameSite=Lax `gl_auth` cookie lasting 400 days and renewed on each visit; cookie checks use the signature only and make no D1 query.
- Server-side login throttling in D1 (`migrations/0016_login_attempts.sql`, `lib/login-throttle.ts`): each attempt is counted atomically before the code is checked, 5 attempts from one client lock it for 15 minutes, and 25 attempts per UTC day cap all logins. Locked or capped requests are rejected with `429` without writing counters or the D1 write budget; counter writes count toward the existing daily D1 write budget.
- Write routes and `/settings` now require the login cookie or the `x-api-secret` automation header: ledger (`POST` and `?settle=1`), learn, self-heal, sports settings and overview picks. Boards and read endpoints remain public.
- Workflows `auto-refresh.yml` and `learn.yml` send `x-api-secret` from the GitHub Actions secret `API_SECRET`.

### Fixed
- Sport settings saves that hit the daily D1 write limit now show a clear "changes can't be saved until 00:00 UTC" message instead of a JSON parse error; the Pages proxy passes through JSON error bodies for failed POST requests, and the settings page parses error responses safely (`cloudflare/pages-proxy/_worker.js`, `app/api/settings/sports/route.ts`, `components/SportSettings.tsx`).
- Login no longer returns 503 when D1 writes are blocked (daily write limit hit or write budget denied): attempt counting falls back to the per-isolate in-memory throttle with the same 5-try lockout and daily cap, so the correct code is still accepted (`lib/login-throttle.ts`).
- D1 live-share budget split now floors with `+1e-6`, so 90000 × 0.7 allocates 63000 live writes instead of 62999 (`lib/d1-budget.ts`).

### Changed
- Removed the workflow step that copied the temporary `GITHUB_TOKEN` to the Worker; nothing needs that secret.

### Required on deploy
- Apply `migrations/0016_login_attempts.sql` to remote and local D1, set Worker secrets `ACCESS_CODE`, `SESSION_SECRET` and `API_SECRET`, and set the GitHub Actions secret `API_SECRET` to the same value (steps in README).

## 2026-12-23 — Multi-sport expansion and seasonal controls

### Added
- MLB, NHL, NFL and tennis boards (`lib/sports/*`, `/baseball`, `/hockey`, `/nfl`, `/tennis`) built from free ESPN feeds, each with its own sport-specific model, Monte Carlo samples, pick evaluation and consistent GreenLight UI (`components/SportBoardView.tsx`).
- Seasonal sport switches backed by D1 (`migrations/0010_sport_settings.sql`, `lib/sport-settings.ts`, `/settings/sports`): MLB, NHL and NFL start off and are only fetched when enabled; tennis is fixed on; disabled sports return an explicit disabled board instead of fetching providers.
- Enabled new sports now appear in the Overview API and UI, listed separately per sport (tennis always; MLB/NHL/NFL only when switched on), with disabled sports never fetched or shown.
- Regression coverage for the general tiebreak set-scoreline rule in `lib/sports/models.test.ts`.
- Shared backtest/calibration module `lib/sports/validation.ts` (Brier, log loss, calibration bins, MAE/RMSE, completed-game parsers, per-sport backtests), a walk-forward runner `scripts/backtest_sports.ts`, tests in `lib/sports/models.test.ts`, and results/limitations in `docs/MULTI_SPORT_REPORT.md`.

### Fixed
- Sport board tabs now map Upcoming/Live/Finished to the provider status codes (`pre`/`in`/`post`) instead of comparing them directly, so tab filtering works.
- Removed an undefined guard call in the tennis board builder and generalised the tiebreak endpoint beyond exactly 6-6.

## 2026-12-22 — Coverage, refresh reliability, card redesign and intelligence plan

### Added
- Shared PropLine daily request guard in D1 (`migrations/0009_provider_quota.sql`, `reserveProplineQuota` in `lib/propline.ts`): an atomic single-statement upsert prevents separate Worker instances and simultaneous requests from overshooting the 900/day safety limit, with a documented per-process fallback when D1 is unavailable.
- Competition registry (`lib/competitions.ts`) with eight model leagues plus cup, continental and international competitions.
- Shared football predictions across all provider-backed competitions: domestic cups reuse their country's league model, continental and international competitions use the pooled eight-league model, and teams are matched across leagues by ESPN identity. Unrated teams use an explicit fallback rating with lower evidence-quality labels; neutral venues, knockout ties and two-leg aggregate context from ESPN are shown without changing the existing league algorithms. Competitions with no provider (for example `por.taca_de_portugal`) remain unsupported.
- Prominent "GreenLight's top market" panel on collapsed football and basketball cards, powered by the shared qualification rules and showing "No qualifying opportunity" when nothing qualifies.
- Fixture search and Live / Upcoming / Finished filters on Football, while keeping competition grouping and kickoff ordering.
- Quantitative Intelligence 2.0 framework document (`docs/QUANTITATIVE_INTELLIGENCE_2_0.md`).
- Refresh feedback on boards: success, partial or failed, with the last successful update timestamp preserved.

### Changed
- Manual Refresh bypasses provider caches end to end; failed requests no longer advance the successful-update timestamp and failures without a cached snapshot are reported as failed.
- Expanded match cards show decimal odds with best-price/provider comparisons, plus neutral-venue, knockout/90-minute and evidence-quality labels when they apply.
- Visual pass to dark navy carbon tokens, lime accent, 12px cards and 4px controls with consistent contrast.

## 2026-12-21 — Live freshness, bookmaker independence and rolling model record

### Added
- NBA CDN scoreboard/boxscore provider with failover next to ESPN and TheSportsDB, per-provider cadence, last-known-good fallback and freshness timestamps (`lib/live-data.ts`, `app/api/live/route.ts`).
- Live page freshness bar: IST clock, last successful update, last attempt, provider data time, last content change, and explicit Refresh feedback (`components/LiveBoard.tsx`).
- Model Watchlist and stronger recommendation filters (`lib/opportunities.ts`, `lib/decision.ts`, `components/LiveBoard.tsx`).
- Persistent Overview picks and grading (`lib/overview-picks.ts`, `app/api/overview-picks/route.ts`, `migrations/0008_overview_picks.sql`).
- Rolling model tracking on `/record` (`lib/model-tracking.ts`, `app/api/model-tracking/route.ts`).

### Changed
- Live board polls every 2.5 s; live server/proxy caches hold responses for 1 s; forced Refresh bypasses caches end to end.
- Bookmaker odds removed from model training and prediction generation; learning no longer fits a market-blend weight (`lib/learn.ts`, `lib/learn.test.ts`, `lib/football.ts`, `lib/basketball.ts`, `lib/model-settings.ts`).
- Proxy serves expired API entries stale immediately with a background refresh and keeps `_cb` poll keys on one cache entry (`cloudflare/pages-proxy/_worker.js`).
- `migrations/0008_overview_picks.sql` must be applied to D1 before deploying the Overview pick persistence.

## 2026-12-21 — Faster live refresh and lighter board payloads

### Changed
- `/live` now polls every 5 s with non-overlapping requests; the live server cache and Pages-proxy edge cache hold responses for 4 s (`components/LiveBoard.tsx`, `lib/fetch-board.ts`, `lib/live-data.ts`, `app/api/live/route.ts`, `cloudflare/pages-proxy/_worker.js`).
- Overview board responses drop duplicate finished-game data and unused fields, and probability fields are rounded; the auto-refresh workflow can deploy the Pages proxy when `CLOUDFLARE_PAGES_API_TOKEN` is configured.

### Notes
- Stake.com was evaluated and not integrated: it has no documented public API, its robots rules disallow live sportsbook pages, and automated requests receive a Cloudflare challenge (403). ESPN, TheSportsDB and OpenLigaDB remain the live sources.

## 2026-12-19 — Complete live intelligence upgrade

### Added
- Multi-provider live data layer (`lib/live-data.ts`): ESPN primary, TheSportsDB secondary (football and NBA), OpenLigaDB secondary (Bundesliga); team-name normalization, duplicate removal, conflict resolution, freshness checks (180 s stale window), stale-source failover, provider diagnostics and 20 s response cache.
- Football in-play engine (`lib/live-football.ts`): dynamic Poisson win/draw/win, next goal, another goal, BTTS, over/under, expected final score, most likely scorelines, shot-quality proxy, momentum, red-card and game-state adjustments, confidence and drivers.
- Basketball in-play engine (`lib/live-basketball.ts`): pace- and efficiency-adjusted win probability, projected final score/total/margin, margin bins, overtime and blowout risk, comeback probability, next-score probabilities, period projection, play-by-play momentum and efficiency stats.
- Rotation-aware player projections (`lib/live-player-projections.ts`): starter/bench minutes, foul trouble, score script/blowout, inactive-teammate redistribution, Bayesian live rate updates, correlated Monte Carlo distributions for points, rebounds, assists and PRA, 80% intervals, over/under probabilities and explanations.
- Live UI (`/live`): win-probability trend, momentum, live stat comparisons, key events, player projection cards with lines and explanations, source/provider status and conflict details.
- Historical validation (`scripts/fetch_live_validation.py`, `data/live_validation.json`, `lib/live-validation.test.ts`) and report `docs/LIVE_INTELLIGENCE_REPORT.md`.

### Changed
- `/api/live` now returns the upgraded board with prediction, player projections and provider diagnostics; live refresh polls every 30 seconds.

## 2026-12-19 — Betting intelligence upgrade

### Added
- Odds math (`lib/odds.ts`): power-method no-vig probabilities, expected value, quarter-Kelly stake with 5% cap, closing line value, probability uncertainty.
- Shared decision layer (`lib/decision.ts`): BET / LEAN / NO BET rules using price, EV, edge over uncertainty, market reliability and data quality.
- Multi-book best price, opening and closing odds snapshots from ESPN (`lib/espn.ts`).
- Today dashboard: ranked opportunities, "No bet and why", upcoming opportunities, ledger performance and data/model status.
- Actual bet tracker: `/bets` page, `/api/bets` CRUD, D1 table `actual_bets` (`migrations/0003_bets.sql`), stats for profit, ROI, win rate, drawdown and CLV.
- Closing-odds capture during ledger settlement.
- Walk-forward validation script (`scripts/validate_upgrades.py`) and report (`docs/UPGRADE_REPORT.md`).

### Changed
- Football 1X2 fair probabilities are anchored to no-vig market odds; goals markets use a walk-forward Platt calibration.
- Basketball prop probabilities include a per-stat Platt calibration; usage-gap lift is confidence-shrunk and capped at ±18%, and flagged as not validated.
- Basketball team markets use no-vig fair probabilities and best available price across books.
- ESPN cache tracks last-good timestamps and reports stale fallback.

### Notes
- Basketball team markets remain untested out of sample and therefore never receive a BET decision.
