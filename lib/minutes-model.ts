import { clamp } from "./math";
import { blowoutMinutesFactor, restMinutesFactor } from "./market-edges";

export interface MinutesInput {
  recentMinutes: number[];
  seasonMean: number;
  isStarter?: boolean;
  restDays?: number | null;
  predMargin?: number;
}

export interface MinutesForecast {
  expected: number;
  sd: number;
  low: number;
  high: number;
  factors: { recency: number; role: number; rest: number; script: number };
}

/**
 * Dedicated minutes forecast, separate from scoring efficiency:
 * recency-weighted minutes with a season prior, a starter/bench role factor,
 * rest impact and blowout script risk.
 */
export function forecastMinutes(input: MinutesInput): MinutesForecast {
  const recent = input.recentMinutes.filter((m) => Number.isFinite(m) && m >= 0);
  const prior = Math.max(0, input.seasonMean || 0) || 20;
  let expected = prior;
  let recency = 1;
  let sd = prior * 0.18;
  if (recent.length >= 3) {
    const decay = 0.88;
    let wSum = 0, mSum = 0;
    for (let i = recent.length - 1; i >= 0; i--) {
      const w = Math.pow(decay, recent.length - 1 - i);
      wSum += w;
      mSum += w * recent[i];
    }
    const ewma = mSum / wSum;
    const weight = recent.length / (recent.length + 5);
    expected = weight * ewma + (1 - weight) * prior;
    recency = prior > 0 ? ewma / prior : 1;
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const variance = recent.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, recent.length - 1);
    sd = Math.sqrt(variance) * 0.7 + prior * 0.08;
  }
  const role = input.isStarter ? 1.04 : 0.97;
  expected *= role;
  const rest = restMinutesFactor(input.restDays ?? null);
  expected *= rest;
  const script = 1 + (blowoutMinutesFactor(input.predMargin ?? 0) - 1) * (input.isStarter ? 0.75 : 0.25);
  expected *= script;
  expected = clamp(expected, 4, 42);
  const low = clamp(expected - 1.28 * sd, 0, 44);
  const high = clamp(expected + 1.28 * sd, 0, 44);
  return { expected, sd, low, high, factors: { recency, role, rest, script } };
}
