import { describe, expect, it } from "vitest";
import type { Prediction, Sport } from "./ledger";
import { buildModelGovernance, governedProbability, GOVERNED_SPORTS } from "./model-governor";
import { buildModelBotReport } from "./model-bot";
import { evaluateOpportunity, type OpportunityInput } from "./decision";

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
    rawProb: 0.7,
    calibratedProb: 0.7,
    modelVersion: "v1",
    ruleVersion: "r1",
    ratingsThrough: null,
    dataGeneratedAt: null,
    boardFetchedAt: null,
    oddsDecimal: null,
    oddsImplied: null,
    oddsAmerican: null,
    oddsProvider: null,
    settledAt: "2026-12-01T17:00:00Z",
    outcome: 1,
    actualValue: null,
    settlementDetail: null,
    settlementSource: null,
    ...overrides,
  };
}

function block(sport: Sport, at: string, prob: number, hits: number, total: number): Prediction[] {
  return Array.from({ length: total }, (_, i) =>
    pred({
      predictionId: `${sport}-${at}-${i}`,
      sport,
      predictedAt: at,
      marketGroup: sport === "mlb" || sport === "tennis" ? "moneyline" : "Match result",
      rawProb: prob,
      calibratedProb: prob,
      outcome: i < hits ? 1 : 0,
    }),
  );
}

const NOW = new Date("2026-12-21T00:00:00Z");
const RECENT = "2026-12-15T12:00:00Z";
const BASELINE = "2026-10-15T12:00:00Z";

describe("governedProbability", () => {
  it("tempers confidence toward 50/50 and is a no-op at full trust", () => {
    expect(governedProbability(0.8, 0.6)).toBeCloseTo(0.68, 6);
    expect(governedProbability(0.2, 0.6)).toBeCloseTo(0.32, 6);
    expect(governedProbability(0.8, 1)).toBe(0.8);
    expect(governedProbability(0.5, 0.6)).toBe(0.5);
  });
});

describe("buildModelGovernance", () => {
  it("reports all four sports and leaves trust untouched without enough evidence", () => {
    const report = buildModelGovernance(block("football", RECENT, 0.7, 5, 10), NOW);
    expect(Object.keys(report.sports).sort()).toEqual([...GOVERNED_SPORTS].sort());
    expect(report.status).toBe("insufficient");
    for (const sport of GOVERNED_SPORTS) {
      expect(report.sports[sport].status).toBe("insufficient");
      expect(report.sports[sport].trust).toBe(1);
    }
  });

  it("scores fractional settlement outcomes instead of discarding them", () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => pred({ predictionId: `b-${i}`, predictedAt: BASELINE, rawProb: 0.5, calibratedProb: 0.5, outcome: 0.5 })),
      ...Array.from({ length: 30 }, (_, i) => pred({ predictionId: `r-${i}`, predictedAt: RECENT, rawProb: 0.5, calibratedProb: 0.5, outcome: 0.5 })),
    ];
    const report = buildModelGovernance(rows, NOW);
    expect(report.sports.football.recentN).toBe(30);
    expect(report.sports.football.baselineN).toBe(30);
    expect(report.sports.football.status).toBe("stable");
  });

  it("keeps full trust when recent and earlier records are stable", () => {
    const rows = [
      ...block("football", BASELINE, 0.7, 21, 30),
      ...block("football", RECENT, 0.7, 21, 30),
    ];
    const report = buildModelGovernance(rows, NOW);
    expect(report.sports.football.status).toBe("stable");
    expect(report.sports.football.trust).toBe(1);
    expect(report.status).toBe("clear");
  });

  it("tempers trust when the recent record regresses across all four sports", () => {
    const rows: Prediction[] = [];
    for (const sport of GOVERNED_SPORTS) {
      rows.push(...block(sport, BASELINE, 0.7, 21, 30));
      rows.push(...block(sport, "2026-12-15T12:00:00Z", 0.75, 10, 30));
    }
    const report = buildModelGovernance(rows, NOW);
    expect(report.status).toBe("adjusting");
    expect(report.trust).toBeLessThan(1);
    for (const sport of GOVERNED_SPORTS) {
      expect(report.sports[sport].status).toBe("shrink");
      expect(report.sports[sport].trust).toBeLessThan(0.8);
      expect(report.sports[sport].trust).toBeGreaterThanOrEqual(0.6);
      expect(report.sports[sport].deltaBrier).toBeGreaterThan(0.03);
      expect(report.sports[sport].reason).toMatch(/Trust tempered/);
    }
    expect(Object.keys(report.groups).some((k) => k.startsWith("mlb:"))).toBe(true);
    expect(report.groups["tennis:moneyline"].status).toBe("shrink");
  });

  it("only penalises the sport that regressed", () => {
    const rows = [
      ...block("football", BASELINE, 0.7, 21, 30),
      ...block("football", RECENT, 0.7, 21, 30),
      ...block("mlb", BASELINE, 0.7, 21, 30),
      ...block("mlb", RECENT, 0.75, 10, 30),
    ];
    const report = buildModelGovernance(rows, NOW);
    expect(report.sports.football.trust).toBe(1);
    expect(report.sports.mlb.status).toBe("shrink");
    expect(report.sports.mlb.trust).toBeLessThan(1);
    expect(report.message).toMatch(/MLB/);
  });

  it("combines tracking and governance in the model-bot report", () => {
    const rows = [
      ...block("football", BASELINE, 0.7, 21, 30),
      ...block("football", RECENT, 0.75, 10, 30),
    ];
    const report = buildModelBotReport(rows, NOW);
    expect(report.overall.n).toBe(60);
    expect(report.governance.sports.football.status).toBe("shrink");
    expect(report.drift.status).toBe("regression");
  });
});

describe("decision layer with governor trust", () => {
  const base: OpportunityInput = {
    id: "x",
    sport: "football",
    league: "EPL",
    kickoff: "2026-12-20T15:00:00Z",
    match: "A vs B",
    market: "Match result",
    selection: "A to win",
    rawProb: 0.55,
    calibratedProb: 0.56,
    quote: { best: 2.2, provider: "Book A", original: "+120", noVigProb: 0.47, timestamp: new Date().toISOString() },
    reliability: { level: "validated", label: "history", n: 200, hitRate: 0.52 },
    dataQuality: 1,
  };

  it("pulls the estimate toward 50/50 and withholds STRONG when trust drops", () => {
    const full = evaluateOpportunity(base);
    const tempered = evaluateOpportunity({ ...base, modelTrust: 0.7 });
    expect(full.decision).toBe("STRONG");
    expect(full.modelTrust).toBe(1);
    expect(tempered.decision).not.toBe("STRONG");
    expect(tempered.modelTrust).toBe(0.7);
    expect(tempered.calibratedProb).toBeLessThan(full.calibratedProb);
    expect(tempered.calibratedProb).toBeGreaterThan(0.5);
    expect(tempered.uncertainty).toBeGreaterThan(full.uncertainty);
    expect(tempered.risks.join(" ")).toMatch(/Model-bot self-audit/);
  });

  it("keeps a full-trust decision unchanged", () => {
    const full = evaluateOpportunity(base);
    const explicit = evaluateOpportunity({ ...base, modelTrust: 1 });
    expect(explicit.decision).toBe(full.decision);
    expect(explicit.calibratedProb).toBe(full.calibratedProb);
    expect(explicit.uncertainty).toBe(full.uncertainty);
  });
});
