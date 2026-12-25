export function impliedProb(decimal: number | null | undefined): number | null {
  if (decimal === null || decimal === undefined || !Number.isFinite(decimal) || decimal <= 1) return null;
  return 1 / decimal;
}

/**
 * Power-method no-vig fair probabilities: find k such that sum((1/odd_i)^k) = 1,
 * then p_i = (1/odd_i)^k. Reduces to proportional no-vig for a two-way market,
 * and corrects favourite-longshot bias on three-way markets.
 */
export function powerNoVig(decimals: (number | null | undefined)[]): (number | null)[] {
  const raw = decimals.map((d) => impliedProb(d));
  if (raw.some((r) => r === null)) return raw.map(() => null);
  const imp = raw as number[];
  const sum = imp.reduce((a, b) => a + b, 0);
  if (sum <= 0) return imp.map(() => null);
  if (imp.length <= 2) return imp.map((r) => r / sum);
  let lo = 0.2;
  let hi = 3;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const s = imp.reduce((a, r) => a + Math.pow(r, mid), 0);
    if (s > 1) lo = mid;
    else hi = mid;
  }
  const k = (lo + hi) / 2;
  const ps = imp.map((r) => Math.pow(r, k));
  const tot = ps.reduce((a, b) => a + b, 0);
  return ps.map((p) => p / tot);
}

export function fairOdds(prob: number): number | null {
  if (!Number.isFinite(prob) || prob <= 0 || prob >= 1) return null;
  return 1 / prob;
}

/** Expected value per unit staked at decimal odds; `prob` is conditional on no push, a push returns the stake. */
export function expectedValue(prob: number, decimal: number | null | undefined, pushProb = 0): number | null {
  if (decimal === null || decimal === undefined || !Number.isFinite(decimal) || decimal <= 1) return null;
  const push = Math.max(0, Math.min(1, pushProb));
  return (1 - push) * (prob * decimal - 1);
}

export function kellyFraction(prob: number, decimal: number | null | undefined): number {
  if (decimal === null || decimal === undefined || !Number.isFinite(decimal) || decimal <= 1) return 0;
  const b = decimal - 1;
  if (b <= 0) return 0;
  const f = (prob * b - (1 - prob)) / b;
  return Math.max(0, f);
}

export function fractionalKelly(prob: number, decimal: number | null | undefined, fraction = 0.25, cap = 0.05): number {
  const k = kellyFraction(prob, decimal) * fraction;
  return Math.min(cap, Math.max(0, k));
}

export function logit(p: number): number {
  const c = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(c / (1 - c));
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function plattCalibrate(p: number, a: number, b: number): number {
  return sigmoid(a + b * logit(p));
}

export type MovementDirection = "toward" | "against" | "flat" | "unknown";

export interface MarketMovement {
  openingProb: number | null;
  currentProb: number | null;
  delta: number | null;
  direction: MovementDirection;
}

export function marketMovement(openingDecimal: number | null | undefined, currentDecimal: number | null | undefined, openingProb?: number | null, currentProb?: number | null): MarketMovement {
  const op = openingProb ?? impliedProb(openingDecimal);
  const cp = currentProb ?? impliedProb(currentDecimal);
  if (op === null || cp === null) return { openingProb: op, currentProb: cp, delta: null, direction: "unknown" };
  const delta = cp - op;
  const direction: MovementDirection = Math.abs(delta) < 0.005 ? "flat" : delta > 0 ? "toward" : "against";
  return { openingProb: op, currentProb: cp, delta, direction };
}

/** Standard error of a binomial proportion with a floor for model error. */
export function probabilityUncertainty(p: number, n: number | null | undefined, floor = 0.03): number {
  const eff = Math.max(10, n ?? 30);
  return Math.max(floor, Math.sqrt((p * (1 - p)) / eff));
}
