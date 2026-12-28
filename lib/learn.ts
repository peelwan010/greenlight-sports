/**
 * Self-tuning learner: every run compares the current champion settings with a
 * challenger (fitted Platt calibration + a new Strong-tip probability threshold)
 * on a chronological train/holdout split of settled predictions. A challenger
 * is promoted only when it beats the champion's hit rate on the holdout by a
 * clear margin without collapsing coverage; otherwise the champion is kept.
 */
import { fitPlatt, applyPlatt, type Bin, type PlattModel } from "./calibration";
import {
  calibrateBasketballTeam, calibrateFootball, loadSettings, recentExperiments,
  saveExperiment, saveSettings, segmentSettings, type ModelSettings, type SegmentSettings,
} from "./model-settings";
import { calibratedPropProb, propSegmentKey, type BballStat } from "./basketball";
import type { D1Like } from "./ledger-store";
import { excludeInvalidPredictionsSql } from "./prediction-flags";

export type GroupKey = "football" | "basketball_team" | "basketball_prop";

export interface SettledRow {
  id: string;
  sport: string;
  selectionKey: string;
  stat: string | null;
  playerId?: string | null;
  marketGroup?: string | null;
  oddsImplied?: number | null;
  rawProb: number;
  outcome: number;
  predictedAt: string;
}

export interface GroupMetrics {
  threshold: number;
  hitRate: number;
  coverage: number;
  brier: number;
  /** Mean log loss over the tips this threshold selects; the primary promotion metric. */
  logLoss: number;
  logLossSe: number;
  calibration: PlattModel | null;
}

export interface GroupResult {
  group: GroupKey;
  accepted: boolean;
  reason?: string;
  champion: GroupMetrics;
  challenger: GroupMetrics;
  total: number;
  train: number;
  validation: number;
  nextThreshold?: number;
  nextCalibration?: PlattModel | null;
}

const MIN_ROWS = 60;
/** Do not spend a retrain run until at least this many new graded results arrived since the last one. */
export const MIN_NEW_GRADED = 20;
const MIN_VALIDATION = 100;
const MIN_COVERAGE_FRACTION = 0.33;
const MIN_COVERAGE = 40;
const ACCEPT_MARGIN = 0.01;
const ACCEPT_Z = 1.5;
const THRESHOLD_GRID = Array.from({ length: 31 }, (_, i) => Math.round((0.5 + i * 0.01) * 100) / 100);
const VALID_PROP_STATS = new Set(["pts", "reb", "ast", "tpm", "pra"]);

export function groupOf(row: SettledRow): GroupKey | null {
  if (row.sport === "football") return "football";
  if (row.sport === "basketball") {
    if (row.playerId || row.stat) return VALID_PROP_STATS.has(String(row.stat)) ? "basketball_prop" : null;
    return "basketball_team";
  }
  return null;
}

export function splitChronological<T extends { predictedAt: string }>(rows: T[], trainFraction = 0.65): { train: T[]; validation: T[] } {
  const sorted = [...rows].sort((a, b) => a.predictedAt.localeCompare(b.predictedAt));
  const cut = Math.max(1, Math.floor(sorted.length * trainFraction));
  return { train: sorted.slice(0, cut), validation: sorted.slice(cut) };
}

function championThreshold(group: GroupKey, settings: ModelSettings): number {
  if (group === "football") return settings.football.greenProb;
  if (group === "basketball_prop") return settings.prop.greenProb;
  return settings.basketballTeam.greenProb;
}

function championProb(group: GroupKey, row: SettledRow, settings: ModelSettings): number {
  if (group === "football") return calibrateFootball(row.rawProb, row.selectionKey, settings);
  if (group === "basketball_prop") return calibratedPropProb(row.stat as BballStat, row.rawProb, settings);
  return calibrateBasketballTeam(row.rawProb, settings);
}

function currentCalibration(group: GroupKey, settings: ModelSettings): PlattModel | null {
  if (group === "football") return settings.calibration.football;
  if (group === "basketball_prop") return settings.calibration.basketballProp;
  return settings.calibration.basketballTeam;
}

function hitStats(rows: SettledRow[], probs: number[], threshold: number) {
  let n = 0;
  let sum = 0;
  let brier = 0;
  let lossSum = 0;
  let lossSq = 0;
  for (let i = 0; i < rows.length; i++) {
    brier += (probs[i] - rows[i].outcome) ** 2;
    if (probs[i] >= threshold) {
      n++;
      sum += rows[i].outcome;
      const q = clamp(probs[i], 1e-6, 1 - 1e-6);
      const loss = -(rows[i].outcome * Math.log(q) + (1 - rows[i].outcome) * Math.log(1 - q));
      lossSum += loss;
      lossSq += loss * loss;
    }
  }
  const logLoss = n ? lossSum / n : 1;
  const logLossSe = n > 1 ? Math.sqrt(Math.max(0, lossSq / n - logLoss * logLoss) / n) : 1;
  return {
    coverage: n,
    hitRate: n ? sum / n : 0,
    brier: rows.length ? brier / rows.length : 0,
    logLoss,
    logLossSe,
  };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** A challenger must lower selected-pick log loss by at least the minimum margin and its standard error. */
function logLossBar(
  challenger: Pick<GroupMetrics, "logLoss" | "logLossSe" | "coverage" | "hitRate">,
  champion: Pick<GroupMetrics, "logLoss" | "logLossSe" | "coverage" | "hitRate">,
): { ok: boolean; margin: number } {
  if (challenger.coverage === 0) return { ok: false, margin: ACCEPT_MARGIN };
  if (champion.coverage === 0) return { ok: challenger.hitRate >= 0.6, margin: 0 };
  const diff = champion.logLoss - challenger.logLoss;
  const se = Math.sqrt(challenger.logLossSe ** 2 + champion.logLossSe ** 2);
  const margin = Math.max(ACCEPT_MARGIN, ACCEPT_Z * se);
  return { ok: diff >= margin, margin };
}

function fitCalibration(rows: SettledRow[]): PlattModel | null {
  const points: Bin[] = rows.map((r) => ({ p: r.rawProb, y: Math.min(1, Math.max(0, r.outcome)) }));
  if (points.length < 40) return null;
  // Pushes (0.5) give no directional signal; drop them from the logistic fit.
  const usable = points.filter((b) => b.y <= 0.25 || b.y >= 0.75);
  if (usable.length < 30 || usable.length < points.length * 0.4) return null;
  const m = fitPlatt(usable, 0.8);
  return { a: round3(clamp(m.a, 0.2, 2.5)), b: round3(clamp(m.b, -1.5, 1.5)) };
}

export function evaluateGroup(
  group: GroupKey,
  rowsInput: SettledRow[],
  settings: ModelSettings,
  minRows = MIN_ROWS,
): GroupResult {
  const rows = rowsInput.filter((r) => Number.isFinite(r.rawProb) && Number.isFinite(r.outcome) && r.outcome >= 0 && r.outcome <= 1);
  const champThreshold = championThreshold(group, settings);
  const champCal = currentCalibration(group, settings);
  const { train, validation } = splitChronological(rows, 0.65);
  const empty: GroupMetrics = { threshold: champThreshold, hitRate: 0, coverage: 0, brier: 1, logLoss: 1, logLossSe: 1, calibration: champCal };
  const base: GroupResult = {
    group, accepted: false, champion: empty, challenger: empty,
    total: rows.length, train: train.length, validation: validation.length,
  };
  if (rows.length < Math.max(MIN_ROWS, minRows)) return { ...base, reason: `insufficient history (${rows.length} settled rows)` };
  if (train.length < 30 || validation.length < MIN_VALIDATION) {
    return { ...base, reason: `insufficient holdout (${train.length} train / ${validation.length} validation)` };
  }

  const trainChampProbs = train.map((r) => championProb(group, r, settings));
  const trainChamp = hitStats(train, trainChampProbs, champThreshold);

  const calibrationCandidates: { model: PlattModel | null }[] = [{ model: null }];
  const fitted = fitCalibration(train);
  if (fitted) {
    // A learned calibration replaces the shipped/default mapping, so it is fitted on raw_prob.
    const fittedProbs = train.map((r) => applyPlatt(fitted, r.rawProb));
    const fittedAll = hitStats(train, fittedProbs, 1);
    if (fittedAll.brier <= trainChamp.brier - 0.002) calibrationCandidates.push({ model: fitted });
  }

  const coverageFloor = Math.max(MIN_COVERAGE, Math.ceil(trainChamp.coverage * MIN_COVERAGE_FRACTION));
  let best: { model: PlattModel | null; threshold: number; hitRate: number; coverage: number; brier: number; logLoss: number } | null = null;
  for (const cand of calibrationCandidates) {
    const probs = cand.model ? train.map((r) => applyPlatt(cand.model as PlattModel, r.rawProb)) : trainChampProbs;
    for (const t of THRESHOLD_GRID) {
      const m = hitStats(train, probs, t);
      if (m.coverage < coverageFloor) continue;
      const better = !best
        || m.logLoss < best.logLoss - 1e-9
        || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && m.hitRate > best.hitRate + 1e-9)
        || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && Math.abs(m.hitRate - best.hitRate) <= 1e-9 && m.coverage > best.coverage)
        || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && Math.abs(m.hitRate - best.hitRate) <= 1e-9 && m.coverage === best.coverage && t < best.threshold);
      if (better && m.brier <= trainChamp.brier + 0.01) {
        best = { model: cand.model, threshold: t, hitRate: m.hitRate, coverage: m.coverage, brier: m.brier, logLoss: m.logLoss };
      }
    }
  }
  if (!best) return { ...base, reason: "no candidate met the coverage floor" };

  // Candidate calibration is applied on top of the champion mapping; store only the fitted Platt model.
  const valChampProbs = validation.map((r) => championProb(group, r, settings));
  const valChallProbs = validation.map((r, i) => (best!.model ? applyPlatt(best!.model, r.rawProb) : valChampProbs[i]));
  const valChamp = hitStats(validation, valChampProbs, champThreshold);
  const valChall = hitStats(validation, valChallProbs, best.threshold);
  const valFloor = Math.max(MIN_COVERAGE, Math.ceil(valChamp.coverage * MIN_COVERAGE_FRACTION));

  const champion: GroupMetrics = { threshold: champThreshold, hitRate: valChamp.hitRate, coverage: valChamp.coverage, brier: valChamp.brier, logLoss: valChamp.logLoss, logLossSe: valChamp.logLossSe, calibration: champCal };
  const challenger: GroupMetrics = { threshold: best.threshold, hitRate: valChall.hitRate, coverage: valChall.coverage, brier: valChall.brier, logLoss: valChall.logLoss, logLossSe: valChall.logLossSe, calibration: best.model ?? champCal };

  let accepted = false;
  let reason: string;
  const beat = logLossBar(valChall, valChamp);
  if (valChall.coverage < valFloor) {
    reason = `challenger coverage ${valChall.coverage} below floor ${valFloor}`;
  } else if (valChamp.coverage === 0) {
    accepted = valChall.coverage >= MIN_COVERAGE && valChall.hitRate >= 0.6;
    reason = accepted ? "champion had no holdout tips; challenger cleared the minimum bar" : "champion had no holdout tips and challenger did not clear 60%";
  } else if (beat.ok && valChall.hitRate >= valChamp.hitRate - 0.02) {
    accepted = true;
    reason = `holdout log loss ${valChall.logLoss.toFixed(3)} beats champion ${valChamp.logLoss.toFixed(3)} by more than the ${beat.margin.toFixed(3)} noise bar (hit rate ${(valChall.hitRate * 100).toFixed(1)}% vs ${(valChamp.hitRate * 100).toFixed(1)}%)`;
  } else if (beat.ok) {
    reason = `holdout log loss improves but hit rate ${(valChall.hitRate * 100).toFixed(1)}% falls more than 2pt below champion ${(valChamp.hitRate * 100).toFixed(1)}%`;
  } else {
    reason = `holdout log loss ${valChall.logLoss.toFixed(3)} did not beat champion ${valChamp.logLoss.toFixed(3)} by the ${beat.margin.toFixed(3)} noise bar`;
  }

  return {
    ...base, accepted, reason, champion, challenger,
    nextThreshold: best.threshold,
    nextCalibration: best.model,
  };
}

function applyAccepted(settings: ModelSettings, result: GroupResult): ModelSettings {
  const next: ModelSettings = JSON.parse(JSON.stringify(settings));
  const t = result.nextThreshold ?? result.challenger.threshold;
  if (result.group === "football") {
    next.football.greenProb = t;
    next.football.leanProb = Math.min(next.football.leanProb, Math.max(0.45, Math.round((t - 0.05) * 100) / 100));
    if (result.nextCalibration) next.calibration.football = result.nextCalibration;
  } else if (result.group === "basketball_prop") {
    next.prop.greenProb = t;
    next.prop.leanProb = Math.min(next.prop.leanProb, Math.max(0.45, Math.round((t - 0.05) * 100) / 100));
    if (result.nextCalibration) next.calibration.basketballProp = result.nextCalibration;
  } else {
    next.basketballTeam.greenProb = t;
    next.basketballTeam.leanProb = Math.min(next.basketballTeam.leanProb, Math.max(0.45, Math.round((t - 0.05) * 100) / 100));
    if (result.nextCalibration) next.calibration.basketballTeam = result.nextCalibration;
  }
  return next;
}

export function makeExperimentId(group: string, at: string): string {
  return `${group}-${at.replace(/[^0-9]/g, "")}`;
}

const MIN_SEG_ROWS = 100;
const MIN_SEG_VALIDATION = 60;
const MIN_SEG_COVERAGE = 25;

export interface SegmentResult {
  segment: string;
  group: GroupKey;
  accepted: boolean;
  reason?: string;
  champion: GroupMetrics;
  challenger: GroupMetrics;
  total: number;
  train: number;
  validation: number;
  nextThreshold?: number;
  nextCalibration?: PlattModel | null;
  nextMarketWeight?: number | null;
}

/** Segment key matching the runtime lookup (`football:<market group>`, `basketball_team:<market group>`, `basketball_prop:<market group>`). */
export function segmentOf(group: GroupKey, row: SettledRow): string | null {
  if (group === "basketball_prop") {
    if (row.marketGroup) return `basketball_prop:${row.marketGroup}`;
    if (row.stat && VALID_PROP_STATS.has(row.stat)) return propSegmentKey(row.stat as BballStat);
    return null;
  }
  return row.marketGroup ? `${group}:${row.marketGroup}` : null;
}

function segmentChampionProb(group: GroupKey, row: SettledRow, settings: ModelSettings, segmentKey: string): number {
  if (group === "football") return calibrateFootball(row.rawProb, row.selectionKey, settings, segmentKey);
  if (group === "basketball_prop") return calibratedPropProb(row.stat as BballStat, row.rawProb, settings, segmentKey);
  return calibrateBasketballTeam(row.rawProb, settings, segmentKey);
}

function segmentBaseThreshold(group: GroupKey, settings: ModelSettings): number {
  if (group === "football") return settings.football.greenProb;
  if (group === "basketball_prop") return settings.prop.greenProb;
  return settings.basketballTeam.greenProb;
}

function segmentBaseLean(group: GroupKey, settings: ModelSettings): number {
  if (group === "football") return settings.football.leanProb;
  if (group === "basketball_prop") return settings.prop.leanProb;
  return settings.basketballTeam.leanProb;
}

/**
 * Per-market tuning: same champion/challenger holdout test as evaluateGroup, scoped
 * to one market segment. Only model probabilities are tuned: bookmaker-implied odds
 * stay out of training, calibration and prediction generation.
 */
export function evaluateSegment(
  segmentKey: string,
  group: GroupKey,
  rowsInput: SettledRow[],
  settings: ModelSettings,
  minRows = MIN_SEG_ROWS,
): SegmentResult {
  const rows = rowsInput.filter((r) => Number.isFinite(r.rawProb) && Number.isFinite(r.outcome) && r.outcome >= 0 && r.outcome <= 1);
  const seg = segmentSettings(settings, segmentKey);
  const champThreshold = seg?.greenProb ?? segmentBaseThreshold(group, settings);
  const champCal = seg?.calibration ?? currentCalibration(group, settings);
  const champWeight: number | null = null;
  const { train, validation } = splitChronological(rows, 0.65);
  const empty: GroupMetrics = { threshold: champThreshold, hitRate: 0, coverage: 0, brier: 1, logLoss: 1, logLossSe: 1, calibration: champCal };
  const base: SegmentResult = {
    segment: segmentKey, group, accepted: false, champion: empty, challenger: empty,
    total: rows.length, train: train.length, validation: validation.length,
  };
  if (rows.length < Math.max(MIN_SEG_ROWS, minRows)) return { ...base, reason: `insufficient history (${rows.length} settled rows)` };
  if (train.length < 30 || validation.length < MIN_SEG_VALIDATION) {
    return { ...base, reason: `insufficient holdout (${train.length} train / ${validation.length} validation)` };
  }

  const probsFor = (list: SettledRow[], model: PlattModel | null, _weight: number | null): number[] =>
    list.map((r) => (model ? applyPlatt(model, r.rawProb) : segmentChampionProb(group, r, settings, segmentKey)));

  const trainChampProbs = probsFor(train, null, champWeight);
  const trainChamp = hitStats(train, trainChampProbs, champThreshold);

  const calibrationCandidates: (PlattModel | null)[] = [null];
  const fitted = fitCalibration(train);
  if (fitted) {
    const fittedAll = hitStats(train, train.map((r) => applyPlatt(fitted, r.rawProb)), 1);
    if (fittedAll.brier <= trainChamp.brier - 0.002) calibrationCandidates.push(fitted);
  }
  const weightCandidates: (number | null)[] = [champWeight];

  const coverageFloor = Math.max(MIN_SEG_COVERAGE, Math.ceil(trainChamp.coverage * MIN_COVERAGE_FRACTION));
  let best: { model: PlattModel | null; weight: number | null; threshold: number; hitRate: number; coverage: number; brier: number; logLoss: number } | null = null;
  for (const model of calibrationCandidates) {
    for (const weight of weightCandidates) {
      const probs = probsFor(train, model, weight);
      const all = hitStats(train, probs, 1);
      if (weight !== champWeight && all.brier > trainChamp.brier + 0.005) continue;
      for (const t of THRESHOLD_GRID) {
        const m = hitStats(train, probs, t);
        if (m.coverage < coverageFloor) continue;
        const sameAsChamp = model === null && weight === champWeight;
        if (sameAsChamp && t === champThreshold) continue;
        const better = !best
          || m.logLoss < best.logLoss - 1e-9
          || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && m.hitRate > best.hitRate + 1e-9)
          || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && Math.abs(m.hitRate - best.hitRate) <= 1e-9 && m.coverage > best.coverage)
          || (Math.abs(m.logLoss - best.logLoss) <= 1e-9 && Math.abs(m.hitRate - best.hitRate) <= 1e-9 && m.coverage === best.coverage && t < best.threshold);
        if (better && m.brier <= trainChamp.brier + 0.01) {
          best = { model, weight, threshold: t, hitRate: m.hitRate, coverage: m.coverage, brier: m.brier, logLoss: m.logLoss };
        }
      }
    }
  }
  if (!best) return { ...base, reason: "no candidate met the coverage floor" };

  const valChampProbs = probsFor(validation, null, champWeight);
  const valChallProbs = probsFor(validation, best.model, best.weight);
  const valChamp = hitStats(validation, valChampProbs, champThreshold);
  const valChall = hitStats(validation, valChallProbs, best.threshold);
  const valFloor = Math.max(MIN_SEG_COVERAGE, Math.ceil(valChamp.coverage * MIN_COVERAGE_FRACTION));

  const champion: GroupMetrics = { threshold: champThreshold, hitRate: valChamp.hitRate, coverage: valChamp.coverage, brier: valChamp.brier, logLoss: valChamp.logLoss, logLossSe: valChamp.logLossSe, calibration: champCal };
  const challenger: GroupMetrics = { threshold: best.threshold, hitRate: valChall.hitRate, coverage: valChall.coverage, brier: valChall.brier, logLoss: valChall.logLoss, logLossSe: valChall.logLossSe, calibration: best.model ?? champCal };

  let accepted = false;
  let reason: string;
  const beat = logLossBar(valChall, valChamp);
  if (valChall.coverage < valFloor) {
    reason = `challenger coverage ${valChall.coverage} below floor ${valFloor}`;
  } else if (valChall.brier > valChamp.brier + 0.01) {
    reason = `challenger holdout Brier ${valChall.brier.toFixed(3)} worse than champion ${valChamp.brier.toFixed(3)}`;
  } else if (valChamp.coverage === 0) {
    accepted = valChall.coverage >= MIN_SEG_COVERAGE && valChall.hitRate >= 0.6;
    reason = accepted ? "champion had no holdout tips; challenger cleared the minimum bar" : "champion had no holdout tips and challenger did not clear 60%";
  } else if (beat.ok && valChall.hitRate >= valChamp.hitRate - 0.02) {
    accepted = true;
    reason = `holdout log loss ${valChall.logLoss.toFixed(3)} beats champion ${valChamp.logLoss.toFixed(3)} by more than the ${beat.margin.toFixed(3)} noise bar (hit rate ${(valChall.hitRate * 100).toFixed(1)}% vs ${(valChamp.hitRate * 100).toFixed(1)}%)`;
  } else if (beat.ok) {
    reason = `holdout log loss improves but hit rate ${(valChall.hitRate * 100).toFixed(1)}% falls more than 2pt below champion ${(valChamp.hitRate * 100).toFixed(1)}%`;
  } else {
    reason = `holdout log loss ${valChall.logLoss.toFixed(3)} did not beat champion ${valChamp.logLoss.toFixed(3)} by the ${beat.margin.toFixed(3)} noise bar`;
  }

  return {
    ...base, accepted, reason, champion, challenger,
    nextThreshold: best.threshold,
    nextCalibration: best.model,
    nextMarketWeight: best.weight,
  };
}

function applyAcceptedSegment(settings: ModelSettings, result: SegmentResult): ModelSettings {
  const next: ModelSettings = JSON.parse(JSON.stringify(settings));
  const key = result.segment;
  const prev = next.segments[key] ?? {};
  const t = result.nextThreshold ?? result.challenger.threshold;
  const baseLean = segmentBaseLean(result.group, next);
  const entry: SegmentSettings = { ...prev, greenProb: t };
  entry.leanProb = Math.min(prev.leanProb ?? baseLean, Math.max(0.45, Math.round((t - 0.05) * 100) / 100));
  if (result.nextCalibration) entry.calibration = result.nextCalibration;
  next.segments[key] = entry;
  return next;
}

export async function settledLedgerRows(db: D1Like, limit = 4000): Promise<SettledRow[]> {
  const res = await db.prepare(
    // Newest rows first so the learner keeps up with recent mistakes instead of replaying the oldest slice forever.
    `SELECT prediction_id, sport, selection_key, stat, player_id, market_group, odds_implied, raw_prob, outcome, predicted_at FROM predictions WHERE settled_at IS NOT NULL AND outcome IS NOT NULL AND (verdict IS NULL OR verdict != 'trap') AND ${excludeInvalidPredictionsSql()} ORDER BY predicted_at DESC LIMIT ?`,
  ).bind(limit).all<any>();
  return (res.results ?? []).map((r) => ({
    id: r.prediction_id, sport: r.sport, selectionKey: r.selection_key, stat: r.stat ?? null,
    playerId: r.player_id ?? null, marketGroup: r.market_group ?? null,
    oddsImplied: r.odds_implied == null ? null : Number(r.odds_implied),
    rawProb: Number(r.raw_prob), outcome: Number(r.outcome), predictedAt: r.predicted_at,
  }));
}

export interface LearningReport {
  ok: boolean;
  skipped?: string;
  version: number;
  updatedAt: string | null;
  settled: number;
  groups: Array<Omit<GroupResult, "nextCalibration"> & { nextCalibration?: PlattModel | null }>;
  promoted: GroupKey[];
  segments: SegmentResult[];
  promotedSegments: string[];
}

export async function runLearning(db: D1Like, now = new Date()): Promise<LearningReport> {
  const at = now.toISOString();
  let rows: SettledRow[];
  try {
    rows = await settledLedgerRows(db);
  } catch (e) {
    return { ok: false, skipped: `ledger unavailable: ${e instanceof Error ? e.message : String(e)}`, version: 0, updatedAt: null, settled: 0, groups: [], promoted: [], segments: [], promotedSegments: [] };
  }
  const settings = await loadSettings(db);
  const report: LearningReport = {
    ok: true, version: settings.version, updatedAt: settings.updatedAt,
    settled: rows.length, groups: [], promoted: [], segments: [], promotedSegments: [],
  };
  if (rows.length < MIN_ROWS) {
    report.skipped = `only ${rows.length} settled predictions; need at least ${MIN_ROWS}`;
    return report;
  }
  const lastRunAt = (await recentExperiments(db, 1))[0]?.createdAt ?? null;
  if (lastRunAt) {
    let newGraded = Number.POSITIVE_INFINITY;
    try {
      const res = await db
        .prepare(`SELECT COUNT(*) AS n FROM predictions WHERE settled_at IS NOT NULL AND outcome IS NOT NULL AND settled_at > ? AND ${excludeInvalidPredictionsSql()}`)
        .bind(lastRunAt)
        .all<any>();
      newGraded = Number(res.results?.[0]?.n ?? 0);
    } catch {
      // Without a count, keep the previous behaviour and run the comparison.
    }
    if (newGraded < MIN_NEW_GRADED) {
      report.skipped = `only ${newGraded} new graded results since ${lastRunAt}; need at least ${MIN_NEW_GRADED}`;
      return report;
    }
  }
  const byGroup: Record<GroupKey, SettledRow[]> = { football: [], basketball_team: [], basketball_prop: [] };
  for (const r of rows) {
    const g = groupOf(r);
    if (g) byGroup[g].push(r);
  }
  let next = settings;
  let version = settings.version;
  for (const group of ["football", "basketball_team", "basketball_prop"] as GroupKey[]) {
    const result = evaluateGroup(group, byGroup[group], next);
    const { nextCalibration, ...publicResult } = result;
    report.groups.push(publicResult);
    if (result.accepted) {
      next = { ...applyAccepted(next, result), version: ++version };
      report.promoted.push(group);
    }
    const summary = result.accepted
      ? `PROMOTED ${group}: log loss ${result.challenger.logLoss.toFixed(3)} vs ${result.champion.logLoss.toFixed(3)}, hit ${(result.challenger.hitRate * 100).toFixed(1)}% vs ${(result.champion.hitRate * 100).toFixed(1)}% (n ${result.challenger.coverage}/${result.champion.coverage})`
      : `kept ${group}: ${result.reason ?? "no improvement"}`;
    try {
      await saveExperiment(db, {
        id: makeExperimentId(group, at), createdAt: at,
        settingsVersion: result.accepted ? version : Math.max(0, version),
        accepted: result.accepted,
        summary,
        detail: JSON.stringify({ group, reason: result.reason, champion: result.champion, challenger: result.challenger, train: result.train, validation: result.validation, total: result.total }),
      });
    } catch {
      // Experiment logging is best-effort; the settings save below is what matters.
    }
  }
  const bySegment = new Map<string, { group: GroupKey; rows: SettledRow[] }>();
  for (const r of rows) {
    const g = groupOf(r);
    if (!g) continue;
    const seg = segmentOf(g, r);
    if (!seg) continue;
    const bucket = bySegment.get(seg);
    if (bucket) bucket.rows.push(r);
    else bySegment.set(seg, { group: g, rows: [r] });
  }
  for (const seg of [...bySegment.keys()].sort()) {
    const { group, rows: segRows } = bySegment.get(seg)!;
    if (segRows.length < MIN_SEG_ROWS) continue;
    const result = evaluateSegment(seg, group, segRows, next);
    const { nextCalibration, ...publicResult } = result;
    report.segments.push(publicResult);
    if (result.accepted) {
      next = { ...applyAcceptedSegment(next, result), version: ++version };
      report.promotedSegments.push(seg);
    }
    const summary = result.accepted
      ? `PROMOTED ${seg}: log loss ${result.challenger.logLoss.toFixed(3)} vs ${result.champion.logLoss.toFixed(3)}, hit ${(result.challenger.hitRate * 100).toFixed(1)}% vs ${(result.champion.hitRate * 100).toFixed(1)}% (n ${result.challenger.coverage}/${result.champion.coverage})`
      : `kept ${seg}: ${result.reason ?? "no improvement"}`;
    try {
      await saveExperiment(db, {
        id: `${makeExperimentId("seg", at)}-${seg.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`,
        createdAt: at,
        settingsVersion: version,
        accepted: result.accepted,
        summary,
        detail: JSON.stringify({ segment: seg, group, reason: result.reason, champion: result.champion, challenger: result.challenger, nextMarketWeight: result.nextMarketWeight ?? null, train: result.train, validation: result.validation, total: result.total }),
      });
    } catch {
      // Experiment logging is best-effort; the settings save below is what matters.
    }
  }
  if (report.promoted.length || report.promotedSegments.length) {
    try {
      const saved = await saveSettings(db, next, at);
      report.version = saved.version;
      report.updatedAt = saved.updatedAt;
    } catch (e) {
      report.skipped = `could not save learned settings: ${e instanceof Error ? e.message : String(e)}`;
      report.ok = false;
    }
  }
  return report;
}

export async function learningStatus(db: D1Like): Promise<{ settings: ModelSettings; experiments: Awaited<ReturnType<typeof recentExperiments>> }> {
  const [settings, experiments] = await Promise.all([loadSettings(db), recentExperiments(db, 12)]);
  return { settings, experiments };
}
