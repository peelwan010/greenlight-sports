import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { airDensity, buildMlbBoardFromPayloads, bullpenRunFactor, parkFactorFor, predictBaseball, parseMlbStandings, probableStarter, regressRuns, weatherRunFactor, windRunFactor } from "./baseball";
import { assembleMlbInputs, formForTeam, inningsToDecimal, matchMlbEvents, parseBullpenLoad, parseMlbPitcherStats, parseMlbRecentForm, parseMlbSchedule, parseMlbVenues, parseOpenMeteoForecast, weatherAt } from "./mlb-inputs";
import { buildTennisBoardFromPayloads, eloFromRanking, gameWinProb, parseTennisRankings, predictTennis, setScoreDistribution, surfaceFromText, tennisPickSet, tiebreakWinProb, tiebreakWinProbServing } from "./tennis";
import { evaluateCandidate, toMarketQuote } from "./markets";
import { parseTeamRates } from "./standings";
import { backtestMlb, backtestTennis, binaryMetrics, completedTeamGames, completedTennisMatches, regressionMetrics } from "./validation";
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

describe("MLB and tennis physics upgrades", () => {
  const mlbRating = { id: "2", name: "Red Sox", team: "Red Sox", runsFor: 5.2, runsAgainst: 4.1, winPct: 0.58, games: 120 };

  it("regresses small-sample run rates toward league average", () => {
    expect(regressRuns(6, 0)).toBeCloseTo(4.5, 5);
    expect(regressRuns(6, 150)).toBeGreaterThan(regressRuns(6, 20));
    expect(regressRuns(6, 150)).toBeLessThan(6);
  });

  it("parses probable starter ERA and innings when ESPN publishes them", () => {
    const starter = probableStarter({
      probables: [{ athlete: { statistics: [{ name: "ERA", value: 2.85 }, { name: "IP", value: 132.1 }] } }],
    });
    expect(starter?.era).toBe(2.85);
    expect(starter?.innings).toBe(132.1);
    expect(probableStarter({})).toBeNull();
  });

  it("simulates extra innings instead of leaving tied games", () => {
    const forecast = predictBaseball({ homeRating: mlbRating, awayRating: null, seed: "extras" });
    expect(forecast.margins.every((m) => Math.abs(m) > 0)).toBe(true);
    expect(forecast.model.fairTotal).toBeGreaterThan(7);
  });

  it("applies venue park factors to the run environment", () => {
    expect(parkFactorFor("COL")).toBeGreaterThan(1.1);
    expect(parkFactorFor("SD")).toBeLessThan(1);
    const hitting = predictBaseball({ homeRating: mlbRating, awayRating: null, parkFactor: 1.18, seed: "park" });
    const pitching = predictBaseball({ homeRating: mlbRating, awayRating: null, parkFactor: 0.94, seed: "park" });
    expect(hitting.model.fairTotal).toBeGreaterThan(pitching.model.fairTotal);
  });

  it("models tiebreaks with alternating servers rather than an averaged point rate", () => {
    expect(tiebreakWinProbServing(0.65, 0.65)).toBeCloseTo(0.5, 6);
    expect(tiebreakWinProbServing(0.75, 0.55)).toBeGreaterThan(tiebreakWinProbServing(0.55, 0.75));
  });

  it("changes serve dominance with the court surface", () => {
    expect(surfaceFromText("Wimbledon")).toBe("grass");
    expect(surfaceFromText("Roland Garros")).toBe("clay");
    expect(surfaceFromText("Paris Masters indoor")).toBe("indoor");
    const strong = { name: "Strong", rank: 2, points: 8000, elo: 1900 };
    const weak = { name: "Weak", rank: 80, points: 900, elo: 1600 };
    const hard = predictTennis({ a: strong, b: weak, bestOf: 3, seed: "s", surface: "hard" });
    const clay = predictTennis({ a: strong, b: weak, bestOf: 3, seed: "s", surface: "clay" });
    const grass = predictTennis({ a: strong, b: weak, bestOf: 3, seed: "s", surface: "grass" });
    expect(grass.holdA).toBeGreaterThan(hard.holdA);
    expect(hard.holdA).toBeGreaterThan(clay.holdA);
    expect(grass.model.homeWinProb).toBeGreaterThan(clay.model.homeWinProb);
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
    const result = backtestMlb(games, new Map());
    expect(result.n).toBe(0);
    expect(result.skipped).toBe(games.length);
    const tennis = backtestTennis(completedTennisMatches(fx("tennis_atp_scoreboard.json")), new Map());
    expect(tennis.n).toBe(0);
    expect(tennis.skipped).toBeGreaterThan(0);
  });

  it("blends FIP into starter quality and applies weather to the run environment", () => {
    const goodAway = { era: 4.0, innings: 120, strikeoutsPer9: 10, walksPer9: 2, homeRunsPer9: 1 };
    const badAway = { era: 4.0, innings: 120, strikeoutsPer9: 5, walksPer9: 5, homeRunsPer9: 1.6 };
    const withGood = predictBaseball({ homeRating: mlbRating, awayRating, awayStarter: goodAway, seed: "fip" });
    const withBad = predictBaseball({ homeRating: mlbRating, awayRating, awayStarter: badAway, seed: "fip" });
    expect(withGood.model.expectedHome).toBeLessThan(withBad.model.expectedHome);

    const warm = predictBaseball({ homeRating: mlbRating, awayRating, weatherFactor: weatherRunFactor(90), seed: "wx" });
    const neutral = predictBaseball({ homeRating: mlbRating, awayRating, weatherFactor: 1, seed: "wx" });
    expect(warm.model.fairTotal).toBeGreaterThan(neutral.model.fairTotal);
    expect(weatherRunFactor(70)).toBeCloseTo(1, 10);
    expect(weatherRunFactor(0)).toBeCloseTo(0.9, 10);
    expect(weatherRunFactor(110)).toBeCloseTo(1.1, 10);
    expect(weatherRunFactor(null)).toBe(1);

    // Air density physics: hot, humid, low-pressure air is thinner and raises the run environment.
    const standard = airDensity(70, 1013.25, 50);
    const hot = airDensity(95, 1013.25, 50);
    const dry = airDensity(95, 1013.25, 10);
    const lowPressure = airDensity(70, 980, 50);
    expect(standard).toBeCloseTo(1.194, 2);
    expect(hot).not.toBeNull();
    expect(hot!).toBeLessThan(standard!);
    expect(dry!).toBeGreaterThan(hot!);
    expect(lowPressure!).toBeLessThan(standard!);
    expect(weatherRunFactor(95, 1013.25, 50)).toBeGreaterThan(1);
    expect(weatherRunFactor(40, 1030, 50)).toBeLessThan(1);
    expect(weatherRunFactor(95, 1013.25, 50)).toBeLessThanOrEqual(1.1);
    expect(windRunFactor(10)).toBeCloseTo(1.08, 10);
    expect(windRunFactor(-10)).toBeCloseTo(0.92, 10);
    expect(windRunFactor(null)).toBe(1);
  });

  it("turns wind direction into out/in relative to each open-air park bearing", () => {
    const venues = parseMlbVenues({
      venues: [
        { id: 17, name: "Wrigley Field", fieldInfo: { roofType: "Open" }, location: { defaultCoordinates: { latitude: 41.95, longitude: -87.65 } } },
        { id: 99, name: "Spring Field", fieldInfo: { roofType: "Open" }, location: { defaultCoordinates: { latitude: 30, longitude: -90 } } },
      ],
    });
    expect(venues.get("17")?.azimuthDeg).toBe(37);
    expect(venues.get("99")?.azimuthDeg).toBeNull();

    // Wrigley's center field is at 37°, so wind FROM 217° blows straight out to center.
    const base = {
      elevation: 0,
      hourly: {
        time: ["2026-06-01T23:00"],
        temperature_2m: [20],
        wind_speed_10m: [16.09344],
        relative_humidity_2m: [50],
        surface_pressure: [1013],
      },
    };
    const outForecast = parseOpenMeteoForecast({ ...base, hourly: { ...base.hourly, wind_direction_10m: [217] } })[0];
    const inForecast = parseOpenMeteoForecast({ ...base, hourly: { ...base.hourly, wind_direction_10m: [37] } })[0];
    const out = weatherAt(outForecast, "2026-06-01T23:10:00Z", 37)?.windOutMph;
    const inn = weatherAt(inForecast, "2026-06-01T23:10:00Z", 37)?.windOutMph;
    expect(out).toBeCloseTo(10, 4);
    expect(inn).toBeCloseTo(-10, 4);
    // Without a park bearing, no out/in component is invented.
    expect(weatherAt(outForecast, "2026-06-01T23:10:00Z", null)?.windOutMph).toBeNull();
    expect(weatherRunFactor(70, 1013, 50, 10)).toBeGreaterThan(1);
    expect(weatherRunFactor(70, 1013, 50, -10)).toBeLessThan(1);
  });

  it("parses StatsAPI schedule, pitchers, venues and Open-Meteo weather", () => {
    const events = [
      {
        id: "401815580",
        date: "2026-06-01T23:10:00Z",
        competitions: [
          {
            competitors: [
              { homeAway: "home", team: { displayName: "Tampa Bay Rays", abbreviation: "TB" } },
              { homeAway: "away", team: { displayName: "Detroit Tigers", abbreviation: "DET" } },
            ],
          },
        ],
      },
    ];
    const schedule = parseMlbSchedule({
      dates: [
        {
          games: [
            {
              gamePk: 822974,
              gameDate: "2026-06-01T23:10:00Z",
              venue: { id: 12, name: "Tropicana Field" },
              teams: {
                home: { team: { name: "Tampa Bay Rays", abbreviation: "TB" }, probablePitcher: { id: 643377, fullName: "Griffin Jax" } },
                away: { team: { name: "Detroit Tigers", abbreviation: "DET" }, probablePitcher: { id: 680744, fullName: "Ty Madden" } },
              },
            },
          ],
        },
      ],
    });
    expect(schedule).toHaveLength(1);
    expect(schedule[0].homePitcherId).toBe("643377");
    expect(matchMlbEvents(events, schedule).get("401815580")?.venueName).toBe("Tropicana Field");

    const pitchers = parseMlbPitcherStats({
      people: [
        {
          id: 643377,
          fullName: "Griffin Jax",
          stats: [
            {
              group: { displayName: "pitching" },
              type: { displayName: "season" },
              splits: [
                {
                  stat: {
                    era: "3.12",
                    inningsPitched: "112.1",
                    strikeoutsPer9Inn: "9.9",
                    walksPer9Inn: "2.8",
                    homeRunsPer9: "0.8",
                    whip: "1.15",
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(inningsToDecimal("112.1")).toBeCloseTo(112 + 1 / 3, 5);
    expect(pitchers.get("643377")?.era).toBe(3.12);
    expect(pitchers.get("643377")?.strikeoutsPer9).toBe(9.9);

    const venues = parseMlbVenues({
      venues: [{ id: 12, name: "Tropicana Field", fieldInfo: { roofType: "Dome" }, location: { defaultCoordinates: { latitude: 27.77, longitude: -82.65 } } }],
    });
    const forecast = parseOpenMeteoForecast({
      elevation: 0,
      hourly: {
        time: ["2026-06-01T23:00", "2026-06-02T00:00"],
        temperature_2m: [20, 21],
        wind_speed_10m: [10, 12],
        relative_humidity_2m: [55, 60],
        surface_pressure: [1012, 1011],
      },
    })[0];
    const parsedWeather = weatherAt(forecast, "2026-06-01T23:10:00Z");
    expect(parsedWeather?.tempF).toBeCloseTo(68, 5);
    expect(parsedWeather?.humidityPct).toBe(55);
    expect(parsedWeather?.pressureHpa).toBe(1012);
    // Elevation normalization: station pressure is lifted to sea level so altitude stays in the park factor.
    const highAltitude = parseOpenMeteoForecast({
      elevation: 1600,
      hourly: { time: ["2026-06-01T23:00"], temperature_2m: [20], wind_speed_10m: [5], relative_humidity_2m: [40], surface_pressure: [835] },
    })[0];
    expect(weatherAt(highAltitude, "2026-06-01T23:10:00Z")?.pressureHpa).toBeGreaterThan(1000);

    const inputs = assembleMlbInputs({
      events,
      schedule,
      pitchers,
      venues,
      forecasts: new Map([["12", forecast]]),
    });
    const game = inputs.get("401815580");
    expect(game?.homeStarter?.era).toBe(3.12);
    // Dome roof stays weather-neutral even with a forecast available.
    expect(game?.weather).toBeNull();
    expect(game?.roof).toBe("Dome");
  });

  it("reports free StatsAPI and Open-Meteo sources on the MLB board when attempted", () => {
    const board = buildMlbBoardFromPayloads({
      scoreboard: fx("mlb_scoreboard.json"),
      standings: parseMlbStandings(fx("mlb_standings_2025.json")),
      inputs: new Map(),
      inputsStatus: { attempted: true, statsApiOk: true, openMeteoOk: false, recentOk: true, bullpenOk: true },
    });
    const names = board.refresh.sources.map((s) => s.name);
    expect(names).toContain("MLB StatsAPI probable starters");
    expect(names).toContain("MLB StatsAPI recent form");
    expect(names).toContain("MLB StatsAPI bullpen usage");
    expect(names).toContain("Open-Meteo venue weather");
    expect(board.refresh.sources.find((s) => s.name === "Open-Meteo venue weather")?.ok).toBe(false);
  });

  it("weights recent MLB results more heavily and blends that form into team expectations", () => {
    const form = parseMlbRecentForm(
      {
        dates: [
          {
            date: "2026-06-01",
            games: [
              {
                officialDate: "2026-06-01",
                status: { detailedState: "Final" },
                linescore: { teams: { home: { runs: 10 }, away: { runs: 2 } } },
                teams: { home: { team: { name: "Cincinnati Reds" } }, away: { team: { name: "Cleveland Guardians" } } },
              },
            ],
          },
          {
            date: "2026-05-12",
            games: [
              {
                officialDate: "2026-05-12",
                status: { detailedState: "Final" },
                linescore: { teams: { home: { runs: 1 }, away: { runs: 2 } } },
                teams: { home: { team: { name: "Cincinnati Reds" } }, away: { team: { name: "Cleveland Guardians" } } },
              },
            ],
          },
          {
            date: "2026-05-20",
            games: [
              {
                officialDate: "2026-05-20",
                status: { detailedState: "Final" },
                linescore: { teams: { home: { runs: 4 }, away: { runs: 3 } } },
                teams: { home: { team: { name: "Cincinnati Reds" } }, away: { team: { name: "Cleveland Guardians" } } },
              },
            ],
          },
        ],
      },
      "2026-06-01",
      10,
    );
    const reds = formForTeam(form, "Cincinnati Reds");
    expect(reds).not.toBeNull();
    expect(reds!.games).toBe(3);
    // Time decay pulls the average toward the recent 10-run game instead of the raw 5-run mean.
    expect(reds!.runsFor).toBeGreaterThan((10 + 1 + 4) / 3);

    const standings = parseMlbStandings(fx("mlb_standings_2025.json"));
    const withoutForm = buildMlbBoardFromPayloads({ scoreboard: fx("mlb_scoreboard.json"), standings });
    const withForm = buildMlbBoardFromPayloads({
      scoreboard: fx("mlb_scoreboard.json"),
      standings,
      form: new Map([
        ["cincinnatireds", { teamName: "Cincinnati Reds", runsFor: 9, runsAgainst: 2, games: 15, weight: 9 }],
        ["clevelandguardians", { teamName: "Cleveland Guardians", runsFor: 3, runsAgainst: 5, games: 15, weight: 9 }],
      ]),
    });
    expect(withForm.games[0].model.expectedHome).toBeGreaterThan(withoutForm.games[0].model.expectedHome);
  });

  it("sums only reliever pitches per team from StatsAPI boxscores", () => {
    const load = parseBullpenLoad([
      {
        teams: {
          home: {
            team: { name: "Tampa Bay Rays" },
            players: {
              p1: { stats: { pitching: { gamesStarted: 1, numberOfPitches: 95 } } },
              p2: { stats: { pitching: { gamesStarted: 0, numberOfPitches: 20 } } },
              p3: { stats: { pitching: { gamesStarted: 0, pitchesThrown: 15 } } },
              p4: { stats: { batting: { atBats: 4 } } },
            },
          },
          away: {
            team: { name: "New York Yankees" },
            players: {
              q1: { stats: { pitching: { gamesStarted: 0, numberOfPitches: 12 } } },
            },
          },
        },
      },
    ]);
    expect(load.get("tampabayrays")).toBe(35);
    expect(load.get("newyorkyankees")).toBe(12);
  });

  it("boosts opponent run expectation only when a bullpen is heavily used", () => {
    expect(bullpenRunFactor(null)).toBe(1);
    expect(bullpenRunFactor(60)).toBe(1);
    expect(bullpenRunFactor(90)).toBe(1);
    expect(bullpenRunFactor(160)).toBeGreaterThan(1);
    expect(bullpenRunFactor(160)).toBeLessThanOrEqual(1.06);
    expect(bullpenRunFactor(400)).toBe(1.06);

    const standings = parseMlbStandings(fx("mlb_standings_2025.json"));
    const baseline = buildMlbBoardFromPayloads({ scoreboard: fx("mlb_scoreboard.json"), standings });
    const tiredHome = buildMlbBoardFromPayloads({
      scoreboard: fx("mlb_scoreboard.json"),
      standings,
      inputs: new Map([
        ["401917876", { homeStarter: null, awayStarter: null, homeBullpenPitches: 180, awayBullpenPitches: null, weather: null, venue: null, roof: null }],
      ]),
    });
    const game = (b: typeof baseline) => b.games[0];
    expect(game(tiredHome).model.expectedAway).toBeGreaterThan(game(baseline).model.expectedAway);
    expect(game(tiredHome).model.expectedHome).toBeCloseTo(game(baseline).model.expectedHome, 5);
  });

  it("does not count tennis total pushes as under wins", () => {
    const picks = tennisPickSet({
      gameId: "g1",
      gameName: "A vs B",
      startsAt: "2026-12-26T00:00:00Z",
      league: "Tennis",
      aName: "A",
      bName: "B",
      forecast: {
        model: {
          confidence: 70,
          homeWinProb: 0.55,
          awayWinProb: 0.45,
          fairTotal: 31,
          simulation: { meanTotal: 30.5 },
        },
        totals: [28, 29, 29, 30, 30, 30, 30, 31, 31, 31],
        margins: [],
        setWinProbA: 0.5,
        holdA: 0.6,
        holdB: 0.6,
      } as never,
      market: null,
    });
    const under = picks.find((p) => p.kind === "total" && p.selection.startsWith("Under"));
    expect(under).toBeDefined();
    expect(under!.modelProb).toBeCloseTo(1, 3);
    expect(under!.pushProb).toBeCloseTo(0.3, 3);
  });
});
