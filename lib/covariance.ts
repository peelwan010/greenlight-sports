import { clamp } from "./math";

export interface CovarianceFit {
  n: number;
  means: number[];
  covariance: number[][];
  correlation: number[][];
}

/** Sample covariance and correlation from player game-log stat rows. */
export function fitCovariance(rows: number[][]): CovarianceFit | null {
  const usable = rows.filter((r) => r.length > 0 && r.every((x) => Number.isFinite(x)));
  const n = usable.length;
  if (n < 6) return null;
  const k = usable[0].length;
  const means = new Array<number>(k).fill(0);
  for (const r of usable) for (let i = 0; i < k; i++) means[i] += r[i] / n;
  const covariance: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (const r of usable) {
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) covariance[i][j] += ((r[i] - means[i]) * (r[j] - means[j])) / (n - 1);
    }
  }
  const correlation: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      if (i === j) correlation[i][j] = 1;
      else {
        const denom = Math.sqrt(Math.max(0, covariance[i][i] * covariance[j][j]));
        correlation[i][j] = denom > 1e-12 ? clamp(covariance[i][j] / denom, -0.95, 0.95) : 0;
      }
    }
  }
  return { n, means, covariance, correlation };
}

/** Shrink off-diagonals toward zero for small samples (simple Ledoit-Wolf style factor). */
export function shrinkCovariance(cov: number[][], n: number, lambda = 0.25): number[][] {
  const shrink = clamp(lambda * (12 / Math.max(12, n)), 0, 0.9);
  return cov.map((row, i) => row.map((v, j) => (i === j ? v : v * (1 - shrink))));
}

/** Fit a single pairwise correlation across game logs; null when data is insufficient. */
export function pairCorrelation(rows: number[][], i: number, j: number): number | null {
  const fit = fitCovariance(rows);
  if (!fit || i < 0 || j < 0 || i >= fit.means.length || j >= fit.means.length) return null;
  return fit.correlation[i][j];
}
