import {
  LEDGER_SCHEMA_VERSION,
  addEvalStats,
  emptyEvalStats,
  sliceFromStats,
  type EvalStats,
  type MetricGroup,
  type MetricsSummary,
} from "./ledger";
import type { D1Like } from "./ledger-store";
import { excludeInvalidPredictionsSql } from "./prediction-flags";

export type AggregateGroupColumn = "sport" | "verdict" | "market_group" | "model_version";

/** One grouped slice of the prediction ledger, computed by SQLite without reading every row into the Worker. */
export interface LedgerAggregateGroup {
  sport: string;
  verdict: string;
  marketGroup: string;
  modelVersion: string;
  total: number;
  pending: number;
  pushes: number;
  calibratedCount: number;
  firstPredictedAt: string | null;
  lastPredictedAt: string | null;
  raw: EvalStats;
  calibrated: EvalStats;
}

const EPS = "0.000001";

/**
 * Single aggregate query over the whole predictions table. The expressions mirror
 * `evaluateRows` (clip, push/half-win/half-loss labels, stakeReturn, CLV) so the
 * summary covers every ledger row instead of a newest-rows sample.
 */
export function buildAggregateSql(groupColumns: AggregateGroupColumn[]): string {
  if (!groupColumns.length) throw new Error("groupColumns must not be empty");
  const select: string[] = [
    ...groupColumns,
    "COUNT(*) AS total",
    "SUM(CASE WHEN outcome IS NULL THEN 1 ELSE 0 END) AS pending",
    "SUM(_push) AS pushes",
    "SUM(_has_cal) AS calibrated_count",
    "MIN(predicted_at) AS first_predicted_at",
    "MAX(predicted_at) AS last_predicted_at",
  ];
  for (const [prefix, p] of [
    ["raw", "_p_raw"],
    ["cal", "_p_cal"],
  ] as const) {
    select.push(
      `SUM(CASE WHEN _d = 1 THEN 1 ELSE 0 END) AS ${prefix}_n`,
      `SUM(CASE WHEN _d = 1 THEN outcome ELSE 0 END) AS ${prefix}_hits`,
      `SUM(CASE WHEN _d = 1 AND outcome >= 0.625 AND outcome < 0.875 THEN 1 ELSE 0 END) AS ${prefix}_half_wins`,
      `SUM(CASE WHEN _d = 1 AND outcome > 0.125 AND outcome <= 0.375 THEN 1 ELSE 0 END) AS ${prefix}_half_losses`,
      `SUM(CASE WHEN _d = 1 THEN ${p} ELSE 0 END) AS ${prefix}_sum_p`,
      `SUM(CASE WHEN _d = 1 THEN (${p} - outcome) * (${p} - outcome) ELSE 0 END) AS ${prefix}_brier`,
      `SUM(CASE WHEN _d = 1 THEN -(outcome * ln(${p}) + (1 - outcome) * ln(1 - ${p})) ELSE 0 END) AS ${prefix}_log_loss`,
      `SUM(CASE WHEN _d = 1 AND _priced = 1 THEN 1 ELSE 0 END) AS ${prefix}_stake`,
      `SUM(CASE WHEN _d = 1 AND _priced = 1 THEN CASE WHEN outcome >= 0.5 THEN 1 + (outcome - 0.5) * 2 * (odds_decimal - 1) ELSE outcome * 2 END ELSE 0 END) AS ${prefix}_returned`,
      `SUM(CASE WHEN _d = 1 AND _priced = 1 AND _closing IS NOT NULL THEN 1 ELSE 0 END) AS ${prefix}_closing_n`,
      `SUM(CASE WHEN _d = 1 AND _priced = 1 AND _closing IS NOT NULL THEN _closing - 1.0 / odds_decimal ELSE 0 END) AS ${prefix}_clv_sum`,
      `SUM(CASE WHEN _d = 1 AND _priced = 1 AND _closing IS NOT NULL AND 1.0 / odds_decimal < _closing THEN 1 ELSE 0 END) AS ${prefix}_beat_close`,
    );
    for (let k = 0; k < 10; k++) {
      const inBin = `_d = 1 AND CAST(${p} * 10 AS INTEGER) = ${k}`;
      select.push(
        `SUM(CASE WHEN ${inBin} THEN 1 ELSE 0 END) AS ${prefix}_bin_${k}_n`,
        `SUM(CASE WHEN ${inBin} THEN ${p} ELSE 0 END) AS ${prefix}_bin_${k}_p`,
        `SUM(CASE WHEN ${inBin} THEN outcome ELSE 0 END) AS ${prefix}_bin_${k}_y`,
      );
    }
  }
  return `WITH base AS (
  SELECT
    ${groupColumns.join(", ")}, predicted_at, outcome, odds_decimal, raw_prob, calibrated_prob,
    closing_odds_decimal, closing_odds_implied,
    CASE WHEN outcome IS NOT NULL AND NOT (outcome > 0.375 AND outcome < 0.625) THEN 1 ELSE 0 END AS _d,
    CASE WHEN outcome IS NOT NULL AND outcome > 0.375 AND outcome < 0.625 THEN 1 ELSE 0 END AS _push,
    CASE WHEN calibrated_prob IS NOT NULL THEN 1 ELSE 0 END AS _has_cal,
    CASE WHEN odds_decimal > 1 THEN 1 ELSE 0 END AS _priced,
    MIN(1.0 - ${EPS}, MAX(${EPS}, raw_prob)) AS _p_raw,
    MIN(1.0 - ${EPS}, MAX(${EPS}, COALESCE(calibrated_prob, raw_prob))) AS _p_cal,
    COALESCE(closing_odds_implied, CASE WHEN closing_odds_decimal > 1 THEN 1.0 / closing_odds_decimal ELSE NULL END) AS _closing
  FROM predictions
  WHERE ${excludeInvalidPredictionsSql()}
)
SELECT
  ${select.join(",\n  ")}
FROM base
GROUP BY ${groupColumns.join(", ")}`;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

function parseMode(r: any, prefix: "raw" | "cal", pushes: number): EvalStats {
  const bins = Array.from({ length: 10 }, (_, k) => ({
    n: num(r[`${prefix}_bin_${k}_n`]),
    p: num(r[`${prefix}_bin_${k}_p`]),
    y: num(r[`${prefix}_bin_${k}_y`]),
  }));
  return {
    n: num(r[`${prefix}_n`]),
    hits: num(r[`${prefix}_hits`]),
    pushes,
    halfWins: num(r[`${prefix}_half_wins`]),
    halfLosses: num(r[`${prefix}_half_losses`]),
    sumP: num(r[`${prefix}_sum_p`]),
    brier: num(r[`${prefix}_brier`]),
    logLoss: num(r[`${prefix}_log_loss`]),
    stake: num(r[`${prefix}_stake`]),
    returned: num(r[`${prefix}_returned`]),
    clvSum: num(r[`${prefix}_clv_sum`]),
    closingN: num(r[`${prefix}_closing_n`]),
    beatClose: num(r[`${prefix}_beat_close`]),
    bins,
  };
}

export function parseAggregateRow(r: any): LedgerAggregateGroup {
  const pushes = num(r.pushes);
  return {
    sport: String(r.sport ?? ""),
    verdict: String(r.verdict ?? ""),
    marketGroup: String(r.market_group ?? ""),
    modelVersion: String(r.model_version ?? ""),
    total: num(r.total),
    pending: num(r.pending),
    pushes,
    calibratedCount: num(r.calibrated_count),
    firstPredictedAt: r.first_predicted_at ?? null,
    lastPredictedAt: r.last_predicted_at ?? null,
    raw: parseMode(r, "raw", pushes),
    calibrated: parseMode(r, "cal", pushes),
  };
}

export async function aggregateLedger(db: D1Like, groupColumns: AggregateGroupColumn[]): Promise<LedgerAggregateGroup[]> {
  const res = await db.prepare(buildAggregateSql(groupColumns)).all<any>();
  return (res.results ?? []).map(parseAggregateRow);
}

function mergeGroups(groups: LedgerAggregateGroup[], useCalibrated: boolean): MetricGroup {
  const stats = emptyEvalStats();
  let total = 0;
  let pending = 0;
  for (const g of groups) {
    // Pushes are stored on both modes, so merge the chosen mode once per group.
    const mode = useCalibrated ? g.calibrated : g.raw;
    stats.pushes += mode.pushes;
    const copy: EvalStats = { ...mode, pushes: 0 };
    addEvalStats(stats, copy);
    total += g.total;
    pending += g.pending;
  }
  return { ...sliceFromStats(stats), total, pending };
}

/** Same shape as `summarizeLedger(rows)`, computed from SQL aggregate groups over the whole ledger. */
export function summarizeLedgerFromGroups(groups: LedgerAggregateGroup[]): ReturnType<typeof summarizeLedgerShape> {
  const groupBy = (keyOf: (g: LedgerAggregateGroup) => string): Record<string, MetricGroup> => {
    const map = new Map<string, LedgerAggregateGroup[]>();
    for (const g of groups) {
      const k = keyOf(g);
      let arr = map.get(k);
      if (!arr) {
        arr = [];
        map.set(k, arr);
      }
      arr.push(g);
    }
    const out: Record<string, MetricGroup> = {};
    for (const [k, gs] of map) out[k] = mergeGroups(gs, false);
    return out;
  };
  const metrics: MetricsSummary = {
    overall: mergeGroups(groups, false),
    bySport: groupBy((g) => g.sport),
    byMarket: groupBy((g) => g.marketGroup),
    byConfidence: groupBy((g) => g.verdict),
    byModelVersion: groupBy((g) => g.modelVersion),
    bySportMarket: groupBy((g) => `${g.sport}:${g.marketGroup}`),
  };
  let total = 0;
  let pending = 0;
  let pushes = 0;
  let settled = 0;
  let firstPredictedAt: string | null = null;
  let lastPredictedAt: string | null = null;
  for (const g of groups) {
    total += g.total;
    pending += g.pending;
    pushes += g.pushes;
    settled += g.total - g.pending - g.pushes;
    if (g.firstPredictedAt && (!firstPredictedAt || g.firstPredictedAt < firstPredictedAt)) firstPredictedAt = g.firstPredictedAt;
    if (g.lastPredictedAt && (!lastPredictedAt || g.lastPredictedAt > lastPredictedAt)) lastPredictedAt = g.lastPredictedAt;
  }
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    total,
    settled,
    pushes,
    pending,
    firstPredictedAt,
    lastPredictedAt,
    bySportVerdict: groupBy((g) => `${g.sport}:${g.verdict}`),
    metrics,
  };
}

// Type anchor: keep the SQL summary shape in step with `summarizeLedger`.
function summarizeLedgerShape() {
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    total: 0,
    settled: 0,
    pushes: 0,
    pending: 0,
    firstPredictedAt: null as string | null,
    lastPredictedAt: null as string | null,
    bySportVerdict: {} as Record<string, MetricGroup>,
    metrics: {} as MetricsSummary,
  };
}
