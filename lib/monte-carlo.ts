import { clamp, poissonPmf } from "./math";

/** Deterministic seeded PRNG so simulations are reproducible from a fixture key. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(text: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export function normalSample(rng: () => number, mean = 0, sd = 1): number {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function samplePoisson(rng: () => number, lambda: number): number {
  const l = Math.exp(-Math.max(0, lambda));
  let k = 0, p = 1;
  do {
    k++;
    p *= rng();
  } while (p > l && k < 30);
  return k - 1;
}

export interface FootballSimulation {
  samples: number;
  homeWin: number;
  draw: number;
  awayWin: number;
  over25: number;
  btts: number;
  meanHome: number;
  meanAway: number;
}

/**
 * Simulate football scorelines from the Dixon-Coles adjusted score distribution
 * (same low-score correction used in the analytic matrix).
 */
export function simulateFootball(lh: number, la: number, rho = 0, n = 1500, seed = 1): FootballSimulation {
  const rng = mulberry32(seed);
  const maxG = 8;
  const grid: number[] = [];
  let sum = 0;
  for (let i = 0; i <= maxG; i++) {
    for (let j = 0; j <= maxG; j++) {
      let p = poissonPmf(i, Math.max(0.05, lh)) * poissonPmf(j, Math.max(0.05, la));
      if (i === 0 && j === 0) p *= Math.max(0, 1 - lh * la * rho);
      else if (i === 0 && j === 1) p *= Math.max(0, 1 + lh * rho);
      else if (i === 1 && j === 0) p *= Math.max(0, 1 + la * rho);
      else if (i === 1 && j === 1) p *= Math.max(0, 1 - rho);
      sum += p;
      grid.push(p);
    }
  }
  const cdf: number[] = [];
  let acc = 0;
  for (const p of grid) {
    acc += p / sum;
    cdf.push(acc);
  }
  let homeWin = 0, draw = 0, awayWin = 0, over25 = 0, btts = 0, totalHome = 0, totalAway = 0;
  for (let s = 0; s < n; s++) {
    const u = rng();
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.floor(lo / (maxG + 1)), j = lo % (maxG + 1);
    totalHome += i;
    totalAway += j;
    if (i > j) homeWin++;
    else if (i === j) draw++;
    else awayWin++;
    if (i + j > 2.5) over25++;
    if (i > 0 && j > 0) btts++;
  }
  return {
    samples: n,
    homeWin: homeWin / n,
    draw: draw / n,
    awayWin: awayWin / n,
    over25: over25 / n,
    btts: btts / n,
    meanHome: totalHome / n,
    meanAway: totalAway / n,
  };
}

export interface BasketballSimulation {
  samples: number;
  homeWin: number;
  meanMargin: number;
  meanTotal: number;
  totalP10: number;
  totalP90: number;
}

/** Simulate final margins and totals from the normal team model. */
/** Simulate final margins and totals from the normal team model (or multivariate Student-t when df > 0). */
export function simulateBasketball(args: {
  marginMean: number; marginSd: number; totalMean: number; totalSd: number;
  n?: number; seed?: number; totalMarginCorrelation?: number;
  /** Student-t degrees of freedom; adds realistic upset/blowout tails. 0 keeps the Gaussian model. */
  df?: number;
}): BasketballSimulation {
  const n = args.n ?? 1500;
  const rng = mulberry32(args.seed ?? 1);
  const rho = clamp(args.totalMarginCorrelation ?? 0.08, -0.9, 0.9);
  const df = Math.max(0, Math.floor(args.df ?? 0));
  const totals: number[] = [];
  let homeWins = 0, marginSum = 0, totalSum = 0;
  for (let s = 0; s < n; s++) {
    const z1 = normalSample(rng);
    const z2 = normalSample(rng);
    const zTotal = z1;
    const zMargin = rho * z1 + Math.sqrt(1 - rho * rho) * z2;
    let tailScale = 1;
    if (df > 0) {
      let chi2 = 0;
      for (let d = 0; d < df; d++) chi2 += Math.pow(normalSample(rng), 2);
      tailScale = Math.sqrt(df / Math.max(chi2, 1e-9));
    }
    const margin = args.marginMean + args.marginSd * zMargin * tailScale;
    const total = args.totalMean + args.totalSd * zTotal * tailScale;
    totals.push(total);
    marginSum += margin;
    totalSum += total;
    if (margin > 0) homeWins++;
  }
  totals.sort((a, b) => a - b);
  const q = (p: number) => totals[Math.min(n - 1, Math.max(0, Math.floor(p * n)))];
  return {
    samples: n,
    homeWin: homeWins / n,
    meanMargin: marginSum / n,
    meanTotal: totalSum / n,
    totalP10: q(0.1),
    totalP90: q(0.9),
  };
}

/** Cholesky decomposition of a covariance matrix; zero rows fall back to independent normals. */
export function cholesky(cov: number[][]): number[][] {
  const k = cov.length;
  const L: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < k; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = cov[i][j];
      for (let m = 0; m < j; m++) sum -= L[i][m] * L[j][m];
      if (i === j) L[i][j] = Math.sqrt(Math.max(sum, 1e-9));
      else L[i][j] = sum / L[j][j];
    }
  }
  return L;
}

export interface PlayerSimulation {
  samples: number;
  /** Simulated probability each stat exceeds its line (null when no line supplied). */
  overProb: (number | null)[];
  mean: number[];
}

/**
 * Simulate correlated player stats from a multivariate normal distribution.
 * Uses the fitted covariance from the player's own game logs.
 */
export function simulatePlayerStats(args: {
  means: number[];
  covariance: number[][];
  lines?: (number | null)[];
  n?: number;
  seed?: number;
}): PlayerSimulation {
  const n = args.n ?? 2000;
  const rng = mulberry32(args.seed ?? 1);
  const k = args.means.length;
  const L = cholesky(args.covariance);
  const hits = new Array<number>(k).fill(0);
  const sums = new Array<number>(k).fill(0);
  for (let s = 0; s < n; s++) {
    const z: number[] = [];
    for (let i = 0; i < k; i++) z.push(normalSample(rng));
    for (let i = 0; i < k; i++) {
      let x = args.means[i];
      for (let j = 0; j <= i; j++) x += L[i][j] * z[j];
      sums[i] += x;
      const line = args.lines?.[i] ?? null;
      if (line !== null && x > line) hits[i]++;
    }
  }
  return {
    samples: n,
    overProb: args.means.map((_, i) => (args.lines?.[i] ?? null) !== null ? hits[i] / n : null),
    mean: sums.map((x) => x / n),
  };
}
