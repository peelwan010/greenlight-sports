import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calibrationExperiment } from "./calibration";
import { marketComparison, runBasketballReplay, runFootballReplay, type BasketballReplay, type FootballReplay } from "./verdict-backtest";

const read = <T,>(name: string): T => JSON.parse(readFileSync(join(process.cwd(), "data", name), "utf8")) as T;

const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);

function line(name: string, s: { n: number; hitRate: number | null; meanProb: number | null; brier: number | null; ece: number | null; roi: number | null }) {
  return `${name.padEnd(26)} n=${String(s.n).padStart(6)}  hit=${pct(s.hitRate).padStart(6)}  meanP=${pct(s.meanProb).padStart(6)}  brier=${s.brier === null ? "n/a" : s.brier.toFixed(4)}  ece=${s.ece === null ? "n/a" : s.ece.toFixed(4)}  roi=${pct(s.roi)}`;
}

describe("exact-rule football backtest", () => {
  const replay = read<FootballReplay>("replay_football.json");
  const res = runFootballReplay(replay);
  const cmp = marketComparison(replay, res.predictions);

  it("replays the exact live verdict rule across three seasons", () => {
    expect(res.matches).toBeGreaterThan(1000);
    expect(res.predictions.length).toBeGreaterThan(50000);
    // Exactness anchors taken from footballVerdict: green needs >= 60%, lean sits in [55%, 60%),
    // and a green/lean verdict is never given below 55%.
    for (const p of res.predictions) {
      if (p.verdict === "green") expect(p.rawProb).toBeGreaterThanOrEqual(0.6);
      if (p.verdict === "lean") expect(p.rawProb).toBeGreaterThanOrEqual(0.55);
      if (p.verdict === "avoid") expect(p.rawProb).toBeLessThanOrEqual(0.1);
    }
    expect(res.byVerdict.green.n).toBeGreaterThan(100);
    expect(res.topPickSummary.n).toBeGreaterThan(1000);
  });

  it("prints the verdict, market and market-comparison tables", () => {
    const out: string[] = [];
    out.push("FOOTBALL by verdict");
    for (const [k, v] of Object.entries(res.byVerdict)) out.push(line(k, v));
    out.push("FOOTBALL top picks (4 per match)");
    out.push(line("top4", res.topPickSummary));
    out.push("FOOTBALL with closing odds (1X2 + O/U2.5)");
    for (const k of ["home", "draw", "away", "over25", "under25"]) if (res.byMarket[k]) out.push(line(k, res.byMarket[k]));
    out.push("FOOTBALL by group (top 8 by n)");
    for (const [k, v] of Object.entries(res.byGroup).sort((a, b) => b[1].n - a[1].n).slice(0, 8)) out.push(line(k, v));
    out.push(`MARKET model brier=${cmp.brier.model.toFixed(4)} vs market=${cmp.brier.market.toFixed(4)}; logloss ${cmp.logLoss.model.toFixed(4)} vs ${cmp.logLoss.market.toFixed(4)}; n=${cmp.nMarketPredictions}`);
    out.push(`MARKET favourite agreement: agree ${cmp.favouriteAgreement.agreeHits}/${cmp.favouriteAgreement.agree} (${pct(cmp.favouriteAgreement.agreeRate)}), disagree ${cmp.favouriteAgreement.disagreeHits}/${cmp.favouriteAgreement.disagree} (${pct(cmp.favouriteAgreement.disagreeRate)})`);
    out.push(`MARKET edge bets (model-market >= 4pts, prob>=40%): n=${cmp.edgeBets.n} roi=${pct(cmp.edgeBets.roi)}`);
    const cal = calibrationExperiment(res.predictions.filter((p) => p.outcome !== null).map((p) => ({ date: p.date, p: p.rawProb, y: p.outcome as number })));
    out.push(`CAL football all markets: raw brier=${cal.raw.brier.toFixed(4)} ece=${cal.raw.ece.toFixed(4)} | platt brier=${cal.platt.brier.toFixed(4)} ece=${cal.platt.ece.toFixed(4)} | isotonic brier=${cal.isotonic.brier.toFixed(4)} ece=${cal.isotonic.ece.toFixed(4)} | best=${cal.improved.best} (fit n=${cal.fit.n} ${cal.fit.from}..${cal.fit.to}; test n=${cal.test.n} ${cal.test.from}..${cal.test.to})`);
    console.log("\n" + out.join("\n"));
    expect(cmp.nMarketPredictions).toBeGreaterThan(5000);
  }, 30000);
});

describe("exact-rule basketball prop backtest", () => {
  const replay = read<BasketballReplay>("replay_basketball.json");
  const res = runBasketballReplay(replay);

  it("replays the exact live recommended-prop and verdict rules", () => {
    expect(res.players).toBeGreaterThan(300);
    expect(res.predictions.length).toBeGreaterThan(20000);
    // Exactness anchors from propVerdict: green needs >= 64%, lean >= 55%.
    for (const p of res.predictions) {
      if (p.verdict === "green") expect(p.rawProb).toBeGreaterThanOrEqual(0.64);
      if (p.verdict === "lean") expect(p.rawProb).toBeGreaterThanOrEqual(0.55);
    }
    expect(res.byVerdict.green.n).toBeGreaterThan(10);
  });

  it("prints the prop verdict and per-stat tables", () => {
    const out: string[] = [];
    out.push("BASKETBALL recommended props by verdict");
    for (const [k, v] of Object.entries(res.byVerdict)) out.push(line(k, v));
    out.push("BASKETBALL recommended props by stat");
    for (const [k, v] of Object.entries(res.byStat)) out.push(line(k, v));
    out.push("BASKETBALL by stat:verdict");
    for (const [k, v] of Object.entries(res.byStatVerdict)) if (v.n >= 30) out.push(line(k, v));
    out.push("BASKETBALL top prop of each game");
    out.push(line("top1", res.topPickSummary));
    const cal = calibrationExperiment(res.predictions.filter((p) => p.outcome !== null).map((p) => ({ date: p.date, p: p.rawProb, y: p.outcome as number })));
    out.push(`CAL props all: raw brier=${cal.raw.brier.toFixed(4)} logloss=${cal.raw.logLoss.toFixed(4)} ece=${cal.raw.ece.toFixed(4)} | platt brier=${cal.platt.brier.toFixed(4)} logloss=${cal.platt.logLoss.toFixed(4)} ece=${cal.platt.ece.toFixed(4)} | isotonic brier=${cal.isotonic.brier.toFixed(4)} logloss=${cal.isotonic.logLoss.toFixed(4)} ece=${cal.isotonic.ece.toFixed(4)} | best=${cal.improved.best} plattA=${cal.plattModel.a.toFixed(4)} plattB=${cal.plattModel.b.toFixed(4)} (fit n=${cal.fit.n} ${cal.fit.from}..${cal.fit.to}; test n=${cal.test.n} ${cal.test.from}..${cal.test.to})`);
    console.log("\n" + out.join("\n"));
    expect(cal.test.n).toBeGreaterThan(1000);
  }, 30000);
});
