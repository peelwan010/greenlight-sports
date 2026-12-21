import { describe, expect, it } from "vitest";
import type { Prediction } from "./ledger";
import { buildModelTracking, computeTrackingMetrics } from "./model-tracking";

function pred(overrides: Partial<Prediction>): Prediction {
  return {
    predictionId: "p",
    fingerprint: "f",
    predictedAt: "2026-11-01T12:00:00Z",
    sport: "football",
    league: "eng.1",
    matchId: "m",
    matchDate: "2026-11-01T15:00:00Z",
    homeTeam: "A",
    awayTeam: "B",
    marketGroup: "Match result",
    selectionKey: "home",
    selectionLabel: "Home",
    line: null,
    playerId: null,
    stat: null,
    side: null,
    verdict: "green",
    rawProb: 0.6,
    calibratedProb: 0.6,
    modelVersion: "v1",
    ruleVersion: "r1",
    ratingsThrough: null,
    dataGeneratedAt: null,
    boardFetchedAt: null,
    oddsDecimal: null,
    oddsImplied: null,
    oddsAmerican: null,
    oddsProvider: null,
    settledAt: "2026-11-01T17:00:00Z",
    outcome: 1,
    actualValue: null,
    settlementDetail: null,
    settlementSource: null,
    ...overrides,
  };
}

describe("computeTrackingMetrics", () => {
  it("computes Brier, log loss and calibration error", () => {
    const m = computeTrackingMetrics([
      { prob: 0.8, outcome: 1 },
      { prob: 0.8, outcome: 1 },
      { prob: 0.4, outcome: 0 },
    ]);
    expect(m.n).toBe(3);
    expect(m.brier).toBeCloseTo((0.04 + 0.04 + 0.16) / 3, 6);
    expect(m.hitRate).toBe(1);
    expect(m.ece).toBeGreaterThan(0);
    expect(m.bins).toHaveLength(2);
  });
});

describe("buildModelTracking", () => {
  it("declares insufficient history when samples are small", () => {
    const report = buildModelTracking([pred({})], new Date("2026-12-21T00:00:00Z"));
    expect(report.drift.status).toBe("insufficient");
    expect(report.overall.n).toBe(1);
  });

  it("detects regression when recent Brier is materially worse than baseline", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const rows: Prediction[] = [];
    for (let i = 0; i < 40; i++) {
      rows.push(pred({ predictedAt: "2026-11-01T12:00:00Z", calibratedProb: 0.85, rawProb: 0.85, outcome: i < 35 ? 1 : 0 }));
      rows.push(pred({ predictedAt: "2026-12-15T12:00:00Z", calibratedProb: 0.85, rawProb: 0.85, outcome: i < 12 ? 1 : 0 }));
    }
    const report = buildModelTracking(rows, now);
    expect(report.recent.n).toBe(40);
    expect(report.baseline.n).toBe(40);
    expect(report.drift.status).toBe("regression");
    expect(report.drift.deltaBrier).toBeGreaterThan(0.03);
  });

  it("groups tracking by model version and sport", () => {
    const now = new Date("2026-12-21T00:00:00Z");
    const rows = [
      pred({ predictedAt: "2026-12-10T12:00:00Z", calibratedProb: 0.7, outcome: 1, modelVersion: "v2", sport: "basketball" }),
      pred({ predictedAt: "2026-12-11T12:00:00Z", calibratedProb: 0.7, outcome: 0, modelVersion: "v1" }),
    ];
    const report = buildModelTracking(rows, now);
    expect(report.bySport.football.n).toBe(1);
    expect(report.bySport.basketball.n).toBe(1);
    expect(report.byModelVersion.map((v) => v.modelVersion).sort()).toEqual(["v1", "v2"]);
  });
});
