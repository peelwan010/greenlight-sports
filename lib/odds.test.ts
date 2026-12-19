import { describe, it, expect } from "vitest";
import { impliedProb, powerNoVig, expectedValue, kellyFraction, fractionalKelly, marketMovement, plattCalibrate } from "./odds";
import { calibratedFootballProb } from "./football";
import { calibratedPropProb } from "./basketball";

describe("odds math", () => {
  it("implied probability only accepts decimal odds above 1", () => {
    expect(impliedProb(2.5)).toBeCloseTo(0.4);
    expect(impliedProb(1)).toBeNull();
    expect(impliedProb(null)).toBeNull();
  });

  it("two-way no-vig is proportional and sums to one", () => {
    const [h, a] = powerNoVig([1.9, 1.9]) as number[];
    expect(h + a).toBeCloseTo(1, 6);
    expect(h).toBeCloseTo(0.5, 6);
  });

  it("three-way no-vig removes the overround and sums to one", () => {
    const p = powerNoVig([2.1, 3.5, 3.6]) as number[];
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(p[0]).toBeGreaterThan(p[1]);
    expect(p[0]).toBeLessThan(1 / 2.1);
  });

  it("returns nulls when any side lacks a price", () => {
    expect(powerNoVig([2.0, null, 3.0])).toEqual([null, null, null]);
  });

  it("computes EV and Kelly only for positive edges", () => {
    expect(expectedValue(0.5, 2.1)).toBeCloseTo(0.05);
    expect(kellyFraction(0.5, 2.1)).toBeCloseTo(0.04545, 4);
    expect(kellyFraction(0.4, 2.0)).toBe(0);
    expect(fractionalKelly(0.5, 2.1, 0.25)).toBeLessThanOrEqual(0.05);
  });

  it("tracks market movement direction", () => {
    const m = marketMovement(2.0, 1.8);
    expect(m.direction).toBe("toward");
    expect(m.delta).toBeGreaterThan(0);
    expect(marketMovement(null, 1.8).direction).toBe("unknown");
  });

  it("Platt calibration shrinks extremes toward the fitted centre", () => {
    const p = plattCalibrate(0.9, -0.18, 0.88);
    expect(p).toBeLessThan(0.9);
    expect(p).toBeGreaterThan(0.5);
  });

  it("football calibration anchors validated totals but leaves unvalidated markets raw", () => {
    expect(calibratedFootballProb("over25", 0.7)).toBeLessThan(0.7);
    expect(calibratedFootballProb("btts", 0.55)).toBe(0.55);
  });

  it("prop calibration shrinks overconfident probabilities", () => {
    expect(calibratedPropProb("pts", 0.85)).toBeLessThan(0.85);
    expect(calibratedPropProb("pts", 0.5)).toBeLessThan(0.5);
  });
});
