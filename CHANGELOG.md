# Changelog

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
