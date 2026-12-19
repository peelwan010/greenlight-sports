export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function sigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

// Standard normal CDF
export function phi(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  let p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function cdfNormal(x: number, mean: number, sd: number): number {
  return phi((x - mean) / sd);
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
export function poissonPmf(k: number, lambda: number): number {
  if (k < 0 || k >= FACT.length) return 0;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / FACT[k];
}

export function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

export function stdev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / (arr.length - 1));
}

export function weightedMean(arr: number[], decay: number): number {
  if (!arr.length) return 0;
  let sw = 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    const w = Math.pow(decay, i);
    s += w * arr[i];
    sw += w;
  }
  return s / sw;
}

export function bisect(f: (x: number) => number, lo: number, hi: number, target: number): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2;
    if (f(m) < target) a = m;
    else b = m;
  }
  return (a + b) / 2;
}
