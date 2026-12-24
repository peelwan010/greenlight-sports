# GreenLight Multi-Sport Expansion Report

Scope: MLB, NHL, NFL and tennis boards plus seasonal sport switches.

## What is implemented

- **Boards and routes:** `/baseball`, `/hockey`, `/nfl`, `/tennis` (`app/*/page.tsx`, `components/SportBoardView.tsx`) render team/match predictions, fair probabilities, pick recommendations, a simulation detail dropdown and refresh status using the same visual language as football and basketball.
- **Models:** `lib/sports/baseball.ts` (Poisson run scoring), `lib/sports/hockey.ts` (Poisson goals with overtime), `lib/sports/nfl.ts` (normal margin/total with home advantage), `lib/sports/tennis.ts` (serve-hold/tiebreak model with best-of-3 or best-of-5 set scoring). Each runs seeded Monte Carlo samples and evaluates picks independently of bookmaker odds.
- **Season controls:** `/settings/sports` toggles MLB, NHL and NFL between Auto, On and Off (`lib/sport-settings.ts`, `migrations/0010_sport_settings.sql`). MLB, NHL and NFL default to off and only fetch ESPN when enabled; tennis is always on. Disabled sports return an explicit disabled board so no provider request is made.
- **Overview integration:** `/api/overview` includes enabled extra sports (`tennis` always; MLB/NHL/NFL only when switched on). Disabled sports never appear and are never fetched.
- **API routes:** `/api/sports/[sport]` serves `mlb`, `nhl`, `nfl`, `tennis`; `/api/settings/sports` reads and updates switches.
- **No invented markets:** when a free feed has no bookmaker market for a sport or player, the board shows the model projection without odds rather than fabricating a price. For MLB/NHL/NFL/tennis the integrated free feeds do not publish bookmaker odds, so no odds are shown for these sports.

## Provider verification

All new sports use ESPN public JSON endpoints, verified live during this work with no API key or paid plan:

| Feed | Endpoint | Used for |
| --- | --- | --- |
| MLB scoreboard | `site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard` | Games, team form, odds when ESPN embeds them |
| MLB standings | `site.api.espn.com/apis/v2/sports/baseball/mlb/standings` | Team run-scoring / run-prevention ratings |
| NHL scoreboard / standings | `.../hockey/nhl/scoreboard`, `.../hockey/nhl/standings` | Games and team goal rates |
| NFL scoreboard / standings | `.../football/nfl/scoreboard`, `.../football/nfl/standings` | Games and team point rates |
| Tennis ATP/WTA scoreboard + rankings | `.../tennis/atp|wta/scoreboard`, `.../tennis/atp|wta/rankings` | Matches, player rankings and Elo inputs |

Requests are cached through the existing refresh layer, which sets cadence and last-known-good snapshots; the Free ESPN feeds require no key and stay within their normal public request volume.

## Walk-forward validation

Method: ratings for each season were built only from the **previous completed season's final standings**, then used to predict completed games in the following season. No in-season or future information was used. Code: `lib/sports/validation.ts`, runner: `scripts/backtest_sports.ts`.

Run:

```bash
npx esbuild scripts/backtest_sports.ts --bundle --platform=node --format=esm --outfile=/tmp/backtest_sports.mjs \
  && node /tmp/backtest_sports.mjs
```

### Moneyline (home win)

| Sample | Games | Skipped | Accuracy | Model Brier | Baseline Brier | Model log loss | Baseline log loss | Mean predicted vs observed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| MLB 2025 (ratings: 2024 final standings) | 146 | 0 | 51.4% | 0.2457 | 0.2462 | 0.6820 | 0.6855 | 55.1% vs 56.2% |
| NHL 2025-26 (ratings: 2024-25 final standings) | 135 | 0 | 60.0% | 0.2385 | 0.2499 | 0.6732 | 0.6929 | 55.8% vs 51.1% |
| NFL 2025 (ratings: 2024 final standings) | 198 | 0 | 59.1% | 0.2387 | 0.2496 | 0.6703 | 0.6923 | 54.2% vs 52.0% |

### Totals

| Sample | Games | MAE | RMSE | Bias (predicted - actual) |
| --- | ---: | ---: | ---: | ---: |
| MLB 2025 | 146 | 3.76 | 4.74 | -0.24 |
| NHL 2025-26 | 135 | 1.88 | 2.42 | 0.49 |
| NFL 2025 | 198 | 10.61 | 13.28 | -0.91 |

### Calibration bins (predicted vs observed home-win rate)

MLB 2025:

| Bin | Games | Predicted | Observed |
| --- | ---: | ---: | ---: |
| 20-40% | 22 | 33.7% | 54.5% |
| 40-60% | 73 | 51.4% | 53.4% |
| 60-80% | 47 | 68.5% | 57.4% |
| 80-100% | 4 | 82.9% | 100.0% |

NHL 2025-26:

| Bin | Games | Predicted | Observed |
| --- | ---: | ---: | ---: |
| 20-40% | 19 | 31.6% | 31.6% |
| 40-60% | 64 | 51.3% | 48.4% |
| 60-80% | 46 | 68.4% | 60.9% |
| 80-100% | 6 | 84.1% | 66.7% |

NFL 2025:

| Bin | Games | Predicted | Observed |
| --- | ---: | ---: | ---: |
| 20-40% | 31 | 34.4% | 35.5% |
| 40-60% | 94 | 50.0% | 46.8% |
| 60-80% | 71 | 67.4% | 64.8% |
| 80-100% | 2 | 82.7% | 100.0% |

Dates sampled — MLB: 2025-05-15 to 2025-09-20 weekly; NHL: 2025-10-08 to 2025-12-19 every 4 days; NFL: 2025-09-07 to 2025-12-21 weekly.

### Honest reading of the results

- All three models beat the constant home-win-rate baseline on Brier score and log loss, but the edge is small for MLB (0.2457 vs 0.2462) and modest for NHL/NFL.
- Predicted probabilities are overconfident in the 60-80% and 80-100% bins (predicted higher than observed), and MLB teams predicted at 20-40% won 54.5% of the sampled games. Calibration should be treated as preliminary; the sample is one partial season per league.
- No accuracy claim is made beyond these samples. Ratings use prior-season standings only, so in-season form is not captured.
- Tennis is **not** walk-forward validated: ESPN's free rankings endpoint ignores historical date parameters, so a point-in-time ranking snapshot could not be retrieved. `backtestTennis` is implemented and tested for when point-in-time rankings are available, and unranked players are skipped rather than assigned invented ratings.
- Player projections for these four sports are not generated: the integrated free feeds expose team-level results and rankings, not player prop markets or per-player prop lines. The board reports this explicitly instead of inventing lines.

## Verification

- `npm run -s typecheck` — exit 0
- `npm run -s lint` — exit 0
- `npx vitest run` — all test files pass; `lib/sports/models.test.ts` includes the new backtest/calibration tests
- `npm run -s build` — exit 0
- Browser checks at 390px and 1280px on `/`, `/tennis`, `/baseball`, `/hockey`, `/nfl`, `/settings/sports`.

## Remaining limitations

- Sport boards use ESPN team-level feeds only; live in-game updates depend on ESPN scoreboard state.
- No free bookmaker odds for MLB/NHL/NFL/tennis are integrated; only NBA player props (PropLine) and football odds (PropLine + ESPN) exist.
- Tennis rankings history is unavailable from the free endpoint, blocking point-in-time tennis calibration.
- Changes are in the working tree and not deployed.
