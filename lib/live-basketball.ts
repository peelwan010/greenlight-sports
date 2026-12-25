import { clamp, phi } from "./math";
import type { PlayEvent } from "./live-data";

export interface BasketballLiveInput {
  predHome: number;
  predAway: number;
  sigmaMargin: number;
  homeScore: number;
  awayScore: number;
  period?: number;
  clockLeftMin?: number;
  elapsedFraction?: number;
  homeStats?: Record<string, number>;
  awayStats?: Record<string, number>;
  plays?: PlayEvent[];
}

export interface BasketballLivePrediction {
  home: number;
  away: number;
  preHome: number;
  preAway: number;
  projectedHome: number;
  projectedAway: number;
  projectedMargin: number;
  projectedTotal: number;
  expectedRemaining: { home: number; away: number };
  marginBins: {
    home16: number;
    home11_15: number;
    home6_10: number;
    home1_5: number;
    ot: number;
    away1_5: number;
    away6_10: number;
    away11_15: number;
    away16: number;
  };
  blowoutProb: number;
  overtimeProb: number;
  comeback: { team: "home" | "away" | null; prob: number };
  nextScore: { home: number; away: number; expectedPoints: number; threeShare: number };
  periodProjection: { period: number; label: string; secondsLeft: number; homePoints: number; awayPoints: number };
  momentum: { home: number; away: number; score: number; label: string; runText: string };
  pace: { home: number; away: number; leaguePace: number; possessionsHome: number; possessionsAway: number };
  efficiency: {
    homePpp: number;
    awayPpp: number;
    homeFgPct: number;
    awayFgPct: number;
    home3Pct: number;
    away3Pct: number;
  };
  statsCompleteness: number;
  confidence: "high" | "medium" | "low";
  confidenceScore: number;
  drivers: string[];
}

function normalPdf(x: number, mu: number, sd: number): number {
  const z = (x - mu) / Math.max(0.001, sd);
  return Math.exp(-0.5 * z * z) / (Math.max(0.001, sd) * Math.sqrt(2 * Math.PI));
}

function elapsedMinutes(period: number, clockLeftMin: number): number {
  const left = Math.max(0, clockLeftMin);
  if (period <= 4) return (period - 1) * 12 + (12 - clamp(left, 0, 12));
  return 48 + (period - 5) * 5 + (5 - clamp(left, 0, 5));
}

function periodLabelFor(period: number): string {
  return period <= 4 ? `Q${period}` : `OT${period - 4}`;
}

function possessionsFromStats(stats?: Record<string, number>): number | null {
  if (!stats) return null;
  const fga = Number(stats.fga ?? stats.fieldGoalsAttempted ?? 0);
  const fta = Number(stats.fta ?? stats.freeThrowsAttempted ?? 0);
  const tov = Number(stats.turnovers ?? 0);
  const oreb = Number(stats.offensiveRebounds ?? stats.oreb ?? 0);
  if (!fga && !fta && !tov) return null;
  return Math.max(1, fga + 0.44 * fta + tov - oreb);
}

function pctFrom(stats: Record<string, number> | undefined, key: string): number {
  if (!stats) return 0;
  const v = Number(stats[key]);
  return Number.isFinite(v) ? v : 0;
}

function recentMomentum(plays: PlayEvent[] | undefined, period: number, clockLeftMin: number, currentHome: number, currentAway: number) {
  if (!plays || !plays.length) return { home: 0.5, away: 0.5, score: 0, label: "No play-by-play yet", runText: "Play feed unavailable" };
  const nowMin = elapsedMinutes(period, clockLeftMin);
  const scoring = plays.filter((p) => p.scoring);
  let homeRun = 0;
  let awayRun = 0;
  for (let i = scoring.length - 1; i >= 0; i--) {
    const p = scoring[i];
    const pMin = elapsedMinutes(Math.max(1, p.period), p.clockSec / 60);
    if (nowMin - pMin > 4) break;
    if (p.teamSide === "home") homeRun += p.scoreValue || 2;
    else if (p.teamSide === "away") awayRun += p.scoreValue || 2;
  }
  // Last 6 scoring plays net run for text.
  const tail = scoring.slice(-6);
  let tailHome = 0;
  let tailAway = 0;
  for (const p of tail) {
    if (p.teamSide === "home") tailHome += p.scoreValue || 2;
    else if (p.teamSide === "away") tailAway += p.scoreValue || 2;
  }
  const total = homeRun + awayRun;
  const score = total > 0 ? clamp(((homeRun - awayRun) / total) * 100, -100, 100) : 0;
  const home = clamp(0.5 + score / 200, 0, 1);
  const leader = tailHome === tailAway ? "Even" : tailHome > tailAway ? "Home" : "Away";
  const diffAbs = Math.abs(tailHome - tailAway);
  const label =
    Math.abs(score) >= 35
      ? score > 0
        ? "Home side on a run"
        : "Away side on a run"
      : Math.abs(score) >= 12
        ? score > 0
          ? "Home side edging momentum"
          : "Away side edging momentum"
        : "Balanced momentum";
  const runText = tail.length
    ? `${leader} +${diffAbs} over last ${tail.length} scoring plays (${tailHome}–${tailAway})`
    : "No scoring plays yet";
  return { home, away: 1 - home, score, label, runText };
}

export function predictBasketballLive(input: BasketballLiveInput): BasketballLivePrediction {
  const period = Math.max(1, input.period ?? 1);
  const clockLeft = clamp(input.clockLeftMin ?? 0, 0, period <= 4 ? 12 : 5);
  const elapsedMin = input.period != null ? elapsedMinutes(period, clockLeft) : clamp(input.elapsedFraction ?? 0, 0, 1.3) * 48;
  const elapsedFrac48 = elapsedMin / 48;
  const remainingMin = Math.max(1.2, 48 - elapsedMin);
  const remainingFraction = remainingMin / 48;
  const gameMinPlayed = Math.max(1, elapsedMin);

  const diff = input.homeScore - input.awayScore;
  const sigma = Math.max(2, input.sigmaMargin);

  const preHome = clamp(phi((input.predHome - input.predAway) / sigma), 0.005, 0.995);

  const possH = possessionsFromStats(input.homeStats);
  const possA = possessionsFromStats(input.awayStats);
  const observedPace =
    possH != null && possA != null ? ((possH + possA) / 2 / Math.max(1, elapsedMin)) * 48 : null;
  const expectedPossessions = 100;
  const paceRatio = observedPace != null && elapsedMin >= 10 ? clamp(1 + (observedPace / expectedPossessions - 1) * 0.5, 0.92, 1.08) : 1;

  const livePaceFor = (pred: number, score: number, poss: number | null): number => {
    const prior = Math.max(50, pred) * paceRatio;
    if (elapsedMin < 8) return prior;
    const observed = (score / gameMinPlayed) * 48;
    // Small early samples are mostly noise: weight rises slowly and caps at 55%.
    const w = clamp((elapsedMin - 8) / (elapsedMin + 30), 0, 0.55);
    const effAdj = poss != null && poss > 2 ? 1 : 1;
    return (1 - w) * prior + w * clamp(observed * effAdj, prior * 0.78, prior * 1.25);
  };
  const liveHome = livePaceFor(input.predHome, input.homeScore, possH);
  const liveAway = livePaceFor(input.predAway, input.awayScore, possA);

  const remHome = liveHome * remainingFraction;
  const remAway = liveAway * remainingFraction;
  const expectedFinalDiff = diff + (remHome - remAway);
  const sd = Math.max(2.5, sigma * Math.sqrt(remainingFraction) * 1.16 + 1.5 * remainingFraction);
  const homeProb = clamp(phi(expectedFinalDiff / sd), 0.005, 0.995);
  const awayProb = 1 - homeProb;

  const projectedHome = input.homeScore + remHome;
  const projectedAway = input.awayScore + remAway;

  const bin = (lo: number, hi: number) => phi((hi - expectedFinalDiff) / sd) - phi((lo - expectedFinalDiff) / sd);
  const otProb = clamp(normalPdf(0, expectedFinalDiff, sd) * 1, 0.001, 0.25);
  const homeWinBins = {
    home16: clamp(1 - phi((15.5 - expectedFinalDiff) / sd), 0, 1),
    home11_15: clamp(bin(10.5, 15.5), 0, 1),
    home6_10: clamp(bin(5.5, 10.5), 0, 1),
    home1_5: clamp(bin(0.5, 5.5), 0, 1),
  };
  const awayWinBins = {
    away1_5: clamp(bin(-5.5, -0.5), 0, 1),
    away6_10: clamp(bin(-10.5, -5.5), 0, 1),
    away11_15: clamp(bin(-15.5, -10.5), 0, 1),
    away16: clamp(phi((-15.5 - expectedFinalDiff) / sd), 0, 1),
  };
  const blowoutProb = clamp(homeWinBins.home16 + homeWinBins.home11_15 + awayWinBins.away11_15 + awayWinBins.away16, 0, 1);
  const comeback =
    diff < 0
      ? { team: "home" as const, prob: homeProb }
      : diff > 0
        ? { team: "away" as const, prob: awayProb }
        : { team: null, prob: 0 };

  const momentum = recentMomentum(input.plays, period, clockLeft, input.homeScore, input.awayScore);
  const momentumAdj = 1 + (momentum.score / 100) * 0.04;
  const rateH = Math.max(1, liveHome * momentumAdj);
  const rateA = Math.max(1, liveAway * (2 - momentumAdj));
  const nextHome = rateH / (rateH + rateA);
  const tpmH = pctFrom(input.homeStats, "threePointFieldGoalsMade") || pctFrom(input.homeStats, "tpm");
  const tpmA = pctFrom(input.awayStats, "threePointFieldGoalsMade") || pctFrom(input.awayStats, "tpm");
  const threePoints = tpmH * 3 + tpmA * 3;
  const threeShare = clamp(input.homeScore + input.awayScore > 0 ? threePoints / (input.homeScore + input.awayScore) : 0.3, 0, 0.7);
  const expectedNextPoints = 2 + clamp(threeShare, 0, 0.6);

  const secondsLeft = Math.max(0, Math.round(clockLeft * 60));
  const periodHome = (rateH / 48) * clockLeft;
  const periodAway = (rateA / 48) * clockLeft;

  const fgmH = pctFrom(input.homeStats, "fgm") || pctFrom(input.homeStats, "fieldGoalsMade");
  const fgaH = pctFrom(input.homeStats, "fga") || pctFrom(input.homeStats, "fieldGoalsAttempted");
  const fgmA = pctFrom(input.awayStats, "fgm") || pctFrom(input.awayStats, "fieldGoalsMade");
  const fgaA = pctFrom(input.awayStats, "fga") || pctFrom(input.awayStats, "fieldGoalsAttempted");
  const homeFgPct = fgaH > 0 ? fgmH / fgaH : pctFrom(input.homeStats, "fieldGoalPct") / 100;
  const awayFgPct = fgaA > 0 ? fgmA / fgaA : pctFrom(input.awayStats, "fieldGoalPct") / 100;
  const homePpp = possH && possH > 2 ? input.homeScore / possH : pctFrom(input.homeStats, "fieldGoalPct") > 0 ? liveHome / 100 : 0;
  const awayPpp = possA && possA > 2 ? input.awayScore / possA : pctFrom(input.awayStats, "fieldGoalPct") > 0 ? liveAway / 100 : 0;

  const statsCompleteness = clamp(
    ((input.homeStats && Object.keys(input.homeStats).length >= 6 ? 0.5 : 0) +
      (input.plays && input.plays.length > 5 ? 0.5 : 0)),
    0,
    1,
  );
  const confidenceScore = clamp(0.25 + statsCompleteness * 0.3 + Math.min(0.35, elapsedFrac48 * 0.4), 0, 0.95);
  const confidence = confidenceScore >= 0.72 ? "high" : confidenceScore >= 0.5 ? "medium" : "low";

  const drivers: string[] = [];
  const periodLabel = periodLabelFor(period);
  drivers.push(`${input.homeScore}–${input.awayScore} (${diff === 0 ? "tied" : `${diff > 0 ? "home" : "away"} +${Math.abs(diff)}`}) in ${periodLabel}${secondsLeft ? `, ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")} left` : ""}`);
  if (observedPace != null && elapsedMin >= 6) {
    drivers.push(`Live pace: ${observedPace.toFixed(1)} possessions per 48 minutes (the model is using ${(paceRatio * 100).toFixed(0)}% of the pre-game pace)`);
  } else {
    drivers.push("Not enough live possessions yet; pace stays close to pre-match projection");
  }
  if (elapsedMin >= 6) {
    drivers.push(`Live scoring rate: ${liveHome.toFixed(0)} vs ${liveAway.toFixed(0)} points per 48 minutes, blended with the pre-game prediction of ${input.predHome.toFixed(0)}–${input.predAway.toFixed(0)}`);
  }
  if (possH != null && possA != null && possH > 2 && possA > 2) {
    drivers.push(`Scoring efficiency: home ${homePpp.toFixed(2)} points per play, away ${awayPpp.toFixed(2)} points per play`);
  }
  drivers.push(`Momentum: ${momentum.label} — ${momentum.runText}`);
  if (blowoutProb >= 0.35) drivers.push(`One-sided game possible (${(blowoutProb * 100).toFixed(0)}% chance either side wins by 11 or more)`);

  return {
    home: homeProb,
    away: awayProb,
    preHome,
    preAway: 1 - preHome,
    projectedHome,
    projectedAway,
    projectedMargin: projectedHome - projectedAway,
    projectedTotal: projectedHome + projectedAway,
    expectedRemaining: { home: remHome, away: remAway },
    marginBins: {
      ...homeWinBins,
      ot: otProb,
      ...awayWinBins,
    },
    blowoutProb,
    overtimeProb: otProb,
    comeback,
    nextScore: { home: nextHome, away: 1 - nextHome, expectedPoints: expectedNextPoints, threeShare },
    periodProjection: { period, label: periodLabel, secondsLeft, homePoints: periodHome, awayPoints: periodAway },
    momentum,
    pace: {
      home: liveHome,
      away: liveAway,
      leaguePace: expectedPossessions,
      possessionsHome: possH ?? 0,
      possessionsAway: possA ?? 0,
    },
    efficiency: {
      homePpp,
      awayPpp,
      homeFgPct,
      awayFgPct,
      home3Pct: pctFrom(input.homeStats, "threePointFieldGoalPct") / 100,
      away3Pct: pctFrom(input.awayStats, "threePointFieldGoalPct") / 100,
    },
    statsCompleteness,
    confidence,
    confidenceScore,
    drivers,
  };
}
