import { describe, expect, it } from "vitest";
import { praOverProbability, projectPlayerPregame } from "./player-projections";

const logs = Array.from({ length: 12 }, (_, i) => [
  `2026-12-${String(i + 1).padStart(2, "0")}`,
  "OPP",
  32,
  24,
  8,
  6,
  i,
]);

describe("pregame NBA player projections", () => {
  it("projects points, rebounds, assists and PRA from stored game logs", () => {
    const p = projectPlayerPregame({ min: 32, ppg: 24, rpg: 8, apg: 6, logs26: logs });
    expect(p.status).toBe("pregame");
    expect(p.gamesUsed).toBe(12);
    expect(p.minutes).toBeCloseTo(32, 5);
    expect(p.pts).toBeCloseTo(24, 5);
    expect(p.reb).toBeCloseTo(8, 5);
    expect(p.ast).toBeCloseTo(6, 5);
    expect(p.pra).toBeCloseTo(38, 5);
    expect(p.praSd).toBeGreaterThan(0);
    expect(p.confidence).toBe("high");
  });

  it("applies rotation, pace, opponent defense and usage adjustments", () => {
    const base = projectPlayerPregame({ min: 32, ppg: 24, rpg: 8, apg: 6, logs26: logs });
    const adjusted = projectPlayerPregame(
      { min: 32, ppg: 24, rpg: 8, apg: 6, logs26: logs },
      { minuteShift: 4, paceFactor: 1.05, oppDefFactor: 1.1, usageFactor: { pts: 1.2 }, oppAbbr: "BOS" },
    );
    expect(adjusted.minutes).toBeCloseTo(36, 5);
    expect(adjusted.pts).toBeGreaterThan(base.pts);
    expect(adjusted.basis).toContain("vs BOS");
    expect(adjusted.basis).toContain("rotation shift +4.0 min");
  });

  it("clamps extreme opponent and pace inputs", () => {
    const fast = projectPlayerPregame(
      { min: 32, ppg: 24, rpg: 8, apg: 6, logs26: logs },
      { paceFactor: 5, oppDefFactor: 5 },
    );
    expect(fast.opponentFactor).toBe(1.15);
    expect(fast.pts).toBeCloseTo(24 * 1.1 * 1.15, 5);
    expect(fast.reb).toBeCloseTo(8 * 1.1, 5);
    expect(fast.ast).toBeCloseTo(6 * 1.1, 5);
    expect(fast.pra).toBeCloseTo(24 * 1.1 * 1.15 + 8 * 1.1 + 6 * 1.1, 5);
  });

  it("marks short samples as limited and missing players as unavailable", () => {
    const limited = projectPlayerPregame({ min: 30, ppg: 15, rpg: 5, apg: 4, logs26: logs.slice(0, 2) });
    expect(limited.status).toBe("limited");
    expect(limited.confidence).toBe("low");
    const unavailable = projectPlayerPregame({});
    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.pra).toBe(0);
    const seasonOnly = projectPlayerPregame({ min: 30, ppg: 15, rpg: 5, apg: 4 });
    expect(seasonOnly.status).toBe("limited");
    expect(seasonOnly.gamesUsed).toBe(0);
    expect(seasonOnly.pra).toBeCloseTo(24, 5);
  });

  it("converts a model PRA estimate to a bounded over probability", () => {
    const p = projectPlayerPregame({ min: 32, ppg: 24, rpg: 8, apg: 6, logs26: logs });
    const even = praOverProbability(p, p.pra);
    const lower = praOverProbability(p, p.pra - 10);
    const higher = praOverProbability(p, p.pra + 10);
    expect(even).toBeGreaterThan(0.4);
    expect(even).toBeLessThan(0.6);
    expect(lower).toBeGreaterThan(even);
    expect(higher).toBeLessThan(even);
    expect(praOverProbability(p, -100)).toBeLessThanOrEqual(0.99);
    expect(praOverProbability(p, 1000)).toBeGreaterThanOrEqual(0.01);
    expect(praOverProbability({ ...p, praSd: 0 }, p.pra)).toBe(0);
  });
});
