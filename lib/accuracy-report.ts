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

export interface AccuracyReport {
  generatedAt: string;
  total: number;
  overall: SportAccuracyReport;
  bySport: Record<string, SportAccuracyReport>;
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
  const raw = evaluateRows(rows);
  const hasCalibrated = rows.some((r) => r.calibratedProb !== null && r.calibratedProb !== undefined);
  const calibrated: Slice | null = hasCalibrated ? evaluateRows(rows, true) : null;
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
  const merged = mergeStats(groups);
  const raw = sliceFromStats(merged.raw);
  const calibrated = merged.calibratedCount > 0 ? sliceFromStats(merged.calibrated) : null;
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
  return buildSportReport(sport, merged.total, merged.pending, raw, calibrated, byVerdict);
}

function sortSports(sports: Iterable<string>): string[] {
  return [...new Set(sports)].sort((a, b) => {
    const ia = SPORT_ORDER.indexOf(a);
    const ib = SPORT_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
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
  };
}
