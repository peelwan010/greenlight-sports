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

/**
 * Over probability for a low-count stat (e.g. made threes) using a negative-binomial
 * distribution with the given mean and standard deviation. Falls back to Poisson when
 * the variance does not exceed the mean. A normal lets probability leak below zero and
 * misprices the right tail for counts.
 */
export function negBinomOverProb(mu: number, sd: number, line: number): number {
  if (!Number.isFinite(mu) || mu <= 0) return 0;
  const variance = Number.isFinite(sd) && sd > 0 ? sd * sd : mu;
  const kMax = Math.min(Math.max(0, Math.floor(line)), 200);
  if (variance <= mu + 1e-9) {
    let cdf = 0;
    let term = Math.exp(-mu);
    for (let k = 0; k <= kMax; k++) {
      cdf += term;
      term *= mu / (k + 1);
    }
    return clamp(1 - cdf, 0, 1);
  }
  const r = (mu * mu) / (variance - mu);
  const p = r / (r + mu);
  const logOneMinusP = Math.log(1 - p);
  let cdf = 0;
  for (let k = 0; k <= kMax; k++) {
    cdf += Math.exp(logGamma(k + r) - logGamma(r) - logGamma(k + 1) + r * Math.log(p) + k * logOneMinusP);
  }
  return clamp(1 - cdf, 0, 1);
}

function logGamma(x: number): number {
  // Lanczos approximation (g = 7, n = 9).
  const coef = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  const z = x - 1;
  let a = coef[0];
  for (let i = 1; i < coef.length; i++) a += coef[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Student-t CDF (symmetric, heavy tails) used for team margins so extremes are not overconfident. */
export function studentTCdf(x: number, df = 8): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const z = Math.abs(x);
  if (z === 0) return 0.5;
  const logNorm = logGamma((df + 1) / 2) - 0.5 * Math.log(df * Math.PI) - logGamma(df / 2);
  const pdf = (t: number) => Math.exp(logNorm - ((df + 1) / 2) * Math.log(1 + (t * t) / df));
  // Simpson integration of the density from 0 to |x|; cap the integration range where the tail is negligible.
  const upper = Math.min(z, 1e4);
  const steps = 128;
  const h = upper / steps;
  let sum = pdf(0) + pdf(upper);
  for (let i = 1; i < steps; i++) sum += pdf(i * h) * (i % 2 === 0 ? 2 : 4);
  const cdf = 0.5 + (h / 3) * sum;
  return x >= 0 ? cdf : 1 - cdf;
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
