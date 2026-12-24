import { describe, expect, it } from "vitest";
import { gameFromPoints, pointWinFromHold, predictTennisLive } from "./live-tennis";
import { gameWinProb } from "./sports/tennis";

const base = { holdA: 0.82, holdB: 0.78, bestOf: 3 as const, setsA: 0, setsB: 0, gamesA: 0, gamesB: 0 };

describe("predictTennisLive", () => {
  it("recovers the point-win probability from a hold probability", () => {
    for (const hold of [0.6, 0.75, 0.85]) {
      expect(gameWinProb(pointWinFromHold(hold))).toBeCloseTo(hold, 3);
    }
    expect(gameFromPoints(0.64, 0, 0)).toBeCloseTo(gameWinProb(0.64), 6);
  });

  it("prices the current game from the point score", () => {
    const at40 = predictTennisLive({ ...base, gamesA: 3, gamesB: 2, pointsA: 3, pointsB: 0, serveFirst: "a" });
    const at0 = predictTennisLive({ ...base, gamesA: 3, gamesB: 2, pointsA: 0, pointsB: 0, serveFirst: "a" });
    const down = predictTennisLive({ ...base, gamesA: 3, gamesB: 2, pointsA: 0, pointsB: 3, serveFirst: "a" });
    expect(at40.home).toBeGreaterThan(at0.home);
    expect(down.home).toBeLessThan(at0.home);
  });

  it("moves win probability with the scoreline and keeps probabilities coherent", () => {
    const pre = predictTennisLive(base);
    const oneSet = predictTennisLive({ ...base, setsA: 1 });
    const setAndBreak = predictTennisLive({ ...base, setsA: 1, gamesA: 2, gamesB: 0 });
    const behind = predictTennisLive({ ...base, setsA: 0, setsB: 1 });
    expect(pre.home + pre.away).toBeCloseTo(1, 9);
    expect(oneSet.home).toBeGreaterThan(pre.home);
    expect(setAndBreak.home).toBeGreaterThan(oneSet.home);
    expect(behind.home).toBeLessThan(pre.home);
    expect(setAndBreak.home).toBeGreaterThan(0.8);
    expect(setAndBreak.home).toBeLessThan(0.999);
  });

  it("almost decided states are near certain but never exactly 0 or 1", () => {
    const matchPoint = predictTennisLive({ ...base, setsA: 1, setsB: 0, gamesA: 5, gamesB: 0, pointsA: 3, pointsB: 0 });
    expect(matchPoint.home).toBeGreaterThan(0.99);
    expect(matchPoint.home).toBeLessThan(1);
    expect(matchPoint.setWinHome).toBeGreaterThan(0.99);
    const done = predictTennisLive({ ...base, setsA: 0, setsB: 1, gamesA: 0, gamesB: 5 });
    expect(done.home).toBeLessThan(0.05);
  });

  it("projects a sensible final set score and total games", () => {
    const live = predictTennisLive({ ...base, holdA: 0.82, holdB: 0.7, setsA: 1, gamesA: 2, gamesB: 1 });
    expect(["2-0", "2-1"]).toContain(`${live.projectedSetScore.a}-${live.projectedSetScore.b}`);
    expect(live.projectedTotalGames).toBeGreaterThan(3);
    expect(live.projectedTotalGames).toBeLessThan(32);
  });
});
