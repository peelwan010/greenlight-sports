import { evaluateRows, type CalibrationBin, type Slice } from "./ledger";
import type { Prediction } from "./ledger";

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
  };
  byVerdict: Record<string, { n: number; hitRate: number | null; meanClv: number | null; closingN: number }>;
}

export interface AccuracyReport {
  generatedAt: string;
  total: number;
  overall: SportAccuracyReport;
  bySport: Record<string, SportAccuracyReport>;
}

const SPORT_ORDER = ["football", "basketball", "mlb", "tennis"];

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
  return {
    sport,
    total: rows.length,
    pending: rows.filter((r) => r.outcome === null || r.outcome === undefined).length,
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
    closingLineValue: {
      n: raw.closingN,
      meanClv: raw.meanClv,
      beatCloseRate: raw.beatCloseRate ?? null,
    },
    byVerdict,
  };
}

/** Per-sport accuracy, calibration and closing-line value from the prediction ledger. */
export function buildAccuracyReport(rows: Prediction[], now = new Date()): AccuracyReport {
  const sports = [...new Set(rows.map((r) => r.sport))].sort((a, b) => {
    const ia = SPORT_ORDER.indexOf(a);
    const ib = SPORT_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const bySport: Record<string, SportAccuracyReport> = {};
  for (const sport of sports) {
    bySport[sport] = reportFor(sport, rows.filter((r) => r.sport === sport));
  }
  return {
    generatedAt: now.toISOString(),
    total: rows.length,
    overall: reportFor("overall", rows),
    bySport,
  };
}
