import { describe, it, expect } from "vitest";
import { poissonPmf } from "./math";
import {
  priceShopping, staleLineSignal, roleBeneficiaryWeights, blowoutMinutesFactor, restMinutesFactor,
  softnessWeight, bivariateOverProb, correlatedPropPairs, footballCorrelatedPairs, closingLineSummary,
} from "./market-edges";

describe("price shopping", () => {
  it("measures the edge gained from best price vs worst price across books", () => {
    const s = priceShopping([1.85, 2.0, 1.9, 0.5, NaN])!;
    expect(s.best).toBe(2.0);
    expect(s.worst).toBe(1.85);
    expect(s.bookCount).toBe(3);
    expect(s.edgeLift).toBeCloseTo(1 / 1.85 - 1 / 2.0, 6);
    expect(s.priceLiftPct).toBeGreaterThan(8);
  });
  it("returns null when no usable price exists", () => {
    expect(priceShopping([1, 0, NaN])).toBeNull();
  });
});

describe("stale news line", () => {
  it("flags a gap-adjusted line whose quote predates the news window", () => {
    const s = staleLineSignal({ quoteAgeMin: 32, gapApplied: true, modelEdge: 0.05, movementDelta: null });
    expect(s.staleAfterNews).toBe(true);
    expect(s.flags).toContain("quote-old");
    expect(s.note).toContain("32 min");
  });
  it("does not flag a fresh quote or a line without a gap", () => {
    expect(staleLineSignal({ quoteAgeMin: 10, gapApplied: true, modelEdge: 0.05, movementDelta: null }).flags).toEqual([]);
    expect(staleLineSignal({ quoteAgeMin: 60, gapApplied: false, modelEdge: 0.05, movementDelta: null }).flags).toEqual([]);
  });
  it("detects line movement in the model's direction", () => {
    const s = staleLineSignal({ quoteAgeMin: 5, gapApplied: false, modelEdge: 0.04, movementDelta: 0.02 });
    expect(s.movingWithModel).toBe(true);
    expect(s.flags).toContain("line-moving-with-model");
  });
});

describe("role beneficiary distribution", () => {
  it("gives guards more assists and bigs more rebounds when a same-position player is out", () => {
    const guard = roleBeneficiaryWeights({ pos: "PG" }, { pos: "PG" });
    const big = roleBeneficiaryWeights({ pos: "C" }, { pos: "C" });
    expect(guard.ast).toBeGreaterThan(big.ast);
    expect(big.reb).toBeGreaterThan(guard.reb);
  });
  it("boosts a big's rebounds when a big is out and a guard's assists when a guard is out", () => {
    expect(roleBeneficiaryWeights({ pos: "C" }, { pos: "C" }).reb).toBeGreaterThan(1.1);
    expect(roleBeneficiaryWeights({ pos: "PG" }, { pos: "PG" }).ast).toBeGreaterThan(1.1);
  });
});

describe("game script and rest minutes", () => {
  it("cuts minutes more as the expected margin grows", () => {
    expect(blowoutMinutesFactor(3)).toBe(1);
    expect(blowoutMinutesFactor(-16)).toBeLessThan(blowoutMinutesFactor(-8));
    expect(blowoutMinutesFactor(22)).toBeLessThan(blowoutMinutesFactor(16));
  });
  it("cuts minutes on a back-to-back but not after a long rest", () => {
    expect(restMinutesFactor(1)).toBeLessThan(1);
    expect(restMinutesFactor(4)).toBe(1);
    expect(restMinutesFactor(null)).toBe(1);
  });
});

describe("soft-market weighting", () => {
  it("prefers less efficient markets over the most heavily traded ones", () => {
    expect(softnessWeight("ast")).toBeGreaterThan(softnessWeight("pts"));
    expect(softnessWeight("btts")).toBeGreaterThan(softnessWeight("home"));
    expect(softnessWeight("hcap_home_-1")).toBeLessThan(softnessWeight("draw"));
    expect(softnessWeight("unknown")).toBe(1);
  });
});

describe("correlated selections", () => {
  it("joint probability exceeds the independent product for positive correlation", () => {
    const joint = bivariateOverProb(20, 5, 18.5, "over", 5, 1.8, 4.5, "over", 0.38);
    const independent = 0.6 * 0.6;
    expect(joint).toBeGreaterThan(independent);
    const neg = bivariateOverProb(20, 5, 18.5, "over", 5, 1.8, 4.5, "over", -0.5);
    expect(neg).toBeLessThan(bivariateOverProb(20, 5, 18.5, "over", 5, 1.8, 4.5, "over", 0));
  });
  it("finds same-player prop pairs and ignores different players", () => {
    const pairs = correlatedPropPairs([
      { playerId: "1", playerName: "A", stat: "pts", statLabel: "points", side: "over", line: 21.5, mu: 23, sd: 5, prob: 0.62 },
      { playerId: "1", playerName: "A", stat: "ast", statLabel: "assists", side: "over", line: 4.5, mu: 5.5, sd: 1.8, prob: 0.65 },
      { playerId: "2", playerName: "B", stat: "pts", statLabel: "points", side: "over", line: 15.5, mu: 16, sd: 4, prob: 0.55 },
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].label).toContain("A:");
    expect(pairs[0].correlationLift).toBeGreaterThan(0);
  });
  it("produces coherent football score correlations whose independent product matches marginals", () => {
    const pairs = footballCorrelatedPairs(1.6, 1.1);
    expect(pairs.length).toBe(7);
    for (const p of pairs) {
      expect(p.jointProb).toBeGreaterThan(0);
      expect(p.jointProb).toBeLessThan(1);
      expect(p.independentProb).toBeGreaterThan(0);
    }
    const homeOver = pairs.find((p) => p.label.startsWith("Home win + Over"))!;
    expect(homeOver.correlationLift).toBeGreaterThan(0);
    let pHome = 0, pOver = 0, pAway = 0, pUnder35 = 0;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
      const p = poissonPmf(i, 1.6) * poissonPmf(j, 1.1);
      if (i > j) pHome += p;
      if (i < j) pAway += p;
      if (i + j > 2.5) pOver += p;
      if (i + j < 3.5) pUnder35 += p;
    }
    expect(homeOver.independentProb).toBeCloseTo(pHome * pOver, 8);
    const awayUnder = pairs.find((p) => p.label === "Away win + Under 3.5 goals")!;
    expect(awayUnder.independentProb).toBeCloseTo(pAway * pUnder35, 8);
    expect(awayUnder.jointProb).toBeLessThanOrEqual(Math.min(pAway, pUnder35) + 1e-9);
  });
});

describe("closing line value", () => {
  it("computes beat-close rate and mean CLV from recorded closing prices", () => {
    const s = closingLineSummary([
      { oddsDecimal: 2.1, closingOddsDecimal: 1.95 },
      { oddsDecimal: 1.8, closingOddsDecimal: 1.9 },
      { oddsDecimal: 2.0, closingOddsImplied: 0.5 },
      { oddsDecimal: 2.0 },
    ]);
    expect(s.n).toBe(3);
    expect(s.positiveCount).toBe(1);
    expect(s.beatCloseRate).toBeCloseTo(1 / 3, 5);
    expect(s.meanClv).toBeGreaterThan(0);
  });
  it("returns nulls when there are no closing prices", () => {
    const s = closingLineSummary([{ oddsDecimal: 2 }]);
    expect(s).toEqual({ n: 0, beatCloseRate: null, meanClv: null, positiveCount: 0 });
  });
});
