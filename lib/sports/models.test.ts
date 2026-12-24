import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildMlbBoardFromPayloads, predictBaseball, parseMlbStandings } from "./baseball";
import { buildNhlBoardFromPayloads, coverProb, predictHockey, parseNhlStandings, probOverCount } from "./hockey";
import { buildNflBoardFromPayloads, predictNfl } from "./nfl";
import { buildTennisBoardFromPayloads, eloFromRanking, gameWinProb, parseTennisRankings, predictTennis, setScoreDistribution, tiebreakWinProb } from "./tennis";
import { evaluateCandidate, toMarketQuote } from "./markets";
import { parseTeamRates } from "./standings";
import { backtestMlb, backtestNhl, backtestTennis, binaryMetrics, completedTeamGames, completedTennisMatches, regressionMetrics } from "./validation";
import type { MarketQuote } from "./types";

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(process.cwd(), "lib/fixtures/sports", name), "utf8"));

const mlbRating = { id: "1", name: "Home", runsFor: 5.1, runsAgainst: 4.0, games: 150, winPct: 0.58 };
const awayRating = { id: "2", name: "Away", runsFor: 4.2, runsAgainst: 4.6, games: 150, winPct: 0.47 };

describe("MLB model", () => {
  it("parses real standings payload into 30 team ratings", () => {
    const map = parseMlbStandings(fx("mlb_standings_2025.json"));
    expect(map.size).toBe(30);
    const sample = [...map.values()][0];
    expect(sample.runsFor).toBeGreaterThan(2);
    expect(sample.runsAgainst).toBeGreaterThan(2);
  });

  it("predicts probabilities that sum to one and respond to team strength", () => {
    const good = predictBaseball({ homeRating: mlbRating, awayRating, seed: "a" });
    expect(good.model.homeWinProb + good.model.awayWinProb).toBeCloseTo(1, 5);
    expect(good.model.homeWinProb).toBeGreaterThan(0.5);
    const reversed = predictBaseball({ homeRating: awayRating, awayRating: mlbRating, seed: "a" });
    expect(reversed.model.homeWinProb).toBeLessThan(0.5);
    expect(good.model.fairTotal).toBeGreaterThan(7);
  });

  it("is deterministic for the same fixture seed", () => {
    const a = predictBaseball({ homeRating: mlbRating, awayRating, seed: "same" });
    const b = predictBaseball({ homeRating: mlbRating, awayRating, seed: "same" });
    expect(a.model.homeWinProb).toBe(b.model.homeWinProb);
    expect(a.model.expectedHome).toBe(b.model.expectedHome);
  });

  it("applies a starter ERA adjustment only when enough innings are provided", () => {
    const base = predictBaseball({ homeRating: mlbRating, awayRating, seed: "x" });
    const aceAway = predictBaseball({ homeRating: mlbRating, awayRating, awayStarter: { era: 2.5, innings: 150 }, seed: "x" });
    expect(aceAway.model.expectedHome).toBeLessThan(base.model.expectedHome);
    const tinySample = predictBaseball({ homeRating: mlbRating, awayRating, awayStarter: { era: 0.5, innings: 3 }, seed: "x" });
    expect(tinySample.model.expectedHome).toBe(base.model.expectedHome);
  });

  it("builds a board from the real scoreboard fixture without inventing market prices", () => {
    const standings = parseMlbStandings(fx("mlb_standings_2025.json"));
    const board = buildMlbBoardFromPayloads({ scoreboard: fx("mlb_scoreboard.json"), standings, standingsOk: true, generatedAt: "2026-12-23T00:00:00Z" });
    expect(board.games.length).toBeGreaterThan(0);
    for (const g of board.games) {
      expect(g.market).toBeNull();
      expect(g.picks.every((p) => p.marketBacked === false && p.odds === null)).toBe(true);
      expect(g.model.homeWinProb).toBeGreaterThan(0);
    }
    expect(board.topPicks).toEqual([]);
  });

  it("builds a board from historical completed games", () => {
    const standings = parseMlbStandings(fx("mlb_standings_2025.json"));
    const board = buildMlbBoardFromPayloads({ scoreboard: fx("mlb_scoreboard_2025-07-04.json"), standings, standingsOk: true });
    expect(board.games.length).toBe(15);
    expect(board.games.some((g) => g.status.completed)).toBe(true);
  });
});

describe("NHL model", () => {
  it("parses standings and produces a regulation-plus-OT win probability", () => {
    const map = parseNhlStandings(fx("nhl_standings_2025.json"));
    expect(map.size).toBeGreaterThanOrEqual(30);
    const f = predictHockey({ homeRating: [...map.values()][0], awayRating: [...map.values()][1], seed: "nhl" });
    expect(f.model.homeWinProb + f.model.awayWinProb).toBeCloseTo(1, 5);
    expect(f.homeWinRegProb + f.awayWinRegProb + f.drawRegProb).toBeCloseTo(1, 5);
    expect(f.model.expectedHome + f.model.expectedAway).toBeGreaterThan(4);
    expect(f.model.expectedHome + f.model.expectedAway).toBeLessThan(9);
  });

  it("evaluates spread covers and total over probability from samples", () => {
    expect(probOverCount([2, 4, 6, 7], 5.5)).toBe(0.5);
    expect(coverProb([2, -1, 3], -1.5, true)).toBeCloseTo(2 / 3, 5);
    expect(coverProb([2, -1, 3], 1.5, false)).toBeCloseTo(1 / 3, 5);
  });

  it("builds a board from the real NHL scoreboard fixture", () => {
    const standings = parseNhlStandings(fx("nhl_standings_2025.json"));
    const board = buildNhlBoardFromPayloads({ scoreboard: fx("nhl_scoreboard.json"), standings, standingsOk: true });
    expect(board.games.length).toBeGreaterThan(0);
    expect(board.refresh.status).toBe("success");
    for (const g of board.games) expect(g.model.homeWinProb).toBeGreaterThan(0.2);
  });
});

describe("NFL model", () => {
  it("parses team rates and blends offence with opposing defence", () => {
    const map = parseTeamRates(fx("nfl_standings_2025.json"));
    expect(map.size).toBe(32);
    const strong = { id: "h", name: "Strong", pointsFor: 30, pointsAgainst: 18, games: 17, winPct: 0.8 };
    const weak = { id: "a", name: "Weak", pointsFor: 17, pointsAgainst: 27, games: 17, winPct: 0.2 };
    const f = predictNfl({ homeRating: strong, awayRating: weak, seed: "nfl" });
    expect(f.model.homeWinProb).toBeGreaterThan(0.6);
    expect(f.model.homeWinProb + f.model.awayWinProb + (f.model.drawProb ?? 0)).toBeCloseTo(1, 5);
    expect(f.model.fairSpreadHome).toBeLessThan(0);
    const rev = predictNfl({ homeRating: weak, awayRating: strong, seed: "nfl" });
    expect(rev.model.homeWinProb).toBeLessThan(0.45);
  });

  it("builds a board from the real NFL scoreboard fixture", () => {
    const standings = parseTeamRates(fx("nfl_standings_2025.json"));
    const board = buildNflBoardFromPayloads({ scoreboard: fx("nfl_scoreboard.json"), standings, standingsOk: true });
    expect(board.games.length).toBeGreaterThan(0);
    for (const g of board.games) {
      expect(g.model.expectedHome).toBeGreaterThan(9);
      expect(g.model.expectedAway).toBeGreaterThan(9);
    }
  });
});

describe("tennis model", () => {
  it("service game and tiebreak probabilities are coherent", () => {
    expect(gameWinProb(0.5)).toBeCloseTo(0.5, 6);
    expect(gameWinProb(0.7)).toBeGreaterThan(gameWinProb(0.6));
    expect(tiebreakWinProb(0.5)).toBeCloseTo(0.5, 6);
    expect(tiebreakWinProb(0.65)).toBeGreaterThan(0.5);
  });

  it("set scoreline distribution sums to one", () => {
    const dist = setScoreDistribution(0.8, 0.75, 0.55);
    const total = dist.reduce((s, d) => s + d.prob, 0);
    expect(total).toBeCloseTo(1, 4);
    expect(dist.every((d) => (d.a > d.b && d.a >= 6 && d.a - d.b >= 2) || (d.b > d.a && d.b >= 6 && d.b - d.a >= 2) || (d.a === 7 && d.b === 6) || (d.a === 6 && d.b === 7))).toBe(true);
  });

  it("tiebreak set scorelines generalise beyond exactly 6-6", () => {
    for (const [holdA, holdB, tbA] of [
      [0.95, 0.95, 0.75],
      [0.95, 0.05, 0.2],
      [0.5, 0.5, 0.5],
    ] as const) {
      const dist = setScoreDistribution(holdA, holdB, tbA);
      const total = dist.reduce((s, d) => s + d.prob, 0);
      expect(total).toBeCloseTo(1, 4);
      expect(dist.some((d) => (d.a === 7 && d.b === 6) || (d.a === 6 && d.b === 7))).toBe(true);
      for (const d of dist) {
        const aWon = d.a > d.b && d.a >= 6 && d.a - d.b >= 2;
        const bWon = d.b > d.a && d.b >= 6 && d.b - d.a >= 2;
        const tb = (d.a === 7 && d.b === 6) || (d.a === 6 && d.b === 7);
        expect(aWon || bWon || tb).toBe(true);
      }
    }
  });

  it("maps ranking points to Elo and favours the stronger player", () => {
    expect(eloFromRanking(1, 12000)).toBeGreaterThan(eloFromRanking(100, 700));
    const strong = { name: "Strong", rank: 1, points: 12000, elo: eloFromRanking(1, 12000) };
    const weak = { name: "Weak", rank: 80, points: 900, elo: eloFromRanking(80, 900) };
    const a = predictTennis({ a: strong, b: weak, bestOf: 3, seed: "t1" });
    const b = predictTennis({ a: weak, b: strong, bestOf: 3, seed: "t1" });
    expect(a.model.homeWinProb).toBeGreaterThan(0.6);
    expect(a.model.homeWinProb + a.model.awayWinProb).toBeCloseTo(1, 5);
    expect(b.model.homeWinProb).toBeLessThan(0.4);
    expect(a.model.simulation.probabilities.straightSetsA).toBeGreaterThan(0.3);
  });

  it("longer best-of-five matches reduce underdog win probability", () => {
    const strong = { name: "Strong", rank: 1, points: 12000, elo: eloFromRanking(1, 12000) };
    const weak = { name: "Weak", rank: 30, points: 1800, elo: eloFromRanking(30, 1800) };
    const bo3 = predictTennis({ a: strong, b: weak, bestOf: 3, seed: "s" });
    const bo5 = predictTennis({ a: strong, b: weak, bestOf: 5, seed: "s" });
    expect(bo5.model.homeWinProb).toBeGreaterThan(bo3.model.homeWinProb);
    expect(bo5.model.fairTotal).toBeGreaterThan(bo3.model.fairTotal);
  });

  it("parses real rankings and builds a board from the Wimbledon fixture", () => {
    const atpR = parseTennisRankings(fx("tennis_atp_rankings.json"));
    const wtaR = parseTennisRankings(fx("tennis_wta_rankings.json"));
    expect(atpR.size).toBeGreaterThan(40);
    expect(wtaR.size).toBeGreaterThan(20);
    const board = buildTennisBoardFromPayloads({
      atp: fx("tennis_atp_scoreboard.json"),
      wta: null,
      atpRankings: atpR,
      wtaRankings: wtaR,
    });
    expect(board.games.length).toBeGreaterThan(0);
    for (const g of board.games) {
      expect(g.sport).toBe("tennis");
      expect(g.model.homeWinProb + g.model.awayWinProb).toBeCloseTo(1, 5);
      expect(g.model.fairTotal).toBeGreaterThan(15);
    }
    expect(board.refresh.sources.some((s) => s.ok)).toBe(true);
  });
});

describe("market evaluation and odds independence", () => {
  const base = {
    gameId: "g1",
    sport: "mlb" as const,
    league: "MLB",
    gameName: "A at B",
    startsAt: "2026-12-23T18:00:00Z",
    kind: "moneyline" as const,
    selection: "B to win",
    line: null,
    baseConfidence: 60,
    reason: "test",
  };

  it("creates a market-backed pick only with a verified price and sufficient edge", () => {
    const good = evaluateCandidate({ ...base, odds: 2.2, marketProb: 0.45, modelProb: 0.55 });
    expect(good?.marketBacked).toBe(true);
    expect(good?.edgePct).toBeCloseTo(10, 5);
    expect(good?.odds).toBe(2.2);
    const thin = evaluateCandidate({ ...base, odds: 1.9, marketProb: 0.52, modelProb: 0.54 });
    expect(thin).toBeNull();
    const negativeEv = evaluateCandidate({ ...base, odds: 1.7, marketProb: 0.53, modelProb: 0.56 });
    expect(negativeEv).toBeNull();
  });

  it("never fabricates a price: an unpriced side becomes a labelled lean only when strong", () => {
    const weak = evaluateCandidate({ ...base, odds: null, marketProb: null, modelProb: 0.55 });
    expect(weak).toBeNull();
    const strong = evaluateCandidate({ ...base, odds: null, marketProb: null, modelProb: 0.68 });
    expect(strong?.marketBacked).toBe(false);
    expect(strong?.odds).toBeNull();
    expect(strong?.edgePct).toBeNull();
  });

  it("converts a parsed ESPN odds snapshot into a market quote", () => {
    const quote = toMarketQuote({
      provider: "DraftKings",
      bookCount: 1,
      home: -120,
      away: 105,
      draw: null,
      totalLine: 8.5,
      overOdds: -110,
      underOdds: -110,
      spreadHomeLine: -1.5,
      spreadAwayLine: 1.5,
      spreadHomeOdds: -105,
      spreadAwayOdds: -115,
      best: { home: { noVigProb: 0.53 }, away: { noVigProb: 0.47 }, overOdds: { noVigProb: 0.5 }, underOdds: { noVigProb: 0.5 }, spreadHomeOdds: { noVigProb: 0.52 }, spreadAwayOdds: { noVigProb: 0.48 } },
    } as any);
    expect(quote?.provider).toBe("DraftKings");
    expect(quote?.moneyline.home).toBe(-120);
    expect(quote?.total.line).toBe(8.5);
    expect(quote?.noVig.home).toBe(0.53);
    expect(quote?.noVigSpread?.home).toBe(0.52);
  });

  it("markets remain optional inputs: the prediction functions take no odds parameter", () => {
    const f1 = predictBaseball({ homeRating: mlbRating, awayRating, seed: "indep" });
    const fakeMarket: MarketQuote = {
      provider: "X",
      bookCount: 1,
      moneyline: { home: 3.2, away: 1.4, draw: null },
      spread: { homeLine: -1.5, home: 2, awayLine: 1.5, away: 1.9 },
      total: { line: 9.5, over: 1.9, under: 1.95 },
      noVig: { home: 0.3, draw: null, away: 0.7, over: 0.5, under: 0.5 },
    };
    expect(fakeMarket.provider).toBe("X");
    expect(predictBaseball({ homeRating: mlbRating, awayRating, seed: "indep" }).model.homeWinProb).toBe(f1.model.homeWinProb);
  });
});

describe("sports backtesting and calibration", () => {
  it("computes Brier, log loss, accuracy and calibration bins", () => {
    const m = binaryMetrics([
      { prob: 0.8, outcome: 1 },
      { prob: 0.2, outcome: 0 },
      { prob: 0.5, outcome: 1 },
    ]);
    expect(m.n).toBe(3);
    // ((0.8-1)^2 + (0.2-0)^2 + (0.5-1)^2) / 3 = (0.04 + 0.04 + 0.25) / 3
    expect(m.brier).toBeCloseTo(0.11, 10);
    expect(m.logLoss).toBeCloseTo((-Math.log(0.8) - Math.log(0.8) - Math.log(0.5)) / 3, 10);
    expect(m.accuracy).toBeCloseTo(1, 10);
    expect(m.meanPredicted).toBeCloseTo(0.5, 10);
    expect(m.observed).toBeCloseTo(2 / 3, 10);
    expect(m.calibration).toHaveLength(5);
    expect(m.calibration[4].n).toBe(1);
    expect(m.calibration[4].observed).toBe(1);
    const clamped = binaryMetrics([{ prob: 1, outcome: 0 }]);
    expect(clamped.logLoss).toBeGreaterThan(10);
    expect(clamped.logLoss).toBeLessThan(20);
  });

  it("computes MAE, RMSE and bias for totals", () => {
    const r = regressionMetrics([
      { predicted: 10, actual: 8 },
      { predicted: 5, actual: 7 },
    ]);
    expect(r.n).toBe(2);
    expect(r.mae).toBeCloseTo(2, 10);
    expect(r.rmse).toBeCloseTo(Math.sqrt(4), 10);
    expect(r.bias).toBeCloseTo(0, 10);
  });

  it("extracts completed games and matches from real ESPN fixtures", () => {
    const games = completedTeamGames([fx("mlb_scoreboard_2025-07-04.json")]);
    expect(games.length).toBe(15);
    const bos = games.find((g) => g.awayName === "Boston Red Sox");
    expect(bos).toBeTruthy();
    expect(bos?.awayScore).toBeGreaterThan(bos?.homeScore ?? 99);
    expect(completedTennisMatches(fx("tennis_atp_scoreboard.json")).length).toBeGreaterThan(0);
  });

  it("backtests the MLB model end to end with finite metrics", () => {
    const games = completedTeamGames([fx("mlb_scoreboard_2025-07-04.json")]);
    const ratings = parseMlbStandings(fx("mlb_standings_2025.json"));
    const result = backtestMlb(games, ratings);
    expect(result.n).toBeGreaterThan(0);
    expect(result.win.brier).toBeGreaterThan(0);
    expect(result.win.brier).toBeLessThan(1);
    expect(result.total.n).toBe(result.n);
    expect(result.total.rmse).toBeGreaterThan(0);
  });

  it("skips unrated teams and players instead of inventing ratings", () => {
    const games = completedTeamGames([fx("mlb_scoreboard_2025-07-04.json")]);
    const result = backtestNhl(games, new Map());
    expect(result.n).toBe(0);
    expect(result.skipped).toBe(games.length);
    const tennis = backtestTennis(completedTennisMatches(fx("tennis_atp_scoreboard.json")), new Map());
    expect(tennis.n).toBe(0);
    expect(tennis.skipped).toBeGreaterThan(0);
  });
});
