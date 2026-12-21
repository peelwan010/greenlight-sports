import type { Prediction } from "./ledger";

export interface ProbOutcome {
  prob: number;
  outcome: 0 | 1;
  sport?: string;
  modelVersion?: string;
}

export interface CalibrationBin {
  label: string;
  n: number;
  predicted: number;
  actual: number;
}

export interface TrackingMetrics {
  n: number;
  brier: number | null;
  logLoss: number | null;
  hitRate: number | null;
  ece: number | null;
  bins: CalibrationBin[];
}

export type DriftStatus = "insufficient" | "stable" | "improving" | "regression";

export interface ModelTrackingReport {
  generatedAt: string;
  overall: TrackingMetrics;
  recent: TrackingMetrics;
  baseline: TrackingMetrics;
  drift: {
    status: DriftStatus;
    deltaBrier: number | null;
    deltaLogLoss: number | null;
    recentN: number;
    baselineN: number;
    message: string;
  };
  bySport: Record<string, TrackingMetrics>;
  byModelVersion: { modelVersion: string; n: number; brier: number | null; logLoss: number | null }[];
}

const BIN_EDGES = [0, 0.2, 0.35, 0.5, 0.65, 0.8, 1.0001];

export function computeTrackingMetrics(rows: ProbOutcome[]): TrackingMetrics {
  const clean = rows.filter((r) => Number.isFinite(r.prob) && r.prob > 0 && r.prob < 1);
  const n = clean.length;
  if (!n) return { n: 0, brier: null, logLoss: null, hitRate: null, ece: null, bins: [] };
  let brier = 0, logLoss = 0, hits = 0, ece = 0;
  const bins: CalibrationBin[] = [];
  for (let i = 0; i < BIN_EDGES.length - 1; i++) {
    const lo = BIN_EDGES[i], hi = BIN_EDGES[i + 1];
    const inBin = clean.filter((r) => r.prob >= lo && r.prob < hi);
    if (!inBin.length) continue;
    const predicted = inBin.reduce((a, r) => a + r.prob, 0) / inBin.length;
    const actual = inBin.reduce((a, r) => a + r.outcome, 0) / inBin.length;
    bins.push({ label: `${Math.round(lo * 100)}–${Math.round(Math.min(hi, 1) * 100)}%`, n: inBin.length, predicted, actual });
    ece += (inBin.length / n) * Math.abs(predicted - actual);
  }
  for (const r of clean) {
    brier += (r.prob - r.outcome) ** 2;
    logLoss += -(r.outcome * Math.log(r.prob) + (1 - r.outcome) * Math.log(1 - r.prob));
    if ((r.outcome === 1 && r.prob >= 0.5) || (r.outcome === 0 && r.prob < 0.5)) hits++;
  }
  return { n, brier: brier / n, logLoss: logLoss / n, hitRate: hits / n, ece, bins };
}

function settledBinary(rows: Prediction[]): Array<ProbOutcome & { at: number; sport: string; modelVersion: string }> {
  const out: Array<ProbOutcome & { at: number; sport: string; modelVersion: string }> = [];
  for (const p of rows) {
    if (p.settledAt === null || p.outcome === null) continue;
    // Push and half-win/half-loss outcomes are not clean binary calibration samples.
    if (p.outcome === 0.5 || p.outcome === 0.25 || p.outcome === 0.75) continue;
    const prob = p.calibratedProb ?? p.rawProb;
    if (!Number.isFinite(prob) || prob <= 0 || prob >= 1) continue;
    const at = Date.parse(p.predictedAt);
    if (!Number.isFinite(at)) continue;
    out.push({ prob, outcome: p.outcome >= 0.5 ? 1 : 0, at, sport: p.sport, modelVersion: p.modelVersion });
  }
  return out.sort((a, b) => a.at - b.at);
}

export function buildModelTracking(rows: Prediction[], now = new Date(), opts: { windowDays?: number; minSample?: number } = {}): ModelTrackingReport {
  const windowMs = (opts.windowDays ?? 30) * 24 * 3600 * 1000;
  const minSample = opts.minSample ?? 30;
  const all = settledBinary(rows);
  const cutoff = now.getTime() - windowMs;
  const recentRows = all.filter((r) => r.at >= cutoff);
  const baselineRows = all.filter((r) => r.at < cutoff);
  const overall = computeTrackingMetrics(all);
  const recent = computeTrackingMetrics(recentRows);
  const baseline = computeTrackingMetrics(baselineRows);
  const deltaBrier = recent.brier !== null && baseline.brier !== null ? recent.brier - baseline.brier : null;
  const deltaLogLoss = recent.logLoss !== null && baseline.logLoss !== null ? recent.logLoss - baseline.logLoss : null;
  let status: DriftStatus = "insufficient";
  let message = `Needs at least ${minSample} settled predictions in the recent ${opts.windowDays ?? 30}-day window and ${minSample} in the baseline.`;
  if (recent.n >= minSample && baseline.n >= minSample && deltaBrier !== null) {
    if (deltaBrier > 0.03) {
      status = "regression";
      message = `Recent prediction error (${deltaBrier.toFixed(4)}) is worse than the earlier record — review before trusting new picks.`;
    } else if (deltaBrier < -0.03) {
      status = "improving";
      message = `Recent prediction error is ${Math.abs(deltaBrier).toFixed(4)} better than the earlier record.`;
    } else {
      status = "stable";
      message = "Recent accuracy and the earlier record are within 0.03 (prediction error).";
    }
  }
  const bySport: Record<string, TrackingMetrics> = {};
  for (const sport of [...new Set(all.map((r) => r.sport))]) {
    bySport[sport] = computeTrackingMetrics(all.filter((r) => r.sport === sport));
  }
  const versions = [...new Set(all.map((r) => r.modelVersion))];
  const byModelVersion = versions.map((modelVersion) => {
    const m = computeTrackingMetrics(all.filter((r) => r.modelVersion === modelVersion));
    return { modelVersion, n: m.n, brier: m.brier, logLoss: m.logLoss };
  });
  return {
    generatedAt: now.toISOString(),
    overall,
    recent,
    baseline,
    drift: { status, deltaBrier, deltaLogLoss, recentN: recent.n, baselineN: baseline.n, message },
    bySport,
    byModelVersion,
  };
}
