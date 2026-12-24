/**
 * Loss autopsy: explains each settled miss instead of treating every loss as a
 * model failure. A pick that beat the closing price and lost was variance; a
 * pick that took a stale price or moved after the pick was a process problem;
 * a high-confidence miss with no price excuse is model error.
 */
export type LossCause = "variance" | "stale_price" | "news_shock" | "model_error";

export interface AutopsyInput {
  predictedAt: string;
  matchDate: string;
  outcome: number | null;
  calibratedProb?: number | null;
  rawProb: number;
  oddsDecimal?: number | null;
  oddsImplied?: number | null;
  closingOddsDecimal?: number | null;
  closingOddsImplied?: number | null;
  line?: number | null;
  actualValue?: number | null;
}

export interface AutopsyEntry {
  cause: LossCause;
  clv: number | null;
  leadHours: number | null;
  miss: number | null;
  reason: string;
}

export interface AutopsySummary {
  windowDays: number;
  losses: number;
  byCause: Record<LossCause, number>;
  shares: Record<LossCause, number>;
  clvN: number;
  meanClv: number | null;
  /** Dominant cause when there is enough evidence; "mixed" / "insufficient" otherwise. */
  verdict: "variance_led" | "process_problem" | "model_error_led" | "mixed" | "insufficient";
  message: string;
  bySport?: Record<string, { losses: number; model_error: number; variance: number; process: number }>;
}

function computedClv(p: AutopsyInput): number | null {
  const taken = p.oddsImplied ?? (p.oddsDecimal && p.oddsDecimal > 1 ? 1 / p.oddsDecimal : null);
  const closing = p.closingOddsImplied ?? (p.closingOddsDecimal && p.closingOddsDecimal > 1 ? 1 / p.closingOddsDecimal : null);
  if (taken === null || taken === undefined || closing === null || closing === undefined) return null;
  if (!Number.isFinite(taken) || !Number.isFinite(closing)) return null;
  return closing - taken;
}

/** Positive CLV means the price taken was better than the closing price. */
export function classifyLoss(p: AutopsyInput): AutopsyEntry | null {
  if (p.outcome === null || p.outcome > 0.125) return null;
  const clv = computedClv(p);
  const matchMs = Date.parse(p.matchDate);
  const predMs = Date.parse(p.predictedAt);
  const leadHours = Number.isFinite(matchMs) && Number.isFinite(predMs) ? (matchMs - predMs) / 3600000 : null;
  const prob = p.calibratedProb ?? p.rawProb;
  const miss = p.line !== null && p.line !== undefined && p.actualValue !== null && p.actualValue !== undefined
    ? Math.abs(p.actualValue - p.line)
    : null;

  if (clv !== null) {
    if (clv >= 0) {
      return { cause: "variance", clv, leadHours, miss, reason: `Lost despite beating the closing price by ${(clv * 100).toFixed(1)} points (variance, not a bad price).` };
    }
    if (clv <= -0.03 && (leadHours === null || leadHours >= 12)) {
      return { cause: "news_shock", clv, leadHours, miss, reason: `Line moved ${(Math.abs(clv) * 100).toFixed(1)} points against the pick after an early selection; late team/player news was the driver.` };
    }
    if (clv <= -0.02) {
      return { cause: "stale_price", clv, leadHours, miss, reason: `Price taken was ${(Math.abs(clv) * 100).toFixed(1)} points worse than the closing price; we were late to a line move.` };
    }
    return { cause: "variance", clv, leadHours, miss, reason: "Lost with a price close to the closing line; treated as variance." };
  }

  if (miss !== null && prob >= 0.68 && miss >= 2) {
    return { cause: "model_error", clv, leadHours, miss, reason: `High-confidence pick (${Math.round(prob * 100)}%) missed by ${miss.toFixed(1)} points with no price signal; model error.` };
  }
  if (prob >= 0.72) {
    return { cause: "model_error", clv, leadHours, miss, reason: `Strong pick (${Math.round(prob * 100)}%) lost with no closing price recorded; counted as model error until CLV is available.` };
  }
  return { cause: "variance", clv, leadHours, miss, reason: "Moderate-confidence pick lost; no price evidence against it, treated as variance." };
}

/** Summarise all recent settled losses across sports, newest 30 days by default. */
export function buildAutopsy(
  rows: Array<AutopsyInput & { settledAt?: string | null; sport?: string }>,
  now = new Date(),
  windowDays = 30,
): AutopsySummary {
  const cutoff = now.getTime() - windowDays * 24 * 3600 * 1000;
  const entries: AutopsyEntry[] = [];
  const bySport: Record<string, { losses: number; model_error: number; variance: number; process: number }> = {};
  for (const r of rows) {
    if (r.outcome === null || r.outcome > 0.125) continue;
    const settledMs = r.settledAt ? Date.parse(r.settledAt) : Date.parse(r.matchDate);
    if (Number.isFinite(settledMs) && settledMs < cutoff) continue;
    const entry = classifyLoss(r);
    if (!entry) continue;
    entries.push(entry);
    if (r.sport) {
      const s = bySport[r.sport] ?? (bySport[r.sport] = { losses: 0, model_error: 0, variance: 0, process: 0 });
      s.losses++;
      if (entry.cause === "model_error") s.model_error++;
      else if (entry.cause === "variance") s.variance++;
      else s.process++;
    }
  }
  return { ...summariseAutopsy(entries, windowDays, entries), bySport } as AutopsySummary;
}

export function summariseAutopsy(
  items: AutopsyEntry[],
  windowDays: number,
  lossesWithClv: Array<{ clv: number | null }> = [],
): AutopsySummary {
  const byCause: Record<LossCause, number> = { variance: 0, stale_price: 0, news_shock: 0, model_error: 0 };
  for (const item of items) byCause[item.cause]++;
  const losses = items.length;
  const shares = Object.fromEntries(
    (Object.keys(byCause) as LossCause[]).map((k) => [k, losses > 0 ? byCause[k] / losses : 0]),
  ) as Record<LossCause, number>;
  const clvValues = lossesWithClv.map((x) => x.clv).filter((x): x is number => x !== null && Number.isFinite(x));
  const meanClv = clvValues.length ? clvValues.reduce((a, b) => a + b, 0) / clvValues.length : null;
  const clvN = clvValues.length;

  let verdict: AutopsySummary["verdict"] = "insufficient";
  let message = `Only ${losses} settled losses in the last ${windowDays} days; at least 8 are needed before classifying the cause.`;
  if (losses >= 8) {
    if (shares.model_error >= 0.4) {
      verdict = "model_error_led";
      message = `${Math.round(shares.model_error * 100)}% of recent losses were high-confidence misses without a price excuse; the model is the main driver.`;
    } else if (shares.stale_price + shares.news_shock >= 0.35) {
      verdict = "process_problem";
      message = `${Math.round((shares.stale_price + shares.news_shock) * 100)}% of recent losses came from lines moving after the pick was made; prices/timing are the main driver.`;
    } else if (shares.variance >= 0.5) {
      verdict = "variance_led";
      message = `${Math.round(shares.variance * 100)}% of recent losses were variance or beat the closing price; no process change is warranted.`;
    } else {
      verdict = "mixed";
      message = "Recent losses are split between variance, price timing and model error.";
    }
  }
  return { windowDays, losses, byCause, shares, clvN, meanClv, verdict, message };
}
