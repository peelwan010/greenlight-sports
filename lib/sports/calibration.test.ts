import { describe, expect, it } from "vitest";
import type { Prediction } from "../ledger";
import { calibratedSportsProb, fitSportsCalibration } from "./calibration";

function row(sport: "mlb" | "tennis", marketGroup: string, rawProb: number, outcome: number): Prediction {
  return {
    predictionId: "p",
    settledAt: "2026-12-01T00:00:00Z",
    outcome,
    rawProb,
    sport,
    marketGroup,
  } as unknown as Prediction;
}

describe("new-sport probability calibration", () => {
  it("fits Platt scaling only once a market has enough settled history", () => {
    const rows = Array.from({ length: 80 }, (_, i) => row("mlb", "moneyline", 0.8, i % 5 === 0 ? 1 : 0));
    const withPushes = [...rows, ...Array.from({ length: 50 }, () => row("mlb", "moneyline", 0.8, 0.5))];
    expect(fitSportsCalibration(rows.slice(0, 30), 60)).toEqual({});
    expect(fitSportsCalibration(withPushes, 60)["mlb:moneyline"]).toEqual(fitSportsCalibration(rows, 60)["mlb:moneyline"]);
    const models = fitSportsCalibration(rows, 60);
    expect(models["mlb:moneyline"]).toBeDefined();
    expect(calibratedSportsProb(0.8, "mlb", "moneyline", models)).toBeLessThan(0.8);
    expect(calibratedSportsProb(0.8, "mlb", "total", models)).toBe(0.8);
  });
});
