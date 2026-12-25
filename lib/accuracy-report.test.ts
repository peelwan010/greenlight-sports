import { describe, expect, it } from "vitest";
import { buildAccuracyReport } from "./accuracy-report";
import type { Prediction } from "./ledger";

function row(over: Partial<Prediction>): Prediction {
  return {
    predictionId: Math.random().toString(36).slice(2),
    fingerprint: Math.random().toString(36).slice(2),
    predictedAt: "2026-12-20T10:00:00Z",
    sport: "football",
    league: "epl",
    matchId: "m1",
    matchDate: "2026-12-20T15:00:00Z",
    homeTeam: "A",
    awayTeam: "B",
    marketGroup: "1X2",
    selectionKey: "home",
    selectionLabel: "A to win",
    line: null,
    playerId: null,
    stat: null,
    side: null,
    verdict: "green",
    rawProb: 0.6,
    calibratedProb: null,
    modelVersion: "v1",
    ruleVersion: "r1",
    ratingsThrough: null,
    dataGeneratedAt: null,
    boardFetchedAt: null,
    oddsDecimal: 2.0,
    oddsImplied: 0.5,
    oddsAmerican: "+100",
    oddsProvider: "test",
    closingOddsDecimal: null,
    closingOddsImplied: null,
    settledAt: "2026-12-20T17:00:00Z",
    outcome: 1,
    actualValue: null,
    settlementDetail: null,
    settlementSource: "test",
    ...over,
  };
}

describe("accuracy report", () => {
  it("computes accuracy, calibration bins and CLV per sport", () => {
    const rows = [
      row({ sport: "football", outcome: 1, rawProb: 0.6, oddsDecimal: 2.0, closingOddsDecimal: 1.8, closingOddsImplied: 1 / 1.8 }),
      row({ sport: "football", outcome: 0, rawProb: 0.6, oddsDecimal: 2.0, closingOddsDecimal: 2.2, closingOddsImplied: 1 / 2.2 }),
      row({ sport: "basketball", outcome: 1, rawProb: 0.7, oddsDecimal: 1.6, closingOddsImplied: 0.65, calibratedProb: 0.65 }),
      row({ sport: "basketball", outcome: null, rawProb: 0.7, oddsDecimal: 1.6, settledAt: null }),
    ];
    const report = buildAccuracyReport(rows, new Date("2026-12-25T00:00:00Z"));
    expect(report.total).toBe(4);
    expect(Object.keys(report.bySport)).toEqual(["football", "basketball"]);

    const football = report.bySport.football;
    expect(football.accuracy.decided).toBe(2);
    expect(football.accuracy.hitRate).toBeCloseTo(0.5);
    expect(football.calibration.meanProb).toBeCloseTo(0.6);
    expect(football.calibration.bins.length).toBeGreaterThan(0);
    expect(football.closingLineValue.n).toBe(2);
    const expectedClv = ((1 / 1.8 - 0.5) + (1 / 2.2 - 0.5)) / 2;
    expect(football.closingLineValue.meanClv).toBeCloseTo(expectedClv);
    expect(football.closingLineValue.beatCloseRate).toBeCloseTo(0.5);

    const basketball = report.bySport.basketball;
    expect(basketball.total).toBe(2);
    expect(basketball.pending).toBe(1);
    expect(basketball.accuracy.hitRate).toBeCloseTo(1);
    expect(basketball.calibration.calibrated?.hitRate).toBeCloseTo(1);
    expect(basketball.closingLineValue.n).toBe(1);
    expect(basketball.closingLineValue.meanClv).toBeGreaterThan(0);
  });
});
