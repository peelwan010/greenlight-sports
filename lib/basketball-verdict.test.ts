import { describe, expect, it } from "vitest";
import { evaluateProp } from "./basketball";
import { DEFAULT_SETTINGS } from "./model-settings";

describe("basketball prop verdict", () => {
  it("decides green/lean on the calibrated probability, not the raw model probability", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      prop: { ...DEFAULT_SETTINGS.prop, avoidProb: 0.05, leanProb: 0.55, greenProb: 0.88, greenHit: 0.58, greenConsistency: 56 },
    };
    const pick = evaluateProp({
      stat: "pts",
      line: 20,
      mu: 26.4,
      sd: 5,
      series: Array(20).fill(25),
      prevSeries: [],
      oppFactor: 1,
      kind: "recommended",
      settings,
    });
    expect(pick.prob).toBeGreaterThan(0.88);
    expect(pick.calibratedProb).toBeLessThan(0.88);
    expect(pick.verdict).toBe("lean");
  });
});
