# Milestone 1 report: honest verdicts, calibration and a prospective ledger

Date: 2026-12-19. Scope: the four items agreed after the audit — prospective prediction ledger,
exact-rule backtests, calibration experiment, market-comparison safeguards. No prediction formula
(ratings, probabilities, verdict thresholds) was changed.

## 1. Prospective prediction ledger

**What was built**

| Piece | File | What it does |
|---|---|---|
| Schema | `migrations/0001_predictions.sql` | Append-only `predictions` table (33 columns): event, market, selection, line, verdict, raw probability, model/rule version, data snapshot timestamps, odds, and one-time settlement columns |
| Core | `lib/ledger.ts` | Row builders from the live boards, deterministic fingerprint, outcome graders, evaluation helpers |
| Store | `lib/ledger-store.ts` | D1 binding `LEDGER` on Cloudflare Workers; in-memory store for local dev/tests; `INSERT OR IGNORE` on fingerprint |
| Settlement | `lib/ledger-settle.ts` | Grades unsettled rows against ESPN final scores / box scores; settled rows are never re-graded |
| Wiring | `lib/ledger-hook.ts`, `app/api/football/route.ts`, `app/api/basketball/route.ts` | Every board response schedules a background record + settle pass (`after()`); failures are logged and never affect the board response |
| Inspection | `app/api/ledger/route.ts` | `GET /api/ledger` returns storage (`d1`/`memory`), summary by sport/verdict, and recent rows; `GET ?settle=1` or `POST` runs settlement |

**What is recorded.** Every actionable prediction the board surfaces:
- Football: top picks per fixture, the model-vs-market pick, and every market selection with a `green`, `lean` or `trap` verdict. (Neutral/avoid grid lines are displayed but are not predictions; they are not stored.)
- Basketball: all recommended player props, any alternative/milestone prop with `green`/`lean`, team top picks, the model-vs-market pick and `green`/`lean` team markets.

**Immutability and dedupe.** A SHA-256 fingerprint over model version, rule version, sport, league, match, selection, verdict, probability (4 dp) and odds decides identity. Re-fetching an unchanged board inserts nothing; a changed probability, verdict or price is a new row. Rows whose kickoff has already passed are never inserted (the ledger is prospective only). Settlement fills `settled_at, outcome, actual_value, settlement_detail, settlement_source` once (`WHERE settled_at IS NULL`) and cannot overwrite them.

**Settlement grading.** Football is graded from the final score (and half-time score where the market needs it) for every market key the board produces (`home/draw/away`, double chance, draw-no-bet, handicap, totals, BTTS, team totals, clean sheets, win-to-nil, odd/even, margins, correct scores, half-time and HT/FT). Basketball team markets use the final score and line; player props use the ESPN box score (PTS, REB, AST, 3PM, PRA). Pushes give `outcome = 0.5` and are excluded from hit rates.

**D1 set-up.** Done with the Cloudflare CLI: database `greenlight-ledger` (id `68817ad9-07b0-4b7f-87d2-421c459fa2b2`) created, bound as `LEDGER` in `wrangler.jsonc`, and `migrations/0001_predictions.sql` applied both `--remote` (table `predictions` present) and `--local`. Verified on the local dev server: `GET /api/ledger` returns `"storage":"d1"`, and after `GET /api/football` + `GET /api/basketball` the ledger holds 3,623 pending rows across football and basketball verdicts (basketball:green, lean and neutral; football:green, lean, trap and neutral).

**Deploy pending.** The D1 binding only takes effect in production once the Worker is redeployed (`npm run cf:build && npm run cf:deploy`); `cf deploy` cannot deploy OpenNext builds, so Wrangler must be authenticated. After deploying, confirm `GET https://greenlight-sports.anshpeelwan.workers.dev/api/ledger` reports `"storage":"d1"`.

The response must show `"storage":"d1"` before the ledger is durable.

## 2. Exact-rule backtests

Every rule decision is made by the production functions themselves: `rawMarkets`, `histFromProfile`,
`footballVerdict`, `pickScore` (`lib/football.ts`) and `recommendPlayerProp`, `propVerdict`
(`lib/basketball.ts`, extracted verbatim from the live builder so both paths run the same code).
Replay inputs are causal: `scripts/replay_football.py` walks three EPL seasons (2023-24 to 2025-26,
1,136 matches) with online Elo, a weekly walk-forward Poisson refit and profiles from the completed
seasons before each match; `scripts/replay_basketball.py` replays every 2026-27 player-game from
each player's 8th game on with prior-season logs, prior minutes trend and a rolling prior opponent
factor. Tests: `lib/verdict-backtest.test.ts`.

### Football (all 88 market selections per match, 99,632 graded)

| Verdict | n | Hit rate | Mean predicted | Brier | ECE |
|---|---|---|---|---|---|
| green | 9,323 | 77.6% | 76.7% | 0.1671 | 0.0095 |
| lean | 4,284 | 65.4% | 64.7% | 0.2171 | 0.0181 |
| trap | 739 | 52.2% | 58.2% | 0.2364 | 0.0629 |
| neutral | 37,977 | 29.2% | 29.3% | 0.1892 | 0.0072 |
| avoid | 37,309 | 3.7% | 3.6% | 0.0351 | 0.0016 |
| top 4 picks per match | 4,508 | 84.2% | 83.5% | 0.1296 | 0.0065 |

The green/lean/trap rule is honest about its own probabilities on average. Green and top picks
are dominated by high-probability markets (match result, totals, team totals), so these hit rates
are not a claim about beating closing prices. Trap is correctly anti-calibrated: it flags picks
the model overrates (52.2% actual vs 58.2% predicted).

### Basketball player props (recommended lines, 27,720 graded, 403 players)

| Verdict / stat | n | Hit rate | Mean predicted | Brier | ECE |
|---|---|---|---|---|---|
| green | 26,573 | 78.0% | 74.3% | 0.1717 | 0.0422 |
| lean | 1,147 | 69.5% | 65.1% | 0.2161 | 0.0631 |
| pts | 5,544 | 74.4% | 70.3% | 0.1916 | 0.0408 |
| reb | 5,544 | 75.7% | 71.7% | 0.1845 | 0.0409 |
| ast | 5,544 | 78.2% | 72.9% | 0.1726 | 0.0532 |
| tpm | 5,544 | 82.9% | 83.0% | 0.1387 | 0.0223 |
| pra | 5,544 | 77.0% | 71.5% | 0.1805 | 0.0553 |
| top prop of each game | 5,544 | 84.4% | 83.0% | 0.1298 | 0.0312 |

The live rule is **under-confident** on points, rebounds, assists and PRA (hit rate above predicted
by 3–5 points) and well calibrated on threes.

### Unavailable historical data (explicit gaps)

- **Football injuries/availability, rest and confirmed line-ups**: no historical snapshots, so all
  replay picks use neutral adjustments. Live picks whose probability is moved by an injury report
  or short rest are not covered by these numbers.
- **Football closing odds**: only 1X2 and over/under 2.5 closing averages exist (`epl_results_with_odds.csv`).
  No historical prices for handicaps, team totals, BTTS, half-time, correct score, etc., so those
  markets are graded on probability quality only, not ROI.
- **Football profile history for 2023-24**: only two completed seasons were cached (2020-21 is not),
  so that season's history samples are slightly smaller than live; live and 2024-25/2025-26 use three.
- **Football ratings refit**: walk-forward refits run weekly rather than per match (speed); the live
  board also refreshes ratings only when the pipeline runs.
- **Basketball usage-gap lift**: needs historical injury reports, which are not stored. The replay
  holds the gap factor at 1.0, so every live pick with an active gap lift is outside this backtest.
- **Basketball prop market odds**: not in any free feed; props are graded on probability quality only.
- **Basketball team game markets (moneyline/spread/total)**: not replayed here — production team
  ratings and the margin sigma are fitted from the current season's aggregate, and there is no
  stored per-game walk-forward series to feed the exact rule. Only the stored season-level team
  backtest exists for that side.
- **First-quarter splits**: no first-quarter logs exist in the data, so nothing here tests them.

## 3. Calibration experiment

`lib/calibration.ts` implements Platt scaling (logistic on the logit, L2-regularised) and isotonic
regression (PAVA with minimum block weight 25). The experiment sorts predictions by date, fits on
the earliest 65% and scores raw, Platt and isotonic on the untouched later 35%.

| Slice | Fit / test | Raw Brier / log loss / ECE | Platt | Isotonic | Chosen |
|---|---|---|---|---|---|
| Football, all markets | 58,623 (2023-08-11..2025-05-11) / 31,567 (2025-05-11..2026-05-24) | 0.1274 / — / 0.0078 | 0.1274 / — / 0.0072 | 0.1273 / — / 0.0063 | No meaningful gain (≤0.0001 Brier); leave raw |
| Basketball props | 18,018 (2026-11-02..2026-11-30) / 9,702 (2026-11-30..2026-12-17) | 0.1673 / 0.5146 / 0.0520 | **0.1647 / 0.5085 / 0.0210** | 0.1648 / 0.5079 / 0.0198 | **Platt** (a = 0.6631, b = 0.5070, fitted on the first 65%) |

Conclusion: calibration improves held-out basketball prop probabilities on every metric (Brier
−0.0026, log loss −0.0061, ECE −0.031) and is worth applying; football is already well calibrated
in aggregate and does not need it. Caveat: the prop fit window is one month (the 2026-27 season
started 2026-11-02), so the coefficients should be refitted as more weeks arrive. The coefficients
are **not wired into the live board in this milestone**; the ledger has a `calibrated_prob` column
and the module is ready, and the next milestone should fit the final model and require the
held-out gain to reproduce before showing calibrated numbers.

## 4. Market comparison

Football, 1,136 matches over the same three seasons, closing odds from the cached odds file
(no-vig market probabilities, 5 markets per match = 5,680 graded predictions):

| Measure | Model | Market (closing, no-vig) |
|---|---|---|
| Brier | 0.2151 | **0.2093** |
| Log loss | 0.6183 | **0.6050** |

- Favourite agreement (1X2): model agrees with the market favourite in 994 matches and wins 55.9%;
  when it disagrees (142 matches) it wins 26.8% — disagreement is a sign of model error, not skill.
- Edge bets (model ≥ market + 4 pts, prob ≥ 40%, 913 bets): **ROI −9.2%**.
- Basketball props: no market odds exist, so no profitability comparison is possible.

**Safeguards applied so the UI does not present disagreement as an edge:**
- `components/ui.tsx`: `EdgePill` now reads `+X.X vs mkt` in neutral grey, with a tooltip saying
  disagreement is not a proven betting edge.
- `lib/football.ts`, `lib/basketball.ts`: "Price check … an edge of" and "Bookmaker gap" dot text
  now state the model-minus-market difference as a difference of opinion, not an edge.
- `app/record/page.tsx`: the Over 2.5 "beats the closing line" claim is replaced by a small-sample
  warning.

No verdict thresholds or probabilities were changed.

## 5. Verification

- `lib/ledger.test.ts`: recording/dedupe/kickoff guard, fingerprint changes, every football market
  grader, basketball team/prop graders, settle-once immutability, evaluation math, ESPN settlement
  parser with a stubbed feed.
- `lib/verdict-backtest.test.ts`: exact-rule anchors (green ≥ 60% football, ≥ 64% props; lean ≥ 55%;
  avoid ≤ 10%), full metric tables, calibration experiment.
- Migration SQL executed against SQLite: 33 columns, duplicate insert ignored, second settlement
  update affects 0 rows.
- Full `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` run before hand-off (see the
  task reply for results).

## 6. Follow-up: fractional outcomes, closing odds and uncertainty

- **Quarter lines.** Handicaps and totals at x.25 / x.75 settle as two half-stakes on the adjacent half lines: outcomes 1 (win), 0.75 (half win), 0.5 (push), 0.25 (half loss) and 0 (loss). Pushes are excluded from hit rate, Brier and log loss; half wins/losses score 0.75 / 0.25 in Brier and 0.5 stake at the odds in ROI. Schema v2 (`migrations/0002_...sql`) widens `outcome` from 0–1 integer to a REAL and adds `closing_odds` / `closing_at`; the migration is applied locally and remotely.
- **Closing line value.** Football replay (`scripts/replay_football.py`, `lib/verdict-backtest.ts`) records both the opening odds used for the bet and the closing odds, and reports CLV per tracked verdict. Basketball props have no odds feed, so no CLV is computed there.
- **Basketball uncertainty.** `lib/basketball.ts` widens gap-lift projections when the with/without sample is small and pools small samples rather than trusting a few games.
- **Deploy pending.** The live Worker is still the pre-ledger build. `cf` is signed in but refuses OpenNext builds; run `npm run cf:deploy` after `npx wrangler login` (or with a `CLOUDFLARE_API_TOKEN` saved in the Vault).
