import { clamp } from "./math";

export interface BaseballLiveInput {
  homeRunsPerGame: number;
  awayRunsPerGame: number;
  homeScore: number;
  awayScore: number;
  inning: number;
  half: "top" | "bottom";
  outs?: number;
  bases?: { first?: boolean; second?: boolean; third?: boolean };
  regulationInnings?: number;
}

export interface BaseballLivePrediction {
  home: number;
  away: number;
  homeExpFinal: number;
  awayExpFinal: number;
  expRemaining: { home: number; away: number };
  scoreThisHalfProb: number;
  leverage: number;
  winProbIfHomeScoresNext: number;
  winProbIfAwayScoresNext: number;
  drivers: string[];
}

/** League average run expectancy by outs (0..2) and base state bitmask (1B=1, 2B=2, 3B=4). */
const RUN_EXPECTANCY: number[][] = [
  [0.48, 0.85, 1.05, 1.3, 1.45, 1.8, 2.0, 2.35],
  [0.25, 0.5, 0.68, 0.92, 0.98, 1.18, 1.38, 1.55],
  [0.1, 0.22, 0.33, 0.38, 0.43, 0.5, 0.55, 0.75],
];
const BASE_RE = RUN_EXPECTANCY[0][0];
const EXTRA_INNING_FACTOR = 1.18;

function poisson(mean: number, max = 14): number[] {
  const m = clamp(mean, 0.01, 20);
  const out = new Array<number>(max + 1);
  let p = Math.exp(-m);
  out[0] = p;
  let acc = p;
  for (let k = 1; k <= max; k++) {
    p = (p * m) / k;
    out[k] = p;
    acc += p;
  }
  if (acc < 1) out[max] += 1 - acc;
  return out;
}

function baseKey(bases?: { first?: boolean; second?: boolean; third?: boolean }): number {
  return (bases?.first ? 1 : 0) | (bases?.second ? 2 : 0) | (bases?.third ? 4 : 0);
}

interface Half {
  side: "away" | "home";
  mean: number;
  walkoff: boolean;
}

interface SolveInput {
  homeRunsPerGame: number;
  awayRunsPerGame: number;
  homeScore: number;
  awayScore: number;
  inning: number;
  half: "top" | "bottom";
  outs?: number;
  bases?: { first?: boolean; second?: boolean; third?: boolean };
  regulationInnings?: number;
}

function solve(input: SolveInput): { home: number; expHome: number; expAway: number; scoreThisHalfProb: number } {
  const regulation = Math.max(1, Math.round(input.regulationInnings ?? 9));
  const lambdaHome = clamp(input.homeRunsPerGame, 2, 8) / regulation;
  const lambdaAway = clamp(input.awayRunsPerGame, 2, 8) / regulation;
  const inning = Math.max(1, Math.round(input.inning));
  const outs = clamp(Math.round(input.outs ?? 0), 0, 2);
  const re = RUN_EXPECTANCY[outs][baseKey(input.bases)];
  const liveAwayMean = (input.half === "top" ? lambdaAway : lambdaHome) * (re / BASE_RE);
  const liveHomeBaseMean = input.half === "top" ? lambdaHome : lambdaHome * (re / BASE_RE);
  const currentMean = input.half === "top" ? liveAwayMean : liveHomeBaseMean;

  const halves: Half[] = [];
  if (inning <= regulation) {
    if (input.half === "top") {
      halves.push({ side: "away", mean: liveAwayMean, walkoff: false });
      halves.push({ side: "home", mean: lambdaHome, walkoff: inning === regulation });
    } else {
      halves.push({ side: "home", mean: liveHomeBaseMean, walkoff: inning === regulation });
    }
    for (let i = inning + 1; i <= regulation; i++) {
      halves.push({ side: "away", mean: lambdaAway, walkoff: false });
      halves.push({ side: "home", mean: lambdaHome, walkoff: i === regulation });
    }
  } else {
    if (input.half === "top") {
      halves.push({ side: "away", mean: liveAwayMean, walkoff: false });
      halves.push({ side: "home", mean: lambdaHome * EXTRA_INNING_FACTOR, walkoff: true });
    } else {
      halves.push({ side: "home", mean: liveHomeBaseMean, walkoff: true });
    }
  }

  // Extra-inning win probability from a tied game (home bats second, walk-off rules).
  const extraAway = poisson(lambdaAway * EXTRA_INNING_FACTOR);
  const extraHome = poisson(lambdaHome * EXTRA_INNING_FACTOR);
  let pHomeExtra = 0;
  let pAwayExtra = 0;
  let pTieExtra = 0;
  for (let a = 0; a < extraAway.length; a++) {
    for (let h = 0; h < extraHome.length; h++) {
      const p = extraAway[a] * extraHome[h];
      if (h > a) pHomeExtra += p;
      else if (h < a) pAwayExtra += p;
      else pTieExtra += p;
    }
  }
  const extraHomeWin = pHomeExtra + pAwayExtra > 0 ? pHomeExtra / (pHomeExtra + pAwayExtra) : 0.5;

  // Forward distribution over score differential; walk-off wins accumulate into pHome.
  let states = new Map<number, number>([[input.homeScore - input.awayScore, 1]]);
  let decidedHome = 0;
  const remainingRuns = { home: 0, away: 0 };
  const meanOfHalf = (h: Half) => h.mean;
  remainingRuns.home = halves.filter((h) => h.side === "home").reduce((s, h) => s + meanOfHalf(h), 0);
  remainingRuns.away = halves.filter((h) => h.side === "away").reduce((s, h) => s + meanOfHalf(h), 0);

  for (const h of halves) {
    const dist = poisson(h.mean);
    const next = new Map<number, number>();
    for (const [diff, p] of states) {
      if (h.side === "away") {
        for (let r = 0; r < dist.length; r++) {
          const nd = diff - r;
          next.set(nd, (next.get(nd) ?? 0) + p * dist[r]);
        }
      } else {
        if (h.walkoff && diff > 0) {
          decidedHome += p;
          continue;
        }
        for (let r = 0; r < dist.length; r++) {
          const nd = diff + r;
          if (h.walkoff && nd > 0) decidedHome += p * dist[r];
          else next.set(nd, (next.get(nd) ?? 0) + p * dist[r]);
        }
      }
    }
    states = next;
  }

  let pHome = decidedHome;
  for (const [diff, p] of states) {
    if (diff > 0) pHome += p;
    else if (diff === 0) pHome += p * extraHomeWin;
  }
  // Expected finals: current score plus expected remaining runs (slightly shortened by walk-offs).
  const expHome = input.homeScore + remainingRuns.home;
  const expAway = input.awayScore + remainingRuns.away;
  return {
    home: clamp(pHome, 0.001, 0.999),
    expHome,
    expAway,
    scoreThisHalfProb: 1 - Math.exp(-currentMean),
  };
}

export function predictBaseballLive(input: BaseballLiveInput): BaseballLivePrediction {
  const core = solve(input);
  const ifHome = solve({ ...input, homeScore: input.homeScore + 1 });
  const ifAway = solve({ ...input, awayScore: input.awayScore + 1 });
  const inning = Math.max(1, Math.round(input.inning));
  const halfLabel = `${input.half === "top" ? "Top" : "Bot"} ${inning}`;
  const outs = clamp(Math.round(input.outs ?? 0), 0, 2);
  const drivers = [
    `${halfLabel}, ${outs} out${outs === 1 ? "" : "s"}: win expectancy from a Poisson run model with base-out run expectancy (current half mean ${((input.half === "top" ? input.awayRunsPerGame : input.homeRunsPerGame) / 9 * (RUN_EXPECTANCY[outs][baseKey(input.bases)] / BASE_RE)).toFixed(2)} runs).`,
    `Pre-match run ratings ${input.awayRunsPerGame.toFixed(2)} (away) vs ${input.homeRunsPerGame.toFixed(2)} (home); extra innings scaled ×${EXTRA_INNING_FACTOR}.`,
  ];
  return {
    home: core.home,
    away: 1 - core.home,
    homeExpFinal: core.expHome,
    awayExpFinal: core.expAway,
    expRemaining: {
      home: Math.max(0, core.expHome - input.homeScore),
      away: Math.max(0, core.expAway - input.awayScore),
    },
    scoreThisHalfProb: core.scoreThisHalfProb,
    leverage: Math.max(0, (ifHome.home - ifAway.home) / 2),
    winProbIfHomeScoresNext: ifHome.home,
    winProbIfAwayScoresNext: ifAway.home,
    drivers,
  };
}
