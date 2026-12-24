import { describe, expect, it } from "vitest";
import { predictBaseballLive } from "./live-baseball";

const base = { homeRunsPerGame: 4.5, awayRunsPerGame: 4.5, homeScore: 0, awayScore: 0, inning: 1, half: "top" as const };

describe("predictBaseballLive", () => {
  it("starts even for equal teams and moves with the run ratings", () => {
    const p = predictBaseballLive(base);
    expect(p.home).toBeCloseTo(0.5, 2);
    expect(p.home + p.away).toBeCloseTo(1, 9);
    const strongerHome = predictBaseballLive({ ...base, homeRunsPerGame: 5.5, awayRunsPerGame: 4 });
    expect(strongerHome.home).toBeGreaterThan(0.55);
  });

  it("responds to score, inning and outs", () => {
    const leadingLate = predictBaseballLive({ ...base, homeScore: 4, awayScore: 2, inning: 9, half: "top" });
    const leadingEarly = predictBaseballLive({ ...base, homeScore: 4, awayScore: 2, inning: 3, half: "top" });
    const trailingLate = predictBaseballLive({ ...base, homeScore: 1, awayScore: 6, inning: 9, half: "top" });
    expect(leadingLate.home).toBeGreaterThan(leadingEarly.home);
    expect(leadingLate.home).toBeGreaterThan(0.85);
    expect(trailingLate.home).toBeLessThan(0.01);

    const oneOut = predictBaseballLive({ ...base, homeScore: 4, awayScore: 2, inning: 8, half: "top", outs: 1 });
    const twoOuts = predictBaseballLive({ ...base, homeScore: 4, awayScore: 2, inning: 8, half: "top", outs: 2 });
    expect(twoOuts.home).toBeGreaterThan(oneOut.home);
  });

  it("uses the base-out state for the current half inning", () => {
    const empty = predictBaseballLive({ ...base, homeScore: 1, awayScore: 1, inning: 6, half: "top", outs: 0 });
    const loaded = predictBaseballLive({ ...base, homeScore: 1, awayScore: 1, inning: 6, half: "top", outs: 0, bases: { first: true, second: true, third: true } });
    expect(loaded.home).toBeLessThan(empty.home);
    expect(loaded.scoreThisHalfProb).toBeGreaterThan(empty.scoreThisHalfProb);
  });

  it("gives leverage and next-run swings that shrink in blowouts", () => {
    const close = predictBaseballLive({ ...base, homeScore: 2, awayScore: 2, inning: 9, half: "top", outs: 1 });
    const blowout = predictBaseballLive({ ...base, homeScore: 10, awayScore: 1, inning: 9, half: "top", outs: 1 });
    expect(close.leverage).toBeGreaterThan(blowout.leverage);
    expect(close.winProbIfHomeScoresNext).toBeGreaterThan(close.home);
    expect(close.winProbIfAwayScoresNext).toBeLessThan(close.home);
    expect(close.leverage).toBeGreaterThan(0.05);
  });

  it("projects realistic final scores", () => {
    const p = predictBaseballLive({ ...base, homeScore: 2, awayScore: 1, inning: 5, half: "bottom" });
    expect(p.homeExpFinal).toBeGreaterThan(2);
    expect(p.homeExpFinal).toBeLessThan(6.5);
    expect(p.expRemaining.home).toBeGreaterThan(0);
    expect(p.expRemaining.away).toBeGreaterThan(0);
  });
});
