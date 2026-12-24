/**
 * Model governor: the model-bot's self-audit layer. It compares each sport's
 * recent settled record with its earlier record and turns that evidence into a
 * bounded trust multiplier. Small samples never move trust; sustained
 * regression or overconfidence lowers it, and the decision layer uses that
 * trust to temper probabilities and withhold Strong tips.
 */
import type { Prediction, Sport } from "./ledger";
import { classifyLoss, summariseAutopsy, type AutopsySummary } from "./loss-autopsy";

export const GOVERNED_SPORTS: readonly Sport[] = ["football", "basketball", "mlb", "tennis"];

export type GovernorStatus = "insufficient" | "stable" | "watch" | "shrink";
export type GovernorOverallStatus = "insufficient" | "clear" | "watch" | "adjusting";

export interface GovernorVerdict {
  key: string;
  sport: Sport;
  marketGroup: string | null;
  status: GovernorStatus;
  /** 0.6 to 1.0; multiply confidence in the model's distance from 50/50. */
  trust: number;
  n: number;
  recentN: number;
  baselineN: number;
  brier: number | null;
  recentBrier: number | null;
  baselineBrier: number | null;
  deltaBrier: number | null;
  /** Average stated probability minus actual hit rate in the recent window (positive means overconfident). */
  calibrationBias: number | null;
  /** Recency-weighted Brier inside the recent window (older results fade out). */
  weightedBrier?: number | null;
  /** Closing line value evidence: priced settled rows and mean (closing implied - price taken). */
  clvN?: number;
  meanClv?: number | null;
  /** Why recent losses happened, from the loss autopsy. */
  autopsy?: AutopsySummary;
  reason: string;
}

export interface ModelGovernorReport {
  generatedAt: string;
  windowDays: number;
  minSample: number;
  status: GovernorOverallStatus;
  trust: number;
  message: string;
  sports: Record<Sport, GovernorVerdict>;
  /** Per market-group verdicts; live decisions use the group trust when it has enough evidence. */
  groups: Record<string, GovernorVerdict>;
}

interface Sample {
  sport: Sport;
  marketGroup: string;
  prob: number;
  outcome: number;
  at: number;
  predictedAt: string;
  matchDate: string;
  rawProb: number;
  calibratedProb: number | null;
  oddsDecimal: number | null;
  oddsImplied: number | null;
  closingOddsDecimal: number | null;
  closingOddsImplied: number | null;
  line: number | null;
  actualValue: number | null;
}

interface Stats {
  n: number;
  brier: number | null;
  bias: number | null;
  weightedBrier: number | null;
}

const RECENCY_HALF_LIFE_DAYS = 14;

export const GOVERNOR_DEFAULTS = {
  windowDays: 30,
  minSample: 30,
  watchDelta: 0.01,
  shrinkDelta: 0.03,
  watchBias: 0.04,
  shrinkBias: 0.08,
  watchBrier: 0.23,
  shrinkBrier: 0.27,
  minTrust: 0.6,
} as const;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round4 = (x: number) => Math.round(x * 10000) / 10000;
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const SPORT_LABELS: Record<Sport, string> = { football: "Football", basketball: "Basketball", mlb: "MLB", tennis: "Tennis" };

function isGovernedSport(sport: string): sport is Sport {
  return (GOVERNED_SPORTS as readonly string[]).includes(sport);
}

function settledSamples(rows: Prediction[]): Sample[] {
  const out: Sample[] = [];
  for (const p of rows) {
    if (p.settledAt === null || p.outcome === null || !isGovernedSport(p.sport)) continue;
    const prob = p.calibratedProb ?? p.rawProb;
    const at = Date.parse(p.predictedAt);
    if (!Number.isFinite(p.outcome) || p.outcome < 0 || p.outcome > 1) continue;
    if (!Number.isFinite(prob) || prob <= 0 || prob >= 1 || !Number.isFinite(at)) continue;
    out.push({
      sport: p.sport,
      marketGroup: p.marketGroup || "unknown",
      prob,
      outcome: p.outcome,
      at,
      predictedAt: p.predictedAt,
      matchDate: p.matchDate,
      rawProb: p.rawProb,
      calibratedProb: p.calibratedProb ?? null,
      oddsDecimal: p.oddsDecimal ?? null,
      oddsImplied: p.oddsImplied ?? null,
      closingOddsDecimal: p.closingOddsDecimal ?? null,
      closingOddsImplied: p.closingOddsImplied ?? null,
      line: p.line ?? null,
      actualValue: p.actualValue ?? null,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

function stats(rows: Sample[], nowMs?: number): Stats {
  if (!rows.length) return { n: 0, brier: null, bias: null, weightedBrier: null };
  let brier = 0;
  let bias = 0;
  let wSum = 0;
  let wBrier = 0;
  const halfLifeMs = RECENCY_HALF_LIFE_DAYS * 24 * 3600 * 1000;
  for (const r of rows) {
    brier += (r.prob - r.outcome) ** 2;
    bias += r.prob - r.outcome;
    const age = nowMs !== undefined ? Math.max(0, nowMs - r.at) : 0;
    const w = Math.exp(-Math.LN2 * age / halfLifeMs);
    wSum += w;
    wBrier += w * (r.prob - r.outcome) ** 2;
  }
  return {
    n: rows.length,
    brier: brier / rows.length,
    bias: bias / rows.length,
    weightedBrier: wSum > 0 ? wBrier / wSum : null,
  };
}

function clvStats(rows: Sample[]): { n: number; meanClv: number | null } {
  let n = 0;
  let sum = 0;
  for (const r of rows) {
    const taken = r.oddsImplied ?? (r.oddsDecimal && r.oddsDecimal > 1 ? 1 / r.oddsDecimal : null);
    const closing = r.closingOddsImplied ?? (r.closingOddsDecimal && r.closingOddsDecimal > 1 ? 1 / r.closingOddsDecimal : null);
    if (taken === null || closing === null) continue;
    if (!Number.isFinite(taken) || !Number.isFinite(closing)) continue;
    sum += closing - taken;
    n++;
  }
  return { n, meanClv: n > 0 ? round4(sum / n) : null };
}

function autopsyFor(rows: Sample[], now: Date, windowDays: number): AutopsySummary {
  const cutoff = now.getTime() - windowDays * 24 * 3600 * 1000;
  const recent = rows.filter((r) => r.at >= cutoff);
  const entries = recent.map((r) => classifyLoss(r)).filter((x) => x !== null) as NonNullable<ReturnType<typeof classifyLoss>>[];
  return summariseAutopsy(entries, windowDays, entries);
}

/** Group-level trust for live decisions, falling back to sport trust when the group lacks evidence. */
export function trustForGroup(report: ModelGovernorReport | null | undefined, sport: Sport, marketGroup: string | null | undefined): number {
  if (!report) return 1;
  if (marketGroup) {
    const g = report.groups[`${sport}:${marketGroup}`];
    if (g && g.status !== "insufficient") return g.trust;
  }
  return report.sports[sport]?.trust ?? 1;
}

function verdictFor(
  key: string,
  sport: Sport,
  marketGroup: string | null,
  samples: Sample[],
  now: Date,
  windowDays: number,
  minSample: number,
): GovernorVerdict {
  const cutoff = now.getTime() - windowDays * 24 * 3600 * 1000;
  const recentRows = samples.filter((s) => s.at >= cutoff);
  const baselineRows = samples.filter((s) => s.at < cutoff);
  const recent = stats(recentRows, now.getTime());
  const baseline = stats(baselineRows, now.getTime());
  const all = stats(samples, now.getTime());
  const deltaBrier = recent.brier !== null && baseline.brier !== null ? round4(recent.brier - baseline.brier) : null;
  const calibrationBias = recent.bias !== null ? round4(recent.bias) : null;
  const clv = clvStats(recentRows);
  const autopsy = autopsyFor(samples, now, windowDays);
  const base = {
    key,
    sport,
    marketGroup,
    n: samples.length,
    recentN: recent.n,
    baselineN: baseline.n,
    brier: all.brier === null ? null : round4(all.brier),
    recentBrier: recent.brier === null ? null : round4(recent.brier),
    baselineBrier: baseline.brier === null ? null : round4(baseline.brier),
    deltaBrier,
    calibrationBias,
    weightedBrier: recent.weightedBrier === null ? null : round4(recent.weightedBrier),
    clvN: clv.n,
    meanClv: clv.meanClv,
    autopsy,
  };

  // Closing-line evidence can flag bad pricing even before enough results accumulate.
  const clvStaleFlag = clv.n >= 15 && clv.meanClv !== null && clv.meanClv <= -0.02;
  const clvStaleSeverity = clvStaleFlag && clv.meanClv !== null
    ? clamp((-clv.meanClv - 0.01) / 0.04, 0, 1)
    : 0;

  if (recent.n < minSample || baseline.n < minSample || deltaBrier === null || calibrationBias === null || recent.brier === null) {
    if (clvStaleFlag) {
      const trust = round3(clamp(1 - 0.12 * clvStaleSeverity, GOVERNOR_DEFAULTS.minTrust, 1));
      return {
        ...base,
        status: "watch",
        trust,
        reason: `Closing-line value averages ${(clv.meanClv! * 100).toFixed(1)} points worse than the close across ${clv.n} priced picks; trust tempered to ${Math.round(trust * 100)}% until prices improve.`,
      };
    }
    return {
      ...base,
      status: "insufficient",
      trust: 1,
      reason: `Only ${recent.n} recent and ${baseline.n} earlier settled predictions; at least ${minSample} of each are needed before trust changes.`,
    };
  }

  const shrink = deltaBrier > GOVERNOR_DEFAULTS.shrinkDelta
    || calibrationBias > GOVERNOR_DEFAULTS.shrinkBias
    || recent.brier > GOVERNOR_DEFAULTS.shrinkBrier;
  const watch = deltaBrier > GOVERNOR_DEFAULTS.watchDelta
    || calibrationBias > GOVERNOR_DEFAULTS.watchBias
    || recent.brier > GOVERNOR_DEFAULTS.watchBrier
    || clvStaleFlag;

  const driftSeverity = clamp((deltaBrier - GOVERNOR_DEFAULTS.watchDelta) / 0.11, 0, 1);
  const biasSeverity = clamp((calibrationBias - 0.03) / 0.12, 0, 1);
  const poorSeverity = clamp((recent.brier - 0.22) / 0.12, 0, 1);
  const evidenceWeight = clamp(Math.min(recent.n, baseline.n) / (2 * minSample), 0.75, 1);
  // Variance-led losses (beat the close, lost anyway) deserve less penalty; model-error-led losses deserve more.
  const autopsyWeight = autopsy.verdict === "variance_led" ? 0.75
    : autopsy.verdict === "model_error_led" ? 1.2
    : 1;
  const clvWeight = clv.meanClv !== null && clv.n >= 15
    ? (clv.meanClv > 0.015 ? 0.75 : clv.meanClv < -0.02 ? 1.2 : 1)
    : 1;
  const reduction = (0.45 * driftSeverity + 0.25 * biasSeverity + 0.2 * poorSeverity + 0.12 * clvStaleSeverity)
    * evidenceWeight * autopsyWeight * clvWeight;
  const trust = round3(clamp(1 - reduction, GOVERNOR_DEFAULTS.minTrust, 1));

  let status: GovernorStatus;
  if (shrink) status = "shrink";
  else if (watch) status = "watch";
  else status = "stable";

  let reason: string;
  if (trust < 0.999) {
    const drivers: string[] = [];
    if (deltaBrier > GOVERNOR_DEFAULTS.watchDelta) drivers.push(`recent prediction error is ${deltaBrier.toFixed(3)} worse than the earlier record`);
    if (calibrationBias > GOVERNOR_DEFAULTS.watchBias) drivers.push(`stated probabilities average ${(calibrationBias * 100).toFixed(1)} points too high`);
    if (recent.brier > GOVERNOR_DEFAULTS.watchBrier) drivers.push(`recent Brier is ${recent.brier.toFixed(3)}`);
    if (clvStaleFlag && clv.meanClv !== null) drivers.push(`closing-line value averages ${(clv.meanClv * 100).toFixed(1)} points worse than the close`);
    if (autopsy.verdict === "model_error_led") drivers.push("loss autopsy points to high-confidence model misses");
    if (autopsy.verdict === "variance_led") drivers.push("loss autopsy shows most losses were variance, so the penalty is reduced");
    reason = `${drivers.join("; ")}. Trust tempered to ${Math.round(trust * 100)}% until results recover.`;
  } else if (status === "watch") {
    reason = "Early warning sign in the recent record; no probability adjustment yet.";
  } else {
    reason = "Recent accuracy and stated probabilities are within tolerance of the earlier record.";
  }
  return { ...base, status, trust, reason };
}

export function governedProbability(prob: number, trust: number): number {
  const t = clamp(trust, GOVERNOR_DEFAULTS.minTrust, 1);
  const p = clamp(prob, 0.001, 0.999);
  if (t >= 1) return p;
  return clamp(0.5 + (p - 0.5) * t, 0.001, 0.999);
}

export function buildModelGovernance(
  rows: Prediction[],
  now = new Date(),
  opts: { windowDays?: number; minSample?: number } = {},
): ModelGovernorReport {
  const windowDays = opts.windowDays ?? GOVERNOR_DEFAULTS.windowDays;
  const minSample = opts.minSample ?? GOVERNOR_DEFAULTS.minSample;
  const samples = settledSamples(rows);

  const sports = {} as Record<Sport, GovernorVerdict>;
  for (const sport of GOVERNED_SPORTS) {
    sports[sport] = verdictFor(sport, sport, null, samples.filter((s) => s.sport === sport), now, windowDays, minSample);
  }

  const groups: Record<string, GovernorVerdict> = {};
  const keys = [...new Set(samples.map((s) => `${s.sport}:${s.marketGroup}`))];
  for (const key of keys) {
    const [sport, ...rest] = key.split(":");
    const marketGroup = rest.join(":") || "unknown";
    groups[key] = verdictFor(key, sport as Sport, marketGroup, samples.filter((s) => `${s.sport}:${s.marketGroup}` === key), now, windowDays, minSample);
  }

  const all = Object.values(sports);
  const worstShrink = all.filter((v) => v.status === "shrink").sort((a, b) => a.trust - b.trust)[0] ?? null;
  const watching = all.filter((v) => v.status === "watch");
  const withEvidence = all.filter((v) => v.status !== "insufficient");
  let status: GovernorOverallStatus;
  if (worstShrink) status = "adjusting";
  else if (watching.length) status = "watch";
  else if (!withEvidence.length) status = "insufficient";
  else status = "clear";

  const trust = round3(Math.min(...all.map((v) => v.trust)));
  let message: string;
  if (worstShrink) {
    message = `${SPORT_LABELS[worstShrink.sport]} trust is tempered to ${Math.round(worstShrink.trust * 100)}% after recent results underperformed.`;
  } else if (watching.length) {
    message = `Early warning signs in ${watching.map((v) => SPORT_LABELS[v.sport]).join(", ")}; no probability adjustment yet.`;
  } else if (status === "insufficient") {
    message = `Needs at least ${minSample} settled predictions in both windows before any sport's trust can be adjusted.`;
  } else {
    message = "Every sport with enough settled results is within tolerance of its earlier record.";
  }

  return { generatedAt: now.toISOString(), windowDays, minSample, status, trust, message, sports, groups };
}
