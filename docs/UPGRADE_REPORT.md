# Betting intelligence upgrade report

Date: 2026-12-19. Reproduce all numbers with `python3 scripts/validate_upgrades.py`.

## What changed and why

| Area | Change | Evidence |
| --- | --- | --- |
| Football 1X2 | Anchor calibrated probability to power-method no-vig market fair odds (blend weight 1.0 chosen on 2023-24 + 2024-25) | Model log loss 0.6000 vs market 0.5906 on held-out 2025-26 (379 matches) |
| Football goals | Platt calibration for over/under 2.5 without a price (a=0.30, b=0.40) | Held-out log loss 0.7030 → 0.6933 |
| Basketball props | Per-stat Platt calibration fitted on walk-forward backtest bins | Pooled log loss 0.3679 → 0.3641 across 87,397 player-games (in-sample to bins) |
| Usage gap | Lift shrunk by sample confidence and capped at ±18%; flagged `gap-unvalidated` | No historical injury reports in replay, so it is excluded from BET decisions |
| Team basketball markets | No-vig fair probability and best available price across books | No team-market replay exists, so the market is marked `untested` and never gets a BET |
| Odds & value | Best price across books, opening/closing snapshots, EV, edge over uncertainty, quarter-Kelly with 5% cap | Covered by `lib/odds.test.ts` and `lib/decision.test.ts` |
| Bet tracker | Manual bet log with settlement, ROI, drawdown and CLV | Covered by `lib/bets.test.ts` |

## Decision rules

A selection is `BET` only when all of these hold: a real price exists, expected value at the best price is at least +2.5%, the edge over the implied probability exceeds half the estimation uncertainty, the market has validated or weak historical support, data quality is at least 50%, and there is no hard flag (untested market, unvalidated gap lift, missing ratings). A smaller positive edge is `LEAN`. Everything else is `NO BET` with the reason shown on the Today tab.

## Limitations

- Basketball team markets and football handicap/derived markets have no out-of-sample record in the bundled data; they will not produce a `BET` until a backtest is added.
- The basketball Platt parameters are fitted to the existing walk-forward bins, not to a separate held-out slice of raw player-games.
- The usage-gap model cannot be validated from the current replay data and is deliberately not priced into value.
