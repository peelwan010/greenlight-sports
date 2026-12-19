import { describe, expect, it } from "vitest";
import validation from "../data/live_validation.json";
import { predictBasketballLive } from "./live-basketball";
import { predictFootballLive } from "./live-football";

type BbSnap = {
  period: number;
  clockLeftMin: number;
  homeScore: number;
  awayScore: number;
  predHome: number;
  predAway: number;
  sigmaMargin: number;
  finalHome: number;
  finalAway: number;
  gameId: string;
};

type FbSnap = {
  league: string;
  minute: number;
  homeScore: number;
  awayScore: number;
  lh: number;
  la: number;
  finalHome: number;
  finalAway: number;
  gameId: string;
};

function brierBinary(probs: number[], ys: number[]): number {
  return probs.reduce((a, p, i) => a + (p - ys[i]) ** 2, 0) / Math.max(1, probs.length);
}

function logLossBinary(probs: number[], ys: number[]): number {
  return -probs.reduce((a, p, i) => a + (ys[i] ? Math.log(Math.max(1e-6, p)) : Math.log(Math.max(1e-6, 1 - p))), 0) / Math.max(1, probs.length);
}

function brierMulti(probs: number[][], ys: number[]): number {
  const k = probs[0]?.length ?? 3;
  return (
    probs.reduce((a, p, i) => {
      let s = 0;
      for (let j = 0; j < k; j++) s += (p[j] - (ys[i] === j ? 1 : 0)) ** 2;
      return a + s;
    }, 0) / Math.max(1, probs.length)
  );
}

function logLossMulti(probs: number[][], ys: number[]): number {
  return -probs.reduce((a, p, i) => a + Math.log(Math.max(1e-6, p[ys[i]] ?? 0)), 0) / Math.max(1, probs.length);
}

function calibration(probs: number[], ys: number[]) {
  const buckets = Array.from({ length: 5 }, () => ({ n: 0, p: 0, y: 0 }));
  probs.forEach((p, i) => {
    const b = Math.min(4, Math.floor(p * 5));
    buckets[b].n++;
    buckets[b].p += p;
    buckets[b].y += ys[i];
  });
  return buckets
    .filter((b) => b.n > 0)
    .map((b) => ({ n: b.n, meanP: b.p / b.n, observed: b.y / b.n }));
}

describe("historical live-snapshot validation (ESPN completed games)", () => {
  it("basketball in-play win probability beats the static pre-match baseline", () => {
    const snaps = (validation.basketball.snapshots as BbSnap[]).filter(
      (s) => s.predHome > 0 && s.predAway > 0 && s.finalHome !== s.finalAway,
    );
    const live: number[] = [];
    const base: number[] = [];
    const ys: number[] = [];
    const byPeriod: Record<string, { live: number[]; base: number[]; y: number[] }> = {};
    for (const s of snaps) {
      const p = predictBasketballLive({
        predHome: s.predHome,
        predAway: s.predAway,
        sigmaMargin: s.sigmaMargin,
        homeScore: s.homeScore,
        awayScore: s.awayScore,
        period: s.period,
        clockLeftMin: s.clockLeftMin,
      });
      const pre = predictBasketballLive({
        predHome: s.predHome,
        predAway: s.predAway,
        sigmaMargin: s.sigmaMargin,
        homeScore: 0,
        awayScore: 0,
        period: 1,
        clockLeftMin: 12,
      });
      const y = s.finalHome > s.finalAway ? 1 : 0;
      live.push(p.home);
      base.push(pre.home);
      ys.push(y);
      const key = s.period <= 4 ? `Q${s.period}` : "OT";
      byPeriod[key] ??= { live: [], base: [], y: [] };
      byPeriod[key].live.push(p.home);
      byPeriod[key].base.push(pre.home);
      byPeriod[key].y.push(y);
    }
    const liveBrier = brierBinary(live, ys);
    const baseBrier = brierBinary(base, ys);
    const liveLL = logLossBinary(live, ys);
    const baseLL = logLossBinary(base, ys);
    const cal = calibration(live, ys);
    console.log(
      JSON.stringify(
        {
          sport: "basketball",
          snapshots: snaps.length,
          games: validation.basketball.games,
          live: { brier: liveBrier, logLoss: liveLL },
          baseline: { brier: baseBrier, logLoss: baseLL },
          byPeriod: Object.fromEntries(
            Object.entries(byPeriod).map(([k, v]) => [k, { n: v.y.length, liveBrier: brierBinary(v.live, v.y), baseBrier: brierBinary(v.base, v.y) }]),
          ),
          calibration: cal,
        },
        null,
        2,
      ),
    );
    expect(snaps.length).toBeGreaterThan(500);
    expect(liveBrier).toBeLessThan(baseBrier);
    expect(liveLL).toBeLessThan(baseLL);
    expect(live.every((p) => p >= 0.005 && p <= 0.995)).toBe(true);
  });

  it("football in-play 1X2 beats the static pre-match baseline", () => {
    const snaps = validation.football.snapshots as FbSnap[];
    const live: number[][] = [];
    const base: number[][] = [];
    const ys: number[] = [];
    const byPhase: Record<string, { live: number[][]; base: number[][]; y: number[] }> = {};
    for (const s of snaps) {
      const outcome = s.finalHome > s.finalAway ? 0 : s.finalHome === s.finalAway ? 1 : 2;
      const p = predictFootballLive({
        lh: s.lh,
        la: s.la,
        homeScore: s.homeScore,
        awayScore: s.awayScore,
        minute: s.minute,
      });
      const pre = predictFootballLive({ lh: s.lh, la: s.la, homeScore: 0, awayScore: 0, minute: 0 });
      live.push([p.home, p.draw, p.away]);
      base.push([pre.home, pre.draw, pre.away]);
      ys.push(outcome);
      const key = s.minute <= 30 ? "10-30'" : s.minute <= 60 ? "40-60'" : "70-86'";
      byPhase[key] ??= { live: [], base: [], y: [] };
      byPhase[key].live.push([p.home, p.draw, p.away]);
      byPhase[key].base.push([pre.home, pre.draw, pre.away]);
      byPhase[key].y.push(outcome);
    }
    const liveBrier = brierMulti(live, ys);
    const baseBrier = brierMulti(base, ys);
    const liveLL = logLossMulti(live, ys);
    const baseLL = logLossMulti(base, ys);
    console.log(
      JSON.stringify(
        {
          sport: "football",
          snapshots: snaps.length,
          games: validation.football.games,
          live: { brier: liveBrier, logLoss: liveLL },
          baseline: { brier: baseBrier, logLoss: baseLL },
          byPhase: Object.fromEntries(
            Object.entries(byPhase).map(([k, v]) => [k, { n: v.y.length, liveBrier: brierMulti(v.live, v.y), baseBrier: brierMulti(v.base, v.y) }]),
          ),
        },
        null,
        2,
      ),
    );
    expect(snaps.length).toBeGreaterThan(100);
    expect(liveBrier).toBeLessThan(baseBrier);
    expect(liveLL).toBeLessThan(baseLL);
  });
});
