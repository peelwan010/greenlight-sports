import { eventStatus, parseCompetitors } from "../espn";
import { predictBaseball, type BaseballRating } from "./baseball";
import { predictHockey } from "./hockey";
import { predictNfl } from "./nfl";
import type { TeamRate } from "./standings";
import { formatFromCompetition, predictTennis, type RankedPlayer } from "./tennis";

export interface BinaryPrediction {
  prob: number;
  outcome: 0 | 1;
}

export interface RegressionPrediction {
  predicted: number;
  actual: number;
}

export interface CalibrationBin {
  low: number;
  high: number;
  n: number;
  predicted: number;
  observed: number;
}

export interface BinaryMetrics {
  n: number;
  brier: number;
  logLoss: number;
  accuracy: number;
  meanPredicted: number;
  observed: number;
  calibration: CalibrationBin[];
}

export interface RegressionMetrics {
  n: number;
  mae: number;
  rmse: number;
  bias: number;
}

export interface CompletedTeamGame {
  id: string;
  date: string;
  homeId: string;
  homeName: string;
  awayId: string;
  awayName: string;
  homeScore: number;
  awayScore: number;
}

export interface CompletedTennisMatch {
  id: string;
  date: string;
  tournament: string;
  homeName: string;
  awayName: string;
  homeWon: boolean;
  bestOf: 3 | 5;
}

export interface TeamBacktestResult {
  n: number;
  skipped: number;
  win: BinaryMetrics;
  total: RegressionMetrics;
  homeBaseRate: number;
  baseline: { brier: number; logLoss: number };
}

export interface TennisBacktestResult {
  n: number;
  skipped: number;
  win: BinaryMetrics;
  homeBaseRate: number;
  baseline: { brier: number; logLoss: number };
}

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0.5;
  return Math.min(1 - 1e-6, Math.max(1e-6, p));
}

export function binaryMetrics(predictions: BinaryPrediction[]): BinaryMetrics {
  const bins: CalibrationBin[] = Array.from({ length: 5 }, (_, i) => ({
    low: i / 5,
    high: (i + 1) / 5,
    n: 0,
    predicted: 0,
    observed: 0,
  }));
  const n = predictions.length;
  if (n === 0) {
    return { n: 0, brier: 0, logLoss: 0, accuracy: 0, meanPredicted: 0, observed: 0, calibration: bins };
  }
  let brier = 0;
  let logLoss = 0;
  let correct = 0;
  let sumPred = 0;
  let sumOutcome = 0;
  for (const { prob, outcome } of predictions) {
    const p = clampProb(prob);
    brier += (p - outcome) ** 2;
    logLoss += -(outcome === 1 ? Math.log(p) : Math.log(1 - p));
    if ((p >= 0.5 ? 1 : 0) === outcome) correct++;
    sumPred += p;
    sumOutcome += outcome;
    const idx = Math.min(4, Math.floor(p * 5));
    const bin = bins[idx];
    bin.n += 1;
    bin.predicted += p;
    bin.observed += outcome;
  }
  for (const bin of bins) {
    if (bin.n > 0) {
      bin.predicted /= bin.n;
      bin.observed /= bin.n;
    }
  }
  return {
    n,
    brier: brier / n,
    logLoss: logLoss / n,
    accuracy: correct / n,
    meanPredicted: sumPred / n,
    observed: sumOutcome / n,
    calibration: bins,
  };
}

export function regressionMetrics(predictions: RegressionPrediction[]): RegressionMetrics {
  const n = predictions.length;
  if (n === 0) return { n: 0, mae: 0, rmse: 0, bias: 0 };
  let abs = 0;
  let sq = 0;
  let bias = 0;
  for (const { predicted, actual } of predictions) {
    const err = predicted - actual;
    abs += Math.abs(err);
    sq += err * err;
    bias += err;
  }
  return { n, mae: abs / n, rmse: Math.sqrt(sq / n), bias: bias / n };
}

function baselineFromOutcomes(outcomes: number[]): { rate: number; brier: number; logLoss: number } {
  if (outcomes.length === 0) return { rate: 0, brier: 0, logLoss: 0 };
  const rate = outcomes.reduce((a, b) => a + b, 0) / outcomes.length;
  const p = clampProb(rate);
  const brier = outcomes.reduce((a, o) => a + (p - o) ** 2, 0) / outcomes.length;
  const logLoss = outcomes.reduce((a, o) => a - (o === 1 ? Math.log(p) : Math.log(1 - p)), 0) / outcomes.length;
  return { rate, brier, logLoss };
}

export function completedTeamGames(payloads: Array<any | null | undefined>): CompletedTeamGame[] {
  const out: CompletedTeamGame[] = [];
  const seen = new Set<string>();
  for (const payload of payloads) {
    const events: any[] = Array.isArray(payload?.events) ? payload.events : [];
    for (const ev of events) {
      const st = eventStatus(ev);
      const competitions: any[] = Array.isArray(ev?.competitions) && ev.competitions.length > 0 ? ev.competitions : [ev];
      for (const comp of competitions) {
        const cst = comp?.status?.type ?? {};
        const completed = Boolean(cst.completed ?? (String(cst.state ?? st.state) === "post"));
        if (!completed) continue;
        const { home, away } = parseCompetitors(comp);
        const homeId = String(home?.team?.id ?? "");
        const awayId = String(away?.team?.id ?? "");
        const homeScore = Number(home?.score);
        const awayScore = Number(away?.score);
        if (!homeId || !awayId || !Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;
        const id = String(comp?.id ?? comp?.uid ?? ev?.id ?? `${homeId}-${awayId}`);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          date: String(comp?.date ?? ev?.date ?? ""),
          homeId,
          homeName: String(home?.team?.displayName ?? home?.team?.name ?? homeId),
          awayId,
          awayName: String(away?.team?.displayName ?? away?.team?.name ?? awayId),
          homeScore,
          awayScore,
        });
      }
    }
  }
  return out;
}

export function completedTennisMatches(payload: any | null | undefined): CompletedTennisMatch[] {
  const out: CompletedTennisMatch[] = [];
  const events: any[] = Array.isArray(payload?.events) ? payload.events : [];
  for (const ev of events) {
    for (const grouping of ev?.groupings ?? []) {
      const gName = String(grouping?.grouping?.displayName ?? "");
      if (gName && !/singles/i.test(gName) && !/^men|^women/i.test(gName)) continue;
      for (const comp of grouping?.competitions ?? []) {
        const cst = comp?.status?.type ?? {};
        const completed = Boolean(cst.completed ?? (String(cst.state ?? "") === "post"));
        if (!completed) continue;
        const competitors: any[] = Array.isArray(comp?.competitors) ? comp.competitors : [];
        const home = competitors.find((c) => c?.homeAway === "home") ?? competitors[0];
        const away = competitors.find((c) => c?.homeAway === "away") ?? competitors[1];
        if (!home || !away) continue;
        const homeName = String(home?.athlete?.displayName ?? home?.athlete?.fullName ?? "").trim();
        const awayName = String(away?.athlete?.displayName ?? away?.athlete?.fullName ?? "").trim();
        if (!homeName || !awayName) continue;
        const homeWon = Boolean(home?.winner);
        const awayWon = Boolean(away?.winner);
        if (!homeWon && !awayWon) continue;
        const id = String(comp?.id ?? comp?.uid ?? `${homeName}-${awayName}`);
        out.push({
          id,
          date: String(comp?.date ?? ev?.date ?? ""),
          tournament: String(ev?.name ?? ""),
          homeName,
          awayName,
          homeWon,
          bestOf: formatFromCompetition(comp, gName),
        });
      }
    }
  }
  return out;
}

function buildTeamResult(winPreds: BinaryPrediction[], totalPreds: RegressionPrediction[], skipped: number): TeamBacktestResult {
  const win = binaryMetrics(winPreds);
  const base = baselineFromOutcomes(winPreds.map((p) => p.outcome));
  return {
    n: win.n,
    skipped,
    win,
    total: regressionMetrics(totalPreds),
    homeBaseRate: base.rate,
    baseline: { brier: base.brier, logLoss: base.logLoss },
  };
}

export function backtestMlb(games: CompletedTeamGame[], ratings: Map<string, BaseballRating>): TeamBacktestResult {
  let skipped = 0;
  const winPreds: BinaryPrediction[] = [];
  const totalPreds: RegressionPrediction[] = [];
  for (const g of games) {
    const homeRating = ratings.get(g.homeId) ?? null;
    const awayRating = ratings.get(g.awayId) ?? null;
    if (!homeRating || !awayRating) {
      skipped++;
      continue;
    }
    const forecast = predictBaseball({ homeRating, awayRating, seed: `bt:${g.id}` });
    winPreds.push({ prob: forecast.model.homeWinProb, outcome: g.homeScore > g.awayScore ? 1 : 0 });
    totalPreds.push({ predicted: forecast.model.fairTotal, actual: g.homeScore + g.awayScore });
  }
  return buildTeamResult(winPreds, totalPreds, skipped);
}

export function backtestNhl(games: CompletedTeamGame[], ratings: Map<string, TeamRate>): TeamBacktestResult {
  let skipped = 0;
  const winPreds: BinaryPrediction[] = [];
  const totalPreds: RegressionPrediction[] = [];
  for (const g of games) {
    const homeRating = ratings.get(g.homeId) ?? null;
    const awayRating = ratings.get(g.awayId) ?? null;
    if (!homeRating || !awayRating) {
      skipped++;
      continue;
    }
    const forecast = predictHockey({ homeRating, awayRating, seed: `bt:${g.id}` });
    winPreds.push({ prob: forecast.model.homeWinProb, outcome: g.homeScore > g.awayScore ? 1 : 0 });
    totalPreds.push({ predicted: forecast.model.fairTotal, actual: g.homeScore + g.awayScore });
  }
  return buildTeamResult(winPreds, totalPreds, skipped);
}

export function backtestNfl(games: CompletedTeamGame[], ratings: Map<string, TeamRate>): TeamBacktestResult {
  let skipped = 0;
  const winPreds: BinaryPrediction[] = [];
  const totalPreds: RegressionPrediction[] = [];
  for (const g of games) {
    const homeRating = ratings.get(g.homeId) ?? null;
    const awayRating = ratings.get(g.awayId) ?? null;
    if (!homeRating || !awayRating) {
      skipped++;
      continue;
    }
    const forecast = predictNfl({ homeRating, awayRating, seed: `bt:${g.id}` });
    winPreds.push({ prob: forecast.model.homeWinProb, outcome: g.homeScore > g.awayScore ? 1 : 0 });
    totalPreds.push({ predicted: forecast.model.fairTotal, actual: g.homeScore + g.awayScore });
  }
  return buildTeamResult(winPreds, totalPreds, skipped);
}

export function backtestTennis(matches: CompletedTennisMatch[], rankings: Map<string, RankedPlayer>): TennisBacktestResult {
  let skipped = 0;
  const winPreds: BinaryPrediction[] = [];
  for (const m of matches) {
    const a = rankings.get(m.homeName.toLowerCase());
    const b = rankings.get(m.awayName.toLowerCase());
    if (!a || !b) {
      skipped++;
      continue;
    }
    const forecast = predictTennis({
      a: { name: a.name, rank: a.rank, points: a.points, elo: a.elo },
      b: { name: b.name, rank: b.rank, points: b.points, elo: b.elo },
      bestOf: m.bestOf,
      seed: `bt:${m.id}`,
    });
    winPreds.push({ prob: forecast.model.homeWinProb, outcome: m.homeWon ? 1 : 0 });
  }
  const win = binaryMetrics(winPreds);
  const base = baselineFromOutcomes(winPreds.map((p) => p.outcome));
  return {
    n: win.n,
    skipped,
    win,
    homeBaseRate: base.rate,
    baseline: { brier: base.brier, logLoss: base.logLoss },
  };
}
