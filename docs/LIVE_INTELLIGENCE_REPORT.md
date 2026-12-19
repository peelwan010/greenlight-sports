# Live Intelligence Upgrade — Methodology, Providers and Validation

The Live page (`/live`, API `GET /api/live`) is an in-play prediction board for football and NBA. It combines a multi-provider live data layer, sport-specific in-play engines and rotation-aware player projections. Every probability is a model estimate, not a guarantee.

## 1. Live data layer (`lib/live-data.ts`)

### Providers
| Provider | Sports / coverage | Role | Verified in this environment |
| --- | --- | --- | --- |
| ESPN (`site.api.espn.com`) | Tracked football leagues + NBA; scoreboard, summary stats, key events, rosters, plays, box score | Primary (priority 1) | Yes — live matches and completed-game summaries fetched successfully |
| TheSportsDB (`livescore.php`) | Live football scores across mapped leagues; NBA live scores | Secondary (priority 3) | Yes — payload reachable and parsed |
| OpenLigaDB (`getmatchdata/bl1`) | Bundesliga live goals and score | Secondary (priority 2, `ger.1` only) | Yes — payload reachable and parsed |

Considered and rejected: NBA's official `cdn.nba.com` live JSON returned HTTP 403 from this cloud environment, so it is not integrated. Paid/authenticated providers were not added.

### Normalization and deduplication
- Team names are Unicode-normalized, lower-cased, punctuation-stripped, common club tokens removed (`FC`, `CF`, `SC`, `SV`, `AC`, `AFC`, …) and mapped to internal team keys for football and NBA.
- Matches are deduplicated within a provider by `sport:id`, then clustered across providers by league plus home/away team similarity (exact normalized name, containment, bounded Levenshtein distance, or token overlap).
- Provider records are normalized into one `NormalizedMatch` shape: score, clock/period/minute, progress, red cards, team stat maps, key events, NBA plays and player box rows.

### Freshness, conflict resolution and failover
- A source is **stale** when its provider timestamp is older than 180 s.
- Conflict resolution considers only fresh sources; stale sources are excluded whenever at least one fresh source exists. If every source is stale, the highest-priority source is retained.
- Higher priority wins score conflicts; clock/minute takes the maximum across fresh sources (lines only move forward); red-card counts take the maximum; missing stats/events/box score are filled from a higher-priority source when the primary lacks them.
- Every score, clock and red-card disagreement is recorded and shown in the UI under provider diagnostics and model breakdown.
- Provider failures are isolated (`Promise.allSettled`): if ESPN fails, TheSportsDB/OpenLigaDB records still populate the board. Results are cached in memory for 20 s; `?force=1` bypasses the cache.

## 2. Football in-play engine (`lib/live-football.ts`)

Inputs: pre-match expected goals from the stored Poisson attack/defence model, current score, minute, red cards, live team stats and key events.

1. **Live scoring rate:** pre-match goals/90 is blended with a live shot-quality proxy (`0.30 × shots on target + 0.06 × off-target shots + 0.03 × corners`) per minute, weighted by `minute / (minute + 25)` and capped to 25–250% of the prior rate. ESPN does not publish xG, so this is labelled a proxy, not xG.
2. **Game state:** trailing side ×1.14, leading side ×0.92; late two-goal leads push the chasing side up and leading side down.
3. **Red cards:** each red card multiplies that team's rate by 0.72 and the opponent's by 1.18 (compounding for multiple reds).
4. **Momentum:** exponentially decayed event impact (goals, reds, cards, substitutions) blended with live shot/target/possession share; rates adjust by ±7% at full momentum.
5. **Distribution:** independent Poisson remaining goals (0–9 per side) added to the current score gives 1X2, fair odds, expected final score/total, over 0.5–4.5, BTTS, next-goal (home/away/no goal), another-goal probability and top scorelines.
6. **Confidence and drivers:** completeness of stats/events plus elapsed time; drivers explain each major adjustment.

## 3. Basketball in-play engine (`lib/live-basketball.ts`)

Inputs: pre-match predicted points from stored team efficiency/pace ratings, score, period, clock, team stats, plays.

1. **Pace and efficiency:** live possessions come from `FGA + 0.44 × FTA + TOV − OREB`. Live scoring pace is a shrinkage blend of the pre-match rate and observed points/48, weighted `(elapsed − 8) / (elapsed + 30)` capped at 55%, with observed rates clamped to 78–125% of prior. Pace ratio is applied after 10 minutes and clamped to ±8%.
2. **Win probability and projections:** expected final margin uses remaining pace; a normal margin model with live variance gives win probability, projected final score/total/margin, nine margin bins (including overtime), blowout risk, overtime probability and comeback probability.
3. **Next score and period:** next-score split from live scoring rates plus momentum; average next-score value from live three-point share; expected points for the rest of the current period.
4. **Momentum:** scoring run over the last 4 minutes of game time and the last six scoring plays.
5. **Efficiency and pace:** FG%, 3P%, points per possession, rebounds, assists, turnovers, possessions and live pace.

## 4. Basketball player projections (`lib/live-player-projections.ts`)

For each active player in the ESPN box score (matched by ESPN athlete ID, then normalized name, to the 471-player prior dataset):

- **Prior rates:** exponentially weighted recent game logs blended with season averages; minutes and points/rebounds/assists per minute.
- **Rotation-aware minutes:** starter vs bench prior, shifted by actual live minutes; allocated against the team's remaining minutes budget (`5 × remaining minutes + expected OT`).
- **Foul trouble:** posterior foul rate from prior and live fouls; players with 4+ fouls have remaining minutes scaled down, and 6 fouls ends projection.
- **Score script:** large projected margins (≥12) late reduce starter minutes and slightly raise bench minutes.
- **Teammate availability:** inactive (`didNotPlay`) teammates shrink the active minutes pool, increasing active players' minutes and usage/rebound boosts (documented in explanations).
- **Live updating:** Bayesian shrinkage of per-minute rates toward the prior based on live box-score minutes; team pace factor applied.
- **Distribution:** 2,200 correlated Monte Carlo draws per player (correlations estimated from the player's own game logs, fallback constants; lognormal rate/gamma overdispersion; minute uncertainty) produce points, rebounds, assists and PRA projections, 80% intervals and over/under probabilities at the nearest half-point line.
- **Explanation and confidence:** every player shows role, minutes math, foul/blowout/teammate/pace adjustments and a data-confidence score.

## 5. Validation

### Historical live snapshots (`scripts/fetch_live_validation.py` → `data/live_validation.json`)
Completed ESPN games were reconstructed into live states:
- **NBA:** 20 games, 1,800 snapshots from scoring plays (period, clock, score); pre-match prior from closing DraftKings spread/total.
- **Football:** 24 games, 216 snapshots at 10-minute intervals with score reconstructed from goal events; pre-match expected goals derived from closing spread/total.

`lib/live-validation.test.ts` scores the live engines against the static pre-match baseline on the same snapshots.

| Sport | Snapshots | Live Brier | Baseline Brier | Live log loss | Baseline log loss |
| --- | --- | --- | --- | --- | --- |
| Basketball (win) | 1,800 / 20 games | 0.1574 | 0.2571 | 0.4713 | 0.7117 |
| Football (1X2) | 216 / 24 games | 0.3485 | 0.5719 | 0.5904 | 0.9510 |

Basketball by period (live vs baseline Brier): Q1 0.2613 vs 0.2598 (essentially tied, slightly behind), Q2 0.1983 vs 0.2515, Q3 0.1077 vs 0.2579, Q4 0.0633 vs 0.2593.

Football by phase (live vs baseline Brier): 10–30' 0.4737 vs 0.5719, 40–60' 0.3532 vs 0.5719, 70–86' 0.2186 vs 0.5719.

### What this validation covers — and what it does not
- It validates the **score/clock-driven core** of both in-play engines out of sample on real completed games.
- **Not validated historically:** live team-stat adjustments (shot-quality proxy, pace/efficiency blending, momentum from events/plays), because historical per-minute stat snapshots are not retained by the free feeds. Those components are covered by unit tests and model reasoning, not by backtested accuracy.
- **Player projections are not backtested** against historical prop lines or historical in-game box scores; the model is calibrated by construction (Bayesian shrinkage and empirical correlations) and inspected on a real ESPN box-score fixture, but its over/under hit rate is unknown. Treat O/U probabilities as model estimates.
- Football pre-match priors in validation come from closing market lines; live board priors come from the app's stored Poisson ratings. If a secondary provider's match cannot be matched to stored team ratings, the board falls back to league-average scoring and says so in the model breakdown.
- Free feeds can lag, omit stats for some matches, or rate-limit; the UI exposes source, age, completeness and conflicts rather than hiding gaps.

## 6. Commands and checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
python3 scripts/fetch_live_validation.py   # refreshes data/live_validation.json from ESPN
```

Automated tests cover: football and basketball in-play behavior, player projections (starters/bench, fouls, blowout, teammate availability, live-rate updates, determinism), real ESPN box-score fixture parsing and stored-player matching, team-name normalization, cross-provider merge/conflict/freshness/failover, and historical snapshot validation.
