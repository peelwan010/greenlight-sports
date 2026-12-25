# Scheduled jobs, polls and D1 writes

Inventory of everything that runs on a timer or talks to a provider, with the
pre/post-step-2 numbers. Free tiers only: Cloudflare Workers/D1 and GitHub Actions.

## Inventory

| # | Job / poll | Trigger & frequency | API calls | D1 writes |
|---|---|---|---|---|
| 1 | `.github/workflows/auto-refresh.yml` — data pipeline (`pipeline/build.py`) | schedule `*/15 * * * *` (96/day) + push + manual | football: openfootball GitHub JSON season files (cached in `pipeline/.cache`); basketball: ESPN scoreboards/schedules + NBA stats endpoints | none (commits JSON to the repo) |
| 2 | `auto-refresh.yml` — settle (`POST /api/ledger`) | same 15-min schedule | provider result fetches only for pending predictions older than 2h | `predictions` UPDATE only for finished, unsettled rows; 1 quota row per reserve/refund when rows settle |
| 3 | `auto-refresh.yml` — build + deploy | after a data change on the 15-min run | Cloudflare deploy (Workers Builds) | migration guard estimates pending migration writes before `wrangler d1 migrations apply` |
| 4 | `.github/workflows/learn.yml` — settle + learn (`POST /api/ledger`, `POST /api/learn`) | schedule `17 6 * * *` (1/day) + manual | none directly (result fetches inside settle) | experiments + model settings rows when a challenger is evaluated/promoted |
| 5 | Client `/api/live` poll (`LiveBoard.tsx`) | every 2.5 s while a live page is open (10s route cache) | Worker fans out to 8 providers per live-data refresh: ESPN football leagues, OpenLigaDB, TheSportsDB x2, ESPN NBA, NBA CDN, ESPN MLB, ESPN Tennis; ESPN JSON cached 20s, breaker after 3 failures, per-provider backoff on errors | `feed_snapshots` upsert per fetched URL (throttled to 60s/URL) |
| 6 | Client board polls (`OverviewTabs`, `DashboardTabs`, `SportBoardView`, day tabs) | overview/dashboard 20s; board pages 45s; `/api/football`, `/api/basketball`, `/api/sports/[sport]`, `/api/days` | ESPN schedule/odds/propline fetches behind the boards (ESPN JSON cached 20s, odds cached) | `day_fixtures` archive upsert per board build; `predictions` INSERT OR IGNORE per board; `player_closing_lines` upsert per closing capture; `provider_quota` reserve/refund for new predictions |
| 7 | `/api/auth/login` | on user sign-in | none | login attempt counters + `provider_quota` for the auth allowance |

## What changed in step 2

- **Skip idle work**: `refresh-gate.mjs` reads the public overview once per scheduled run and sets `refresh=false` when no match is live, starts within 2h or finished within 3h; pipeline and settle are skipped then. `auto-refresh` now caches `pipeline/.cache` across runs. Live provider polling uses `quietIntervalMs` (10–60 min) when nothing is live or near kickoff, `idleIntervalMs` near kickoff (90 min before to 30 min after), `liveIntervalMs` only while matches are live.
- **Write only on change**: `day_fixtures` rows are compared with the stored row before upserting; `predictions` fingerprints are looked up before reserving quota or inserting; `feed_snapshots` skip identical payloads; `player_closing_lines` skip unchanged lines/odds.
- **Settle only finished, unsettled matches**: settle queries only `settled_at IS NULL` rows past the 2h cutoff and updates with `AND settled_at IS NULL`.
- **Retrain gate**: `runLearning` needs at least 20 new graded results since the last experiment; promotion still requires beating the champion on the chronological holdout (`lib/learn.ts`).
- **Cache + backoff + warnings**: 10–15s Worker route cache on football, basketball, `/api/sports/[sport]`, `/api/days`; ESPN breaker/backoff retained; `lib/daily-budget.ts` logs a once-per-day warning when a provider or D1 write allowance crosses 70%.

## Before / after

Measured D1 row writes (Cloudflare GraphQL `d1AnalyticsAdaptiveGroups`, 2026-12-25, before this step deployed):
11:00 UTC 1,415; 12:00 UTC 84; 13:00 UTC 35; 14:00 UTC 0. The 10:00 spike (145,415) was the one-off migration 0015 index build (now guarded).

Per-refresh expectation:

| Path | Before | After |
|---|---|---|
| Football/basketball board build while unchanged | ~15–60 `day_fixtures` writes + 2 quota writes (debit+refund) per board read | 0 writes (reads only) |
| ESPN snapshot per URL | 1 write/min while fetched (~60/hr, 1,440/day) | 0 writes when payload unchanged |
| Idle live polling (no match live) | ESPN football 300 calls/hr, NBA CDN 240/hr, OpenLigaDB 120/hr, MLB 60/hr, Tennis 40/hr | quiet cadence: 6/hr ESPN/NBA, 3/hr OpenLigaDB, 4/hr MLB, 3/hr Tennis; 0 extra calls on the client page |
| Scheduled pipeline + settle | 96 pipeline runs + 96 settle posts/day | only when matches are live or within 3h past / 2h ahead (push/manual always run) |
| Learn | daily retrain attempt | skipped until >= 20 new graded results; challenger kept only if it beats champion on holdout |

After-deploy measurement is recorded in `CHANGELOG.md`.
