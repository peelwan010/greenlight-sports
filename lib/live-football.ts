import { clamp, poissonPmf } from "./math";
import type { LiveEvent } from "./live-data";

export interface FootballLiveInput {
  lh: number;
  la: number;
  homeScore: number;
  awayScore: number;
  minute: number;
  redHome?: number;
  redAway?: number;
  regulationMinutes?: number;
  homeStats?: Record<string, number>;
  awayStats?: Record<string, number>;
  events?: LiveEvent[];
}

export interface FootballScoreline {
  home: number;
  away: number;
  prob: number;
}

export interface FootballLivePrediction {
  home: number;
  draw: number;
  away: number;
  fairHome: number;
  fairDraw: number;
  fairAway: number;
  expectedHome: number;
  expectedAway: number;
  expectedTotal: number;
  nextGoal: { home: number; away: number; none: number };
  anotherGoal: number;
  btts: number;
  over: Array<{ line: number; prob: number }>;
  scorelines: FootballScoreline[];
  momentum: { home: number; away: number; score: number; label: string };
  xgProxy: { home: number; away: number; available: boolean };
  ratesPer90: { home: number; away: number };
  statsCompleteness: number;
  confidence: "high" | "medium" | "low";
  confidenceScore: number;
  drivers: string[];
}

function liveStatsCompleteness(homeStats?: Record<string, number>, awayStats?: Record<string, number>): number {
  const keys = ["totalShots", "shotsOnTarget", "possessionPct", "wonCorners"];
  let present = 0;
  for (const k of keys) {
    if (homeStats && k in homeStats && awayStats && k in awayStats) present++;
  }
  return present / keys.length;
}

function shotQualityProxy(stats?: Record<string, number>): { xg: number; available: boolean } {
  if (!stats || !("totalShots" in stats)) return { xg: 0, available: false };
  const shots = Math.max(0, Number(stats.totalShots) || 0);
  const sot = clamp(Number(stats.shotsOnTarget) || 0, 0, shots);
  const corners = Math.max(0, Number(stats.wonCorners) || 0);
  const offTarget = Math.max(0, shots - sot);
  return { xg: sot * 0.3 + offTarget * 0.06 + corners * 0.03, available: true };
}

function eventMomentum(events: LiveEvent[] | undefined, minute: number): number {
  if (!events || !events.length) return 0;
  let home = 0;
  let away = 0;
  const weights: Record<LiveEvent["type"], number> = {
    goal: 2.4,
    own_goal: 2.4,
    penalty: 2.2,
    red: 2.0,
    yellow: 0.3,
    sub: 0.1,
    var: 0.4,
    other: 0.4,
  };
  for (const ev of events) {
    const age = minute - ev.minute;
    if (age > 15 || age < -1) continue;
    const w = Math.exp(-age / 7) * (weights[ev.type] ?? 0.4);
    if (ev.side === "home") home += w;
    else if (ev.side === "away") away += w;
  }
  const diff = home - away;
  return clamp(diff / (Math.abs(diff) + 1.6), -1, 1);
}

function momentumLabel(score: number): string {
  if (score >= 0.45) return "Home side pressing";
  if (score >= 0.18) return "Home side edging momentum";
  if (score <= -0.45) return "Away side pressing";
  if (score <= -0.18) return "Away side edging momentum";
  return "Balanced momentum";
}

function rateFor(
  priorPer90: number,
  currentScore: number,
  stats: Record<string, number> | undefined,
  minute: number,
): { perMin: number; xg: number; available: boolean } {
  const base = Math.max(0.05, priorPer90) / 90;
  if (minute < 2) return { perMin: base, xg: 0, available: false };
  const proxy = shotQualityProxy(stats);
  if (!proxy.available) return { perMin: base, xg: 0, available: false };
  const observedPerMin = proxy.xg / minute;
  const w = minute / (minute + 25);
  const blended = (1 - w) * base + w * clamp(observedPerMin, base * 0.25, base * 2.5);
  return { perMin: blended, xg: proxy.xg, available: true };
}

export function predictFootballLive(input: FootballLiveInput): FootballLivePrediction {
  const reg = input.regulationMinutes ?? 90;
  const minute = clamp(input.minute, 0, reg);
  const minutesLeft = Math.max(1.8, (reg - minute) * 1);
  const diff = input.homeScore - input.awayScore;
  const hRate = rateFor(input.lh, input.homeScore, input.homeStats, minute);
  const aRate = rateFor(input.la, input.awayScore, input.awayStats, minute);
  let lh = hRate.perMin * minutesLeft;
  let la = aRate.perMin * minutesLeft;

  const drivers: string[] = [];
  const scoreNote = diff === 0 ? "level" : `${Math.abs(diff)}-goal ${diff > 0 ? "home" : "away"} lead`;
  drivers.push(`${input.homeScore}–${input.awayScore} (${scoreNote}) at ${Math.round(minute)}', ${Math.round(minutesLeft)} minutes left`);

  // Game state: trailing side pushes, leading side manages the game.
  if (diff < 0) lh *= 1.14;
  else if (diff > 0) la *= 1.14;
  if (diff > 0) lh *= 0.92;
  else if (diff < 0) la *= 0.92;

  if (Math.abs(diff) >= 2 && minute >= 75) {
    if (diff > 0) {
      lh *= 0.9;
      la *= 1.05;
    } else {
      lh *= 1.05;
      la *= 0.9;
    }
    drivers.push("Two-goal cushion late: leaders sit deeper, chasers commit more players");
  }

  const redH = input.redHome ?? 0;
  const redA = input.redAway ?? 0;
  lh *= Math.pow(0.72, redH) * Math.pow(1.18, redA);
  la *= Math.pow(0.72, redA) * Math.pow(1.18, redH);
  if (redH + redA > 0) {
    drivers.push(`${redH + redA} red card${redH + redA === 1 ? "" : "s"} (${redH} home, ${redA} away) re-price scoring rates`);
  }

  const evMom = eventMomentum(input.events, minute);
  const statMom = (() => {
    if (!hRate.available || !input.homeStats || !input.awayStats) return 0;
    const hs = Number(input.homeStats.totalShots) || 0;
    const as = Number(input.awayStats.totalShots) || 0;
    const hT = Number(input.homeStats.shotsOnTarget) || 0;
    const aT = Number(input.awayStats.shotsOnTarget) || 0;
    const hP = Number(input.homeStats.possessionPct) || 50;
    const aP = Number(input.awayStats.possessionPct) || 50;
    const shotShare = hs + as > 0 ? (hs - as) / (hs + as) : 0;
    const targetShare = hT + aT > 0 ? (hT - aT) / (hT + aT) : 0;
    const poss = clamp((hP - aP) / 40, -1, 1);
    return clamp(0.4 * shotShare + 0.4 * targetShare + 0.2 * poss, -1, 1);
  })();
  const momentumScore = clamp(evMom * 0.55 + statMom * 0.45, -1, 1);
  lh *= 1 + 0.07 * momentumScore;
  la *= 1 - 0.07 * momentumScore;
  drivers.push(`Momentum: ${momentumLabel(momentumScore)} (${momentumScore >= 0 ? "+" : ""}${(momentumScore * 100).toFixed(0)})`);

  if (hRate.available && aRate.available) {
    drivers.push(
      `Live shot-quality proxy ${hRate.xg.toFixed(2)}–${aRate.xg.toFixed(2)} (from shots on target, off-target shots and corners; provider does not publish xG)`,
    );
  } else {
    drivers.push("Live team stats unavailable; rates revert to pre-match strength and game state");
  }

  const maxG = 9;
  let home = 0;
  let draw = 0;
  let away = 0;
  const scoreMap = new Map<string, number>();
  const overLines = [0.5, 1.5, 2.5, 3.5, 4.5];
  const overCounts = overLines.map(() => 0);
  for (let i = 0; i <= maxG; i++) {
    const pI = poissonPmf(i, lh);
    for (let j = 0; j <= maxG; j++) {
      const p = pI * poissonPmf(j, la);
      const fh = input.homeScore + i;
      const fa = input.awayScore + j;
      const key = `${fh}-${fa}`;
      scoreMap.set(key, (scoreMap.get(key) ?? 0) + p);
      if (fh > fa) home += p;
      else if (fh < fa) away += p;
      else draw += p;
      for (let k = 0; k < overLines.length; k++) {
        if (fh + fa > overLines[k]) overCounts[k] += p;
      }
    }
  }
  const total = home + draw + away || 1;
  home /= total;
  draw /= total;
  away /= total;

  const scorelines: FootballScoreline[] = Array.from(scoreMap.entries())
    .map(([key, prob]) => {
      const [h, a] = key.split("-").map(Number);
      return { home: h, away: a, prob: prob / total };
    })
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 5);

  const goalRateLeft = lh + la;
  const none = Math.exp(-goalRateLeft);
  const pAny = 1 - none;
  const nextHome = pAny * (goalRateLeft > 0 ? lh / goalRateLeft : 0.5);
  const nextAway = pAny * (goalRateLeft > 0 ? la / goalRateLeft : 0.5);
  const btts =
    (input.homeScore > 0 && input.awayScore > 0)
      ? 1
      : input.homeScore > 0
        ? 1 - Math.exp(-la)
        : input.awayScore > 0
          ? 1 - Math.exp(-lh)
          : (1 - Math.exp(-lh)) * (1 - Math.exp(-la));

  const statsCompleteness = liveStatsCompleteness(input.homeStats, input.awayStats);
  const eventCompleteness = input.events && input.events.length ? 1 : 0;
  const confidenceScore = clamp(
    0.2 + statsCompleteness * 0.3 + eventCompleteness * 0.1 + Math.min(0.35, (minute / 90) * 0.4),
    0,
    0.95,
  );
  const confidence = confidenceScore >= 0.72 ? "high" : confidenceScore >= 0.5 ? "medium" : "low";

  const expectedHome = input.homeScore + lh;
  const expectedAway = input.awayScore + la;

  return {
    home,
    draw,
    away,
    fairHome: home > 0 ? 1 / home : 0,
    fairDraw: draw > 0 ? 1 / draw : 0,
    fairAway: away > 0 ? 1 / away : 0,
    expectedHome,
    expectedAway,
    expectedTotal: expectedHome + expectedAway,
    nextGoal: { home: nextHome, away: nextAway, none },
    anotherGoal: pAny,
    btts,
    over: overLines.map((line, i) => ({ line, prob: overCounts[i] / total })),
    scorelines,
    momentum: { home: clamp(0.5 + momentumScore / 2, 0, 1), away: clamp(0.5 - momentumScore / 2, 0, 1), score: momentumScore * 100, label: momentumLabel(momentumScore) },
    xgProxy: { home: hRate.xg, away: aRate.xg, available: hRate.available && aRate.available },
    ratesPer90: { home: hRate.perMin * 90, away: aRate.perMin * 90 },
    statsCompleteness,
    confidence,
    confidenceScore,
    drivers,
  };
}
