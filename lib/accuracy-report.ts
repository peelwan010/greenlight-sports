import {
  addEvalStats,
  emptyEvalStats,
  evaluateRows,
  sliceFromStats,
  type CalibrationBin,
  type EvalStats,
  type Slice,
} from "./ledger";
import type { Prediction } from "./ledger";
import { isInvalidPrediction } from "./prediction-flags";

/** Minimum settled picks with closing odds before closing-line value is treated as evidence. */
export const MIN_CLOSING_SAMPLE = 30;

/** Picks we actually recommend (green + lean). Traps and neutral rows are reported separately. */
export const RECOMMENDED_VERDICTS: readonly string[] = ["green", "lean"];

export interface SportAccuracyReport {
  sport: string;
  total: number;
  pending: number;
  accuracy: {
    decided: number;
    hits: number;
    hitRate: number | null;
    pushes: number;
    halfWins: number;
    halfLosses: number;
    brier: number | null;
    logLoss: number | null;
    stake: number;
    roi: number | null;
  };
  calibration: {
    meanProb: number | null;
    ece: number | null;
    bins: CalibrationBin[];
    calibrated: { hitRate: number | null; meanProb: number | null; ece: number | null; brier: number | null; logLoss: number | null } | null;
  };
  closingLineValue: {
    n: number;
    meanClv: number | null;
    beatCloseRate: number | null;
    status: "ok" | "insufficient_data";
    minimumSample: number;
    note: string | null;
  };
  byVerdict: Record<string, { n: number; hitRate: number | null; meanClv: number | null; closingN: number }>;
}

export interface MarketBenchmark {
  sport: string;
  market: string;
  n: number;
  decided: number;
  modelBrier: number | null;
  marketBrier: number | null;
  brierDelta: number | null;
  modelLogLoss: number | null;
  marketLogLoss: number | null;
  closingN: number;
  closingModelBrier: number | null;
  closingMarketBrier: number | null;
  verdict: "model" | "market" | "inconclusive" | "insufficient_data";
  note: string;
}

export interface AccuracyReport {
  generatedAt: string;
  total: number;
  overall: SportAccuracyReport;
  bySport: Record<string, SportAccuracyReport>;
  marketBenchmark: MarketBenchmark[];
  benchmarkNote: string | null;
}

/** Rolled-up ledger stats per sport and verdict, e.g. from `aggregateLedger`. */
export interface AccuracyStatsGroup {
  sport: string;
  verdict: string;
  total: number;
  pending: number;
  calibratedCount: number;
  raw: EvalStats;
  calibrated: EvalStats;
}

const SPORT_ORDER = ["football", "basketball", "mlb", "tennis"];

function closingLineValueFor(slice: Slice): SportAccuracyReport["closingLineValue"] {
  const n = slice.closingN;
  if (n >= MIN_CLOSING_SAMPLE) {
    return {
      n,
      meanClv: slice.meanClv,
      beatCloseRate: slice.beatCloseRate ?? null,
      status: "ok",
      minimumSample: MIN_CLOSING_SAMPLE,
      note: null,
    };
  }
  return {
    n,
    meanClv: slice.meanClv,
    beatCloseRate: slice.beatCloseRate ?? null,
    status: "insufficient_data",
    minimumSample: MIN_CLOSING_SAMPLE,
    note:
      n === 0
        ? "no closing odds recorded (free feeds do not provide closing lines)"
        : `only ${n} settled pick${n === 1 ? "" : "s"} with closing odds (need ${MIN_CLOSING_SAMPLE})`,
  };
}

function buildSportReport(
  sport: string,
  total: number,
  pending: number,
  raw: Slice,
  calibrated: Slice | null,
  byVerdict: SportAccuracyReport["byVerdict"],
): SportAccuracyReport {
  return {
    sport,
    total,
    pending,
    accuracy: {
      decided: raw.n,
      hits: raw.hits,
      hitRate: raw.hitRate,
      pushes: raw.pushes,
      halfWins: raw.halfWins,
      halfLosses: raw.halfLosses,
      brier: raw.brier,
      logLoss: raw.logLoss,
      stake: raw.stake,
      roi: raw.roi,
    },
    calibration: {
      meanProb: raw.meanProb,
      ece: raw.ece,
      bins: raw.calibration,
      calibrated: calibrated
        ? { hitRate: calibrated.hitRate, meanProb: calibrated.meanProb, ece: calibrated.ece, brier: calibrated.brier, logLoss: calibrated.logLoss }
        : null,
    },
    closingLineValue: closingLineValueFor(raw),
    byVerdict,
  };
}

function reportFor(sport: string, rows: Prediction[]): SportAccuracyReport {
  const recommended = rows.filter((r) => RECOMMENDED_VERDICTS.includes(r.verdict));
  const raw = evaluateRows(recommended);
  const hasCalibrated = recommended.some((r) => r.calibratedProb !== null && r.calibratedProb !== undefined);
  const calibrated: Slice | null = hasCalibrated ? evaluateRows(recommended, true) : null;
  const byVerdict: SportAccuracyReport["byVerdict"] = {};
  const verdicts = new Set(rows.map((r) => r.verdict));
  for (const verdict of verdicts) {
    const slice = evaluateRows(rows.filter((r) => r.verdict === verdict));
    byVerdict[verdict] = { n: slice.n, hitRate: slice.hitRate, meanClv: slice.meanClv, closingN: slice.closingN };
  }
  return buildSportReport(sport, rows.length, rows.filter((r) => r.outcome === null || r.outcome === undefined).length, raw, calibrated, byVerdict);
}

function mergeStats(groups: AccuracyStatsGroup[]): { raw: EvalStats; calibrated: EvalStats; total: number; pending: number; calibratedCount: number } {
  const raw = emptyEvalStats();
  const calibrated = emptyEvalStats();
  let total = 0;
  let pending = 0;
  let calibratedCount = 0;
  for (const g of groups) {
    raw.pushes += g.raw.pushes;
    calibrated.pushes += g.calibrated.pushes;
    addEvalStats(raw, { ...g.raw, pushes: 0 });
    addEvalStats(calibrated, { ...g.calibrated, pushes: 0 });
    total += g.total;
    pending += g.pending;
    calibratedCount += g.calibratedCount;
  }
  return { raw, calibrated, total, pending, calibratedCount };
}

function reportForGroups(sport: string, groups: AccuracyStatsGroup[]): SportAccuracyReport {
  const all = mergeStats(groups);
  const recommended = mergeStats(groups.filter((g) => RECOMMENDED_VERDICTS.includes(g.verdict)));
  const raw = sliceFromStats(recommended.raw);
  const calibrated = recommended.calibratedCount > 0 ? sliceFromStats(recommended.calibrated) : null;
  const verdictGroups = new Map<string, AccuracyStatsGroup[]>();
  for (const g of groups) {
    let arr = verdictGroups.get(g.verdict);
    if (!arr) {
      arr = [];
      verdictGroups.set(g.verdict, arr);
    }
    arr.push(g);
  }
  const byVerdict: SportAccuracyReport["byVerdict"] = {};
  for (const [verdict, vGroups] of verdictGroups) {
    const slice = sliceFromStats(mergeStats(vGroups).raw);
    byVerdict[verdict] = { n: slice.n, hitRate: slice.hitRate, meanClv: slice.meanClv, closingN: slice.closingN };
  }
  return buildSportReport(sport, all.total, all.pending, raw, calibrated, byVerdict);
}

function sortSports(sports: Iterable<string>): string[] {
  return [...new Set(sports)].sort((a, b) => {
    const ia = SPORT_ORDER.indexOf(a);
    const ib = SPORT_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

/** Minimum settled rows with a stored no-vig market probability before a verdict is issued. */
export const MIN_MARKET_BENCHMARK_SAMPLE = 30;
/** A Brier-score gap smaller than this is treated as noise, not a win. */
export const MIN_MARKET_BRIER_EDGE = 0.005;

const brier = (probs: number[], outcomes: number[]): number | null => {
  if (!probs.length) return null;
  return probs.reduce((sum, p, i) => sum + (p - outcomes[i]) ** 2, 0) / probs.length;
};

const logLoss = (probs: number[], outcomes: number[]): number | null => {
  if (!probs.length) return null;
  const eps = 1e-6;
  return probs.reduce((sum, p, i) => {
    const y = Math.min(1 - eps, Math.max(eps, outcomes[i]));
    const q = Math.min(1 - eps, Math.max(eps, p));
    return sum - (y * Math.log(q) + (1 - y) * Math.log(1 - q));
  }, 0) / probs.length;
};

/**
 * Honest row-level comparison against the no-vig market. Rows without a persisted
 * no-vig probability are excluded rather than reconstructed or guessed.
 */
export function buildMarketBenchmark(rows: Prediction[]): MarketBenchmark[] {
  const groups = new Map<string, Prediction[]>();
  for (const r of rows) {
    if (isInvalidPrediction(r)) continue;
    if (r.settledAt === null || typeof r.outcome !== "number") continue;
    if (typeof r.marketNoVigProb !== "number" || !Number.isFinite(r.marketNoVigProb)) continue;
    const key = `${r.sport}\u0000${r.marketGroup}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: MarketBenchmark[] = [];
  for (const [key, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [sport, market] = key.split("\u0000");
    const outcomes = list.map((r) => r.outcome as number);
    const modelProbs = list.map((r) => r.rawProb);
    const marketProbs = list.map((r) => r.marketNoVigProb as number);
    const closing = list.filter((r) => typeof r.closingMarketNoVigProb === "number" && Number.isFinite(r.closingMarketNoVigProb));
    const modelBrier = brier(modelProbs, outcomes);
    const marketBrier = brier(marketProbs, outcomes);
    const brierDelta = modelBrier !== null && marketBrier !== null ? modelBrier - marketBrier : null;
    const decided = outcomes.filter((o) => Math.abs(o - 0.5) > 1e-9).length;
    let verdict: MarketBenchmark["verdict"] = "insufficient_data";
    let note = list.length < MIN_MARKET_BENCHMARK_SAMPLE
      ? `only ${list.length} row${list.length === 1 ? "" : "s"} with stored no-vig probability (need ${MIN_MARKET_BENCHMARK_SAMPLE})`
      : "model and market are within the noise threshold";
    if (list.length >= MIN_MARKET_BENCHMARK_SAMPLE && brierDelta !== null) {
      if (brierDelta <= -MIN_MARKET_BRIER_EDGE) {
        verdict = "model";
        note = "model Brier score is lower than the no-vig market by a clear margin";
      } else if (brierDelta >= MIN_MARKET_BRIER_EDGE) {
        verdict = "market";
        note = "no-vig market Brier score is lower than the model by a clear margin";
      } else {
        verdict = "inconclusive";
      }
    }
    out.push({
      sport,
      market,
      n: list.length,
      decided,
      modelBrier,
      marketBrier,
      brierDelta,
      modelLogLoss: logLoss(modelProbs, outcomes),
      marketLogLoss: logLoss(marketProbs, outcomes),
      closingN: closing.length,
      closingModelBrier: brier(closing.map((r) => r.rawProb), closing.map((r) => r.outcome as number)),
      closingMarketBrier: brier(closing.map((r) => r.closingMarketNoVigProb as number), closing.map((r) => r.outcome as number)),
      verdict,
      note,
    });
  }
  return out;
}

/** Per-sport accuracy, calibration and closing-line value from the prediction ledger. */
export function buildAccuracyReport(rows: Prediction[], now = new Date()): AccuracyReport {
  const valid = rows.filter((r) => !isInvalidPrediction(r));
  const sports = sortSports(valid.map((r) => r.sport));
  const bySport: Record<string, SportAccuracyReport> = {};
  for (const sport of sports) {
    bySport[sport] = reportFor(sport, valid.filter((r) => r.sport === sport));
  }
  return {
    generatedAt: now.toISOString(),
    total: valid.length,
    overall: reportFor("overall", valid),
    bySport,
    marketBenchmark: buildMarketBenchmark(valid),
    benchmarkNote: null,
  };
}

/** Same report built from SQL aggregate groups over the whole ledger. */
export function buildAccuracyReportFromGroups(groups: AccuracyStatsGroup[], now = new Date()): AccuracyReport {
  const sports = sortSports(groups.map((g) => g.sport));
  const bySport: Record<string, SportAccuracyReport> = {};
  for (const sport of sports) {
    bySport[sport] = reportForGroups(sport, groups.filter((g) => g.sport === sport));
  }
  let total = 0;
  for (const g of groups) total += g.total;
  return {
    generatedAt: now.toISOString(),
    total,
    overall: reportForGroups("overall", groups),
    bySport,
    marketBenchmark: [],
    benchmarkNote: "Row-level market benchmark is attached by loadAccuracyReport.",
  };
}
