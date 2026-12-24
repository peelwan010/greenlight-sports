import { describe, it, expect } from "vitest";
import { simulateFootball, simulateBasketball, simulatePlayerStats, mulberry32, hashSeed } from "./monte-carlo";
import { rawMarkets } from "./football";
import { fitCovariance, pairCorrelation, shrinkCovariance } from "./covariance";
import { forecastMinutes } from "./minutes-model";
import { phi, studentTCdf } from "./math";

describe("monte carlo", () => {
  it("is reproducible for the same seed and differs for another", () => {
    const a = simulateFootball(1.5, 1.1, -0.05, 500, 42);
    const b = simulateFootball(1.5, 1.1, -0.05, 500, 42);
    const c = simulateFootball(1.5, 1.1, -0.05, 500, 43);
    expect(a).toEqual(b);
    expect(a.homeWin).not.toBe(c.homeWin);
    expect(hashSeed("ARS|CHE")).toBe(hashSeed("ARS|CHE"));
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it("football simulation agrees with the analytic Dixon-Coles score matrix", () => {
    const lh = 1.7, la = 1.0, rho = -0.06;
    const analytic = rawMarkets(lh, la, rho);
    const sim = simulateFootball(lh, la, rho, 9000, 7);
    expect(Math.abs(sim.homeWin - analytic.home)).toBeLessThan(0.025);
    expect(Math.abs(sim.draw - analytic.draw)).toBeLessThan(0.02);
    expect(Math.abs(sim.awayWin - analytic.away)).toBeLessThan(0.025);
    expect(Math.abs(sim.meanHome - lh)).toBeLessThan(0.15);
    expect(Math.abs(sim.meanAway - la)).toBeLessThan(0.15);
  });

  it("basketball simulation turns the normal margin into a win probability", () => {
    const close = simulateBasketball({ marginMean: 0, marginSd: 12, totalMean: 225, totalSd: 15, n: 4000, seed: 3 });
    const big = simulateBasketball({ marginMean: 10, marginSd: 12, totalMean: 225, totalSd: 15, n: 4000, seed: 3 });
    expect(close.homeWin).toBeGreaterThan(0.45);
    expect(close.homeWin).toBeLessThan(0.55);
    expect(big.homeWin).toBeGreaterThan(0.75);
    expect(close.totalP10).toBeLessThan(close.totalP90);
  });

  it("Student-t CDF gives heavier tails than the normal CDF", () => {
    expect(studentTCdf(0, 8)).toBeCloseTo(0.5, 6);
    expect(studentTCdf(1, 8)).toBeCloseTo(0.8267, 3);
    expect(studentTCdf(3, 8)).toBeLessThan(phi(3));
    expect(studentTCdf(-3, 8)).toBeGreaterThan(phi(-3));
  });

  it("basketball Student-t tails widen upsets and blowouts", () => {
    const normal = simulateBasketball({ marginMean: 6, marginSd: 12, totalMean: 225, totalSd: 15, n: 5000, seed: 11 });
    const heavy = simulateBasketball({ marginMean: 6, marginSd: 12, totalMean: 225, totalSd: 15, n: 5000, seed: 11, df: 8 });
    expect(heavy.homeWin).toBeLessThan(normal.homeWin);
    expect(heavy.totalP10).toBeLessThan(normal.totalP10);
    expect(heavy.totalP90).toBeGreaterThan(normal.totalP90);
  });

  it("Dixon-Coles low-score correction carries into half-time markets", () => {
    const independent = rawMarkets(1.6, 1.1, 0);
    const correlated = rawMarkets(1.6, 1.1, -0.08);
    const htDraw = (sels: ReturnType<typeof rawMarkets>["sels"]) => sels.find((s) => s.key === "ht_draw")?.prob ?? 0;
    expect(htDraw(correlated.sels)).toBeGreaterThan(htDraw(independent.sels));
  });

  it("player simulation reproduces correlated normal stats", () => {
    const rng = mulberry32(11);
    const raw = Array.from({ length: 4000 }, () => {
      const a = rng(), b = rng();
      const z1 = Math.sqrt(-2 * Math.log(Math.max(a, 1e-12))) * Math.cos(2 * Math.PI * b);
      const z2 = Math.sqrt(-2 * Math.log(Math.max(a, 1e-12))) * Math.sin(2 * Math.PI * b);
      return [20 + 4 * z1, 5 + 0.6 * z1 + 2 * z2];
    });
    const cov = fitCovariance(raw)!;
    const sim = simulatePlayerStats({ means: cov.means, covariance: cov.covariance, lines: [22, 6], n: 6000, seed: 5 });
    expect(sim.overProb[0]).toBeGreaterThan(0.25);
    expect(sim.overProb[0]).toBeLessThan(0.4);
    expect(sim.overProb[1]).toBeGreaterThan(0.3);
    const analyticOverPts = 1 - 0.5 * (1 + erfLocal((22 - 20) / (4 * Math.SQRT2)));
    expect(Math.abs(sim.overProb[0]! - analyticOverPts)).toBeLessThan(0.03);
  });
});

function erfLocal(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

describe("fitted covariance", () => {
  it("recovers positive correlation from game logs and shrinks off-diagonals", () => {
    const rows = Array.from({ length: 20 }, (_, i) => {
      const pts = 15 + (i % 7);
      return [pts, pts * 0.3 + (i % 2), 4 + (i % 3)];
    });
    const fit = fitCovariance(rows)!;
    expect(fit.n).toBe(20);
    expect(fit.correlation[0][1]).toBeGreaterThan(0.7);
    expect(fit.correlation[0][0]).toBe(1);
    const shrunk = shrinkCovariance(fit.covariance, 20);
    expect(Math.abs(shrunk[0][1])).toBeLessThanOrEqual(Math.abs(fit.covariance[0][1]));
    expect(shrunk[0][0]).toBe(fit.covariance[0][0]);
    expect(pairCorrelation(rows, 0, 1)).not.toBeNull();
  });
  it("returns null for too few games", () => {
    expect(fitCovariance([[1, 2], [3, 4]])).toBeNull();
    expect(pairCorrelation([[1, 2]], 0, 1)).toBeNull();
  });
});

describe("minutes model", () => {
  it("blends recent minutes with the season mean and reacts to role, rest and blowout", () => {
    const base = forecastMinutes({ recentMinutes: [30, 32, 31, 29, 33, 30], seasonMean: 28, isStarter: true });
    expect(base.expected).toBeGreaterThan(28);
    expect(base.expected).toBeLessThan(36);
    expect(base.low).toBeLessThan(base.expected);
    expect(base.high).toBeGreaterThan(base.expected);
    const b2b = forecastMinutes({ recentMinutes: [30, 32, 31, 29, 33, 30], seasonMean: 28, isStarter: true, restDays: 1 });
    expect(b2b.expected).toBeLessThan(base.expected);
    const blowout = forecastMinutes({ recentMinutes: [30, 32, 31, 29, 33, 30], seasonMean: 28, isStarter: true, predMargin: 22 });
    expect(blowout.expected).toBeLessThan(base.expected);
    const bench = forecastMinutes({ recentMinutes: [18, 20, 19, 17, 21, 20], seasonMean: 19, isStarter: false });
    expect(bench.expected).toBeLessThan(22);
  });
  it("clamps extremes into a playable range", () => {
    const f = forecastMinutes({ recentMinutes: [48, 48, 48], seasonMean: 48, predMargin: 40 });
    expect(f.expected).toBeLessThanOrEqual(42);
    expect(f.low).toBeGreaterThanOrEqual(0);
  });
});
