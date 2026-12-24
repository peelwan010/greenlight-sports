import { applyPlatt, fitPlatt, type PlattModel } from "../calibration";
import type { Prediction } from "../ledger";

export type SportsCalibrationMap = Record<string, PlattModel>;

/**
 * Fit a separate Platt calibrator per sport + market group from settled ledger
 * rows. Fitted only when a market has enough history and regularised toward the
 * identity map so thin samples cannot invent a curve.
 */
export function fitSportsCalibration(rows: Prediction[], minN = 60): SportsCalibrationMap {
  const groups = new Map<string, Array<{ p: number; y: number }>>();
  for (const r of rows) {
    if (r.sport !== "mlb" && r.sport !== "tennis") continue;
    if (r.settledAt === null || r.outcome === null) continue;
    if (r.outcome !== 0 && r.outcome !== 1) continue;
    if (!Number.isFinite(r.rawProb) || r.rawProb <= 0 || r.rawProb >= 1) continue;
    const key = `${r.sport}:${r.marketGroup}`;
    const list = groups.get(key) ?? [];
    list.push({ p: r.rawProb, y: r.outcome });
    groups.set(key, list);
  }
  const out: SportsCalibrationMap = {};
  for (const [key, points] of groups) {
    if (points.length < minN) continue;
    out[key] = fitPlatt(points, 1.0);
  }
  return out;
}

export function calibratedSportsProb(rawProb: number, sport: string, marketGroup: string, models?: SportsCalibrationMap): number {
  const model = models?.[`${sport}:${marketGroup}`];
  return model ? applyPlatt(model, rawProb) : rawProb;
}
