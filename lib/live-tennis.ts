import { clamp } from "./math";
import { gameWinProb, setScoreDistribution, tiebreakWinProbServing } from "./sports/tennis";

export interface TennisLiveInput {
  /** Pre-match serve hold probabilities (A on serve, B on serve). */
  holdA: number;
  holdB: number;
  bestOf: 3 | 5;
  setsA: number;
  setsB: number;
  gamesA: number;
  gamesB: number;
  /** Current game points as raw counts (0, 1, 2, 3+); omit when the feed does not publish them. */
  pointsA?: number | null;
  pointsB?: number | null;
  /** Which player serves the first game of the current set. */
  serveFirst?: "a" | "b";
}

export interface TennisLivePrediction {
  home: number;
  away: number;
  setWinHome: number;
  holdA: number;
  holdB: number;
  pointServeA: number;
  pointServeB: number;
  projectedSetScore: { a: number; b: number };
  projectedTotalGames: number;
  drivers: string[];
}

/** Invert the closed-form hold probability to recover the server's point-win probability. */
export function pointWinFromHold(hold: number): number {
  const target = clamp(hold, 0.02, 0.98);
  let lo = 0.02;
  let hi = 0.98;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (gameWinProb(mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Probability the server wins the current game from the raw point score. */
export function gameFromPoints(pointServe: number, pa: number, pb: number): number {
  const p = clamp(pointServe, 0.01, 0.99);
  const q = 1 - p;
  if (pa >= 3 && pb >= 3) {
    const deuce = (p * p) / (p * p + q * q);
    if (pa === pb) return deuce;
    if (pa === pb + 1) return p + q * deuce;
    return p * deuce;
  }
  if (pa >= 4 && pa - pb >= 2) return 1;
  if (pb >= 4 && pb - pa >= 2) return 0;
  return p * gameFromPoints(p, pa + 1, pb) + q * gameFromPoints(p, pa, pb + 1);
}

export function predictTennisLive(input: TennisLiveInput): TennisLivePrediction {
  const holdA = clamp(input.holdA, 0.3, 0.95);
  const holdB = clamp(input.holdB, 0.3, 0.95);
  const pointServeA = pointWinFromHold(holdA);
  const pointServeB = pointWinFromHold(holdB);
  const need = Math.ceil(input.bestOf / 2);
  const tbA = tiebreakWinProbServing(pointServeA, pointServeB);
  const serveFirst = input.serveFirst === "b" ? "b" : "a";

  // Current game probability for A given who serves and the point score when known.
  const gameA = (aFirstOfSet: boolean, gameIdx: number, live: boolean): number => {
    const aServing = (gameIdx % 2 === 0) === aFirstOfSet;
    if (live && input.pointsA != null && input.pointsB != null) {
      const serverPoints = Math.max(0, aServing ? input.pointsA : input.pointsB);
      const receiverPoints = Math.max(0, aServing ? input.pointsB : input.pointsA);
      const serverWin = gameFromPoints(aServing ? pointServeA : pointServeB, serverPoints, receiverPoints);
      return aServing ? serverWin : 1 - serverWin;
    }
    return aServing ? holdA : 1 - holdB;
  };

  const SET_GAMES = 6;
  const setMemo = new Map<string, number>();
  const setProb = (ga: number, gb: number, aFirst: boolean): number => {
    if (ga >= SET_GAMES && ga - gb >= 2) return 1;
    if (gb >= SET_GAMES && gb - ga >= 2) return 0;
    if (ga >= SET_GAMES && gb >= SET_GAMES && ga === gb) {
      // Tiebreak: the player due to serve game 7 (even index 6) serves first.
      const aFirstTb = aFirst;
      return aFirstTb ? tbA : 1 - tbA;
    }
    const key = `${ga}-${gb}-${aFirst ? 1 : 0}`;
    const cached = setMemo.get(key);
    if (cached !== undefined) return cached;
    const live = ga === input.gamesA && gb === input.gamesB;
    const pGame = gameA(aFirst, ga + gb, live);
    const value = pGame * setProb(ga + 1, gb, aFirst) + (1 - pGame) * setProb(ga, gb + 1, aFirst);
    setMemo.set(key, value);
    return value;
  };

  const aFirstForSet = (setIndex: number): boolean => {
    const base = serveFirst === "a";
    return setIndex % 2 === 0 ? base : !base;
  };
  const currentSetIndex = input.setsA + input.setsB;

  const matchMemo = new Map<string, number>();
  const matchProb = (sa: number, sb: number, setIndex: number): number => {
    if (sa >= need) return 1;
    if (sb >= need) return 0;
    const key = `${sa}-${sb}-${setIndex % 2}`;
    const cached = matchMemo.get(key);
    if (cached !== undefined) return cached;
    const pSet = setIndex === currentSetIndex ? setProb(input.gamesA, input.gamesB, aFirstForSet(setIndex)) : setProb(0, 0, aFirstForSet(setIndex));
    const value = pSet * matchProb(sa + 1, sb, setIndex + 1) + (1 - pSet) * matchProb(sa, sb + 1, setIndex + 1);
    matchMemo.set(key, value);
    return value;
  };

  const home = clamp(matchProb(input.setsA, input.setsB, currentSetIndex), 0.001, 0.999);
  const setWinHome = setProb(input.gamesA, input.gamesB, aFirstForSet(currentSetIndex));

  // Distribution of the final set scoreline.
  const distMemo = new Map<string, Map<string, number>>();
  const distProbs = (sa: number, sb: number, setIndex: number): Map<string, number> => {
    if (sa >= need || sb >= need) return new Map([[`${sa}-${sb}`, 1]]);
    const key = `${sa}-${sb}-${setIndex % 2}`;
    const cached = distMemo.get(key);
    if (cached) return cached;
    const pSet = setIndex === currentSetIndex ? setProb(input.gamesA, input.gamesB, aFirstForSet(setIndex)) : setProb(0, 0, aFirstForSet(setIndex));
    const out = new Map<string, number>();
    for (const [k, p] of distProbs(sa + 1, sb, setIndex + 1)) out.set(k, (out.get(k) ?? 0) + p * pSet);
    for (const [k, p] of distProbs(sa, sb + 1, setIndex + 1)) out.set(k, (out.get(k) ?? 0) + p * (1 - pSet));
    distMemo.set(key, out);
    return out;
  };
  let bestKey = `${input.setsA}-${input.setsB}`;
  let bestProb = -1;
  for (const [k, p] of distProbs(input.setsA, input.setsB, currentSetIndex)) {
    if (p > bestProb) {
      bestProb = p;
      bestKey = k;
    }
  }
  const [bestA, bestB] = bestKey.split("-").map(Number);

  // Expected games: remaining in this set plus fresh future sets.
  const expMemo = new Map<string, number>();
  const expectedGamesFrom = (ga: number, gb: number, aFirst: boolean): number => {
    if (ga >= SET_GAMES && ga - gb >= 2) return 0;
    if (gb >= SET_GAMES && gb - ga >= 2) return 0;
    if (ga >= SET_GAMES && gb >= SET_GAMES && ga === gb) return 1; // the tiebreak counts as one deciding game
    const key = `${ga}-${gb}-${aFirst ? 1 : 0}`;
    const cached = expMemo.get(key);
    if (cached !== undefined) return cached;
    const live = ga === input.gamesA && gb === input.gamesB;
    const pGame = gameA(aFirst, ga + gb, live);
    const value = 1 + pGame * expectedGamesFrom(ga + 1, gb, aFirst) + (1 - pGame) * expectedGamesFrom(ga, gb + 1, aFirst);
    expMemo.set(key, value);
    return value;
  };
  const freshSetGames = setScoreDistribution(holdA, holdB, tbA).reduce((sum, s) => sum + (s.a + s.b) * s.prob, 0);
  const setsToGo = Math.max(0, Math.min(need - input.setsA, need - input.setsB) - 1);
  const projectedTotalGames = input.gamesA + input.gamesB + expectedGamesFrom(input.gamesA, input.gamesB, aFirstForSet(currentSetIndex)) + setsToGo * freshSetGames;

  const drivers = [
    `Live Markov chain from ${input.setsA}-${input.setsB} sets, ${input.gamesA}-${input.gamesB} games using serve hold rates ${(holdA * 100).toFixed(1)}% vs ${(holdB * 100).toFixed(1)}%.`,
    input.pointsA != null && input.pointsB != null
      ? `Current game point score ${input.pointsA}-${input.pointsB} included.`
      : "Current game point score not published by the feed; the game is priced from the pre-match hold rate.",
  ];

  return {
    home,
    away: 1 - home,
    setWinHome,
    holdA,
    holdB,
    pointServeA,
    pointServeB,
    projectedSetScore: { a: bestA, b: bestB },
    projectedTotalGames,
    drivers,
  };
}
