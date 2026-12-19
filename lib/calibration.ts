/**
 * Probability calibration: Platt scaling (logistic on the logit) and isotonic
 * regression (pool-adjacent-violators). Fitted chronologically by the caller;
 * a fitted model is only ever applied to later, unseen predictions.
 */

export interface Bin { p: number; y: number }

const EPS = 1e-6;
const clip = (p: number) => Math.min(1 - EPS, Math.max(EPS, p));
const logit = (p: number) => Math.log(clip(p) / (1 - clip(p)));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export interface PlattModel { a: number; b: number }

/**
 * Fit q = sigmoid(a * logit(p) + b) by regularised Newton iterations.
 * Shrinkage keeps a near 1 when the sample is small or already calibrated.
 */
export function fitPlatt(points: Bin[], l2 = 0.5): PlattModel {
  let a = 1, b = 0;
  const n = points.length;
  if (!n) return { a: 1, b: 0 };
  for (let iter = 0; iter < 50; iter++) {
    let gA = l2 * (a - 1), gB = 0, hAA = l2, hAB = 0, hBB = 1e-6;
    for (const { p, y } of points) {
      const z = logit(p);
      const q = sigmoid(a * z + b);
      const w = q * (1 - q);
      gA += (q - y) * z;
      gB += q - y;
      hAA += w * z * z;
      hAB += w * z;
      hBB += w;
    }
    const det = hAA * hBB - hAB * hAB;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) break;
    const dA = (hBB * gA - hAB * gB) / det;
    const dB = (-hAB * gA + hAA * gB) / det;
    a -= dA;
    b -= dB;
    if (Math.abs(dA) + Math.abs(dB) < 1e-9) break;
  }
  return { a, b };
}

export function applyPlatt(model: PlattModel, p: number): number {
  return sigmoid(model.a * logit(p) + model.b);
}

export interface IsotonicBlock { p: number; rate: number; weight: number; lo: number; hi: number }
export interface IsotonicModel { blocks: IsotonicBlock[] }

/** Pool-adjacent-violators on (p, y), with small blocks merged into their neighbour. */
export function fitIsotonic(points: Bin[], minWeight = 25): IsotonicModel {
  const sorted = [...points].sort((x, y) => x.p - y.p);
  const blocks: IsotonicBlock[] = sorted.map((d) => ({ p: d.p, rate: d.y, weight: 1, lo: d.p, hi: d.p }));
  let i = 0;
  while (i < blocks.length - 1) {
    if (blocks[i].rate > blocks[i + 1].rate) {
      const a = blocks[i], b = blocks[i + 1];
      const w = a.weight + b.weight;
      blocks.splice(i, 2, { p: (a.p * a.weight + b.p * b.weight) / w, rate: (a.rate * a.weight + b.rate * b.weight) / w, weight: w, lo: a.lo, hi: b.hi });
      if (i > 0) i--;
    } else i++;
  }
  // Merge blocks that are too small to trust, always into the adjacent block whose rate is closest.
  let merged = true;
  while (merged && blocks.length > 1) {
    merged = false;
    for (let j = 0; j < blocks.length; j++) {
      if (blocks[j].weight >= minWeight) continue;
      const left = j > 0 ? blocks[j - 1] : null;
      const right = j < blocks.length - 1 ? blocks[j + 1] : null;
      const target = !left ? right! : !right ? left : Math.abs(left.rate - blocks[j].rate) <= Math.abs(right.rate - blocks[j].rate) ? left : right;
      const cur = blocks[j];
      const w = cur.weight + target.weight;
      const out: IsotonicBlock = {
        p: (cur.p * cur.weight + target.p * target.weight) / w,
        rate: (cur.rate * cur.weight + target.rate * target.weight) / w,
        weight: w, lo: Math.min(cur.lo, target.lo), hi: Math.max(cur.hi, target.hi),
      };
      if (target === left) blocks.splice(j - 1, 2, out);
      else blocks.splice(j, 2, out);
      merged = true;
      break;
    }
  }
  return { blocks };
}

export function applyIsotonic(model: IsotonicModel, p: number): number {
  const b = model.blocks;
  if (!b.length) return p;
  if (p <= b[0].p) return b[0].rate;
  if (p >= b[b.length - 1].p) return b[b.length - 1].rate;
  for (let i = 0; i < b.length - 1; i++) {
    if (p <= b[i + 1].p) {
      const t = (p - b[i].p) / Math.max(b[i + 1].p - b[i].p, 1e-9);
      return b[i].rate + t * (b[i + 1].rate - b[i].rate);
    }
  }
  return b[b.length - 1].rate;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export interface ProbabilityMetrics {
  n: number;
  hitRate: number;
  meanProb: number;
  brier: number;
  logLoss: number;
  ece: number;
}

export function probabilityMetrics(points: Bin[]): ProbabilityMetrics {
  const n = points.length;
  if (!n) return { n: 0, hitRate: 0, meanProb: 0, brier: 0, logLoss: 0, ece: 0 };
  let hits = 0, sumP = 0, brier = 0, logLoss = 0;
  const bins = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
  for (const { p, y } of points) {
    const q = clip(p);
    hits += y;
    sumP += q;
    brier += (q - y) ** 2;
    logLoss += -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
    const bi = Math.min(9, Math.floor(q * 10));
    bins[bi].n++;
    bins[bi].p += q;
    bins[bi].y += y;
  }
  const ece = bins.reduce((a, b) => (b.n ? a + (b.n / n) * Math.abs(b.p / b.n - b.y / b.n) : a), 0);
  return { n, hitRate: hits / n, meanProb: sumP / n, brier: brier / n, logLoss: logLoss / n, ece };
}

export interface CalibrationComparison {
  fit: { n: number; from: string; to: string };
  test: { n: number; from: string; to: string };
  raw: ProbabilityMetrics;
  platt: ProbabilityMetrics;
  isotonic: ProbabilityMetrics;
  plattModel: PlattModel;
  isotonicBlocks: number;
  improved: { platt: boolean; isotonic: boolean; best: "raw" | "platt" | "isotonic" };
}

/**
 * Chronological experiment: fit on the earliest `fitFraction` of points, then score
 * all three approaches on the untouched later period.
 */
export function calibrationExperiment(dated: { date: string; p: number; y: number }[], fitFraction = 0.65): CalibrationComparison {
  const sorted = [...dated].sort((a, b) => a.date.localeCompare(b.date) || a.p - b.p);
  const cut = Math.floor(sorted.length * fitFraction);
  const fitSet = sorted.slice(0, cut).map(({ p, y }) => ({ p, y }));
  const testSet = sorted.slice(cut).map(({ p, y }) => ({ p, y }));
  const plattModel = fitPlatt(fitSet);
  const isoModel = fitIsotonic(fitSet);
  const raw = probabilityMetrics(testSet);
  const platt = probabilityMetrics(testSet.map(({ p, y }) => ({ p: applyPlatt(plattModel, p), y })));
  const isotonic = probabilityMetrics(testSet.map(({ p, y }) => ({ p: applyIsotonic(isoModel, p), y })));
  const plattBetter = platt.brier < raw.brier && platt.logLoss <= raw.logLoss;
  const isoBetter = isotonic.brier < raw.brier && isotonic.logLoss <= raw.logLoss;
  const best = !plattBetter && !isoBetter ? "raw" : isoBetter && (!plattBetter || isotonic.brier <= platt.brier) ? "isotonic" : "platt";
  return {
    fit: { n: fitSet.length, from: sorted[0]?.date ?? "", to: sorted[cut - 1]?.date ?? "" },
    test: { n: testSet.length, from: sorted[cut]?.date ?? "", to: sorted[sorted.length - 1]?.date ?? "" },
    raw, platt, isotonic, plattModel,
    isotonicBlocks: isoModel.blocks.length,
    improved: { platt: plattBetter, isotonic: isoBetter, best },
  };
}
