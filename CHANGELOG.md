# Changelog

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
