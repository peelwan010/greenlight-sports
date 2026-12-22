# Quantitative Intelligence 2.0 — design proposal

This document records the analytical framework GreenLight uses for football and basketball. It is a description of the method and its limits, not a guarantee of future results.

## Goals

- Keep football and basketball as separate analytical pipelines with shared math and recommendation rules.
- Compare an independent forecast with the market without feeding market prices into the model.
- Make every recommendation checkable: price freshness, data quality, uncertainty, historical reliability and plain-language reasoning.
- Never present an in-play or finished match as a pre-match forecast, and never turn an untested model into a "best bet".

## Shared framework

1. **Forecast.** Team ratings and recent scoring rates produce an independent match forecast (football: Poisson goal model with availability, rest and line-up adjustments; basketball: team rating/pace/efficiency model with player-level projections).
2. **Calibration.** Football match-result probabilities are compared against no-vig market fair probabilities; goals markets and basketball player props use walk-forward or per-stat Platt calibration. Calibration parameters are learned from historical data only.
3. **Market comparison.** Where a bookmaker price exists, parse decimal/American odds, remove the bookmaker margin (power method) and compute implied probability, expected value, edge and uncertainty. Missing prices are reported as missing, not guessed.
4. **Decision rules.** `lib/decision.ts` applies shared qualification rules:
   - **Strong opportunity**: fresh price, usable data quality, validated market reliability, positive EV above threshold, and edge above half the estimation uncertainty.
   - **Potential opportunity**: meets the qualifier with a smaller margin; shown as an opportunity, not a certainty.
   - **Watchlist / No bet**: fails one or more checks, or has no verified price. Unpriced views are analysis only.
5. **Historical evidence.** Each market carries a hit-rate sample (`n`), consistency and season breakdown where available. Small samples are labelled thin; untested markets carry an explicit flag.
6. **Explanation.** Every card and opportunity shows the model estimate, market-implied chance where a price exists, the main drivers, and the main risks.

## Football coverage

Fixtures are discovered from ESPN's public scoreboard for the eight model-backed leagues plus registered cup, continental and international competitions in `lib/competitions.ts`. New competitions enter through that registry; fixtures are not hard-coded, and every provider-backed competition uses the existing prediction engine rather than requiring its own model:

- **Domestic cups** reuse their country's top-flight model and history profile (for example FA Cup and Carabao Cup use `eng.1`).
- **Continental, international and qualifier competitions** use the pooled eight-league model (average goal rate, home advantage and draw correlation, with combined historical buckets).
- **Team ratings** are matched across competitions by ESPN team identity first, then by normalized name, so clubs keep their domestic ratings in European or cup matches. Teams with no stored history use an explicit fallback rating (Elo 1500, average attack and defence) and are labelled medium or low evidence instead of being given a fake history.
- **Venue and tie context:** ESPN's neutral-venue flag removes home advantage; knockout, two-leg and aggregate notes are displayed as context for a 90-minute forecast only. No unsupported aggregate or extra-time adjustment is applied.
- Competitions with no provider feed (for example `por.taca_de_portugal`) remain unavailable rather than being shown with invented fixtures.

## Refresh and freshness

- Manual Refresh bypasses the provider cache and fetches fresh provider responses.
- Automatic polling uses short-lived caches so pages stay responsive.
- A provider failure keeps the last good data and reports the refresh as partial or failed. Failed requests never advance the last successful update timestamp.
- In-play and finished matches are excluded from pre-match recommendations.

## Card presentation

Collapsed match cards show GreenLight's top qualifying market (selection, market and estimated chance) using the same decision engine as the opportunities list. When nothing qualifies, the card says "No qualifying opportunity". Bookmaker odds appear only in the expanded view, alongside decimal prices, the best available price and provider comparison when available.

## PropLine NBA player markets

GreenLight can attach genuine NBA player-prop bookmaker quotes from PropLine (free plan, no payment card) to its independent player projections:

- The server calls one bulk NBA odds endpoint for points, rebounds, assists, threes and PRA. The key is read from the server-side `PROPLINE_API_KEY` environment variable (store it in Vault for deployment); it is never placed in client code or committed to the repository.
- Responses are cached for 120 seconds, concurrent requests are deduplicated, requests time out after 12 seconds, failures back off for 30 seconds, and a daily request guard stops at 900 (a safety margin below the free 1,000/day limit). The last good snapshot is kept when a request fails.
- The daily guard is a shared, atomic counter in the existing D1 `LEDGER` database (`provider_quota` table, `migrations/0009_provider_quota.sql`): one single-statement upsert per actual provider fetch, so separate Worker instances and simultaneous requests cannot overshoot the limit, and a restart does not reset the count. Caching and in-flight deduplication mean at most one write per 120 seconds. If the D1 binding or migration is unavailable (tests, plain Node, or an unmigrated database), the code falls back to a per-process counter and reports `"process"` from `proplineQuotaScope()`; that fallback does **not** guarantee a global daily limit.
- Apply `migrations/0009_provider_quota.sql` to the remote D1 database before deploying (`npx wrangler d1 migrations apply greenlight-ledger --remote`).
- Only complete exact Over/Under lines with a matched event/team and player are kept; milestone markets, suspended markets, mismatched points and quotes older than 10 minutes are rejected. Prices are converted from the provider's American format to decimal.
- A verified market must match player, event/game, stat, side and exact line before it can be shown as a bookmaker price or used by the recommendation engine. Unmatched projections remain labelled **Projection only** and cannot become actionable picks.
- If no server key is configured or the provider is unavailable, GreenLight keeps working with projections only and reports market data as unavailable.

## Evaluation and limits

The project validates changes with walk-forward replay (`scripts/replay_football.py`, `scripts/replay_basketball.py`, `scripts/validate_upgrades.py`) and unit tests. Results are measured out of sample before a change is adopted. Limitations:

- Sports outcomes are noisy; a positive model edge does not guarantee a win.
- Historical tests can overstate future accuracy if data or market conditions change.
- Basketball team markets remain untested out of sample and therefore do not qualify as recommendations.
- Availability, line-up and rest estimates are approximations based on published flags and schedules.
