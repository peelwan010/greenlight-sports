# PLAN.md — Odds integrity, market benchmark, and NBA props ML

## Goal and users
Make GreenLight Sports' prediction ledger trustworthy for a beginner operator: every priced pick uses a real bookmaker quote, closing lines are attached when available, and model performance is reported honestly by sport and market. Build an NBA player-props ML challenger that trains in GitHub Actions, is tested on unseen games, and changes nothing unless it clearly beats the current model.

## Scope
In scope now (feature branch, no D1 writes, no migrations applied, no production deploy):
- Verified bookmaker odds and real closing lines on prediction rows; unverified model-only prop thresholds are never written as picks.
- Per-sport and per-market comparison against the no-vig market, including sample counts and an honest insufficient-data status.
- NBA props ML trainer, holdout evaluation, promotion gate, model versions and rollback.
- Tests, full checks, and a post-5:30 AM IST release/verification runbook.

Out of scope now:
- Applying migrations, writing D1, merging to main, deploying production (all reserved for after 5:30 AM IST on 27 Dec).
- Replacing the live model automatically; promotion requires a clear holdout win.

## Architecture
- Next.js/TypeScript app on Cloudflare Workers + D1 (`migrations/0018_odds_no_vig.sql` adds market no-vig columns).
- `lib/ledger.ts` maps only verified quotes into ledger rows; `lib/ledger-settle.ts` attaches matching `player_closing_lines` at settlement.
- `lib/accuracy-report.ts` computes Brier/log-loss scores for model and no-vig market per sport + market.
- Python 3 + numpy/pandas trainer (`pipeline/train_nba_props.py`) pulls free public historical player logs, uses rolling pre-game features, tests on an unseen held-out season, writes versioned artifacts and a promotion decision.
- GitHub Actions workflow `.github/workflows/ml-nba-props.yml` runs training on schedule/manual dispatch and uploads artifacts without deploying anything.
- Rollback: `models/nba-props/registry.json` points to the active model; `pipeline/rollback_nba_props.py` restores a prior version.

## Risks and assumptions
- Historical lines are not available in the free player-log feed; offline evaluation uses each player's pre-game rolling projection as a neutral threshold, never as a bookmaker pick. Real prices still come only from `player_closing_lines`/PropLine/ESPN.
- D1's daily write cap resets at 00:00 UTC (5:30 AM IST); release checks must confirm reset before migration/deploy.
- Historical rows without persisted no-vig probabilities cannot be backfilled honestly; the report marks them as unavailable rather than inventing values.
- The ML trainer runs silently and leaves the statistical model active unless the holdout gate passes.

## Phase 1: Odds integrity, honest benchmark, and silent ML challenger
Goal: all prep work is complete on a feature branch and verified locally without touching D1 or production.
- [x] Fix prop home/away mapping and attach verified bookmaker odds, bookmaker name, and market no-vig probability.
- [x] Exclude unverified/model-only prop thresholds from the prediction ledger.
- [x] Attach matched real player closing odds and closing no-vig probability during settlement.
- [x] Add no-vig market benchmark to the accuracy report with sport/market sample counts.
- [x] Add NBA props trainer, holdout gate, registry, rollback script, and GitHub Actions workflow.
- [x] Add TypeScript and Python regression tests; run tests, typecheck, lint, build, workflow YAML checks.
- [x] Commit on feature branch (not main) and schedule the 5:30 AM IST release gate.

Acceptance: all checks pass on the branch; verification output shows verified props carry real odds and closing lines, unverified thresholds are excluded, benchmark status is honest, and the ML workflow produces a holdout report without changing production.

## Phase 2: After 5:30 AM IST release gate
Goal: release safely once D1's daily write limit resets.
- [x] Confirm D1 write reset and healthy deploy/board status.
- [x] Merge the feature branch to main and apply migration `0018` safely.
- [x] Deploy Worker and Pages, verify live site, real board load, and a small real D1 write.
- [x] If any step fails, stop and roll back to the previous deployed commit.

Acceptance: live site loads current boards, real predictions write within budget, and closing/odds fields are stored without errors.
