/**
 * Walk-forward backtest for the team-sport models added in the multi-sport expansion.
 *
 * Ratings come from the previous completed season's final standings, and each game is
 * predicted with only those pre-season ratings (no in-season or future information).
 * Run with:
 *   npx esbuild scripts/backtest_sports.ts --bundle --platform=node --format=esm --outfile=/tmp/backtest_sports.mjs \
 *     && node /tmp/backtest_sports.mjs
 */
import { parseMlbStandings } from "../lib/sports/baseball";
import { parseNhlStandings } from "../lib/sports/hockey";
import { parseTeamRates } from "../lib/sports/standings";
import {
  backtestMlb,
  backtestNhl,
  backtestNfl,
  type BinaryMetrics,
  type TeamBacktestResult,
} from "../lib/sports/validation";

const UA = "GreenLight backtest (research; contact: local)";

async function fetchJson(url: string): Promise<any> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
}

function dateSeries(start: string, end: string, stepDays: number): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 10).replace(/-/g, ""));
    d.setUTCDate(d.getUTCDate() + stepDays);
  }
  return out;
}

async function fetchScoreboards(base: string, dates: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < dates.length; i += 4) {
    const chunk = dates.slice(i, i + 4);
    const results = await Promise.all(chunk.map((d) => fetchJson(`${base}?dates=${d}`)));
    out.push(...results);
  }
  return out;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function winRow(label: string, r: TeamBacktestResult): string {
  const w: BinaryMetrics = r.win;
  return `| ${label} | ${r.n} | ${r.skipped} | ${pct(w.accuracy)} | ${w.brier.toFixed(4)} | ${r.baseline.brier.toFixed(4)} | ${w.logLoss.toFixed(4)} | ${r.baseline.logLoss.toFixed(4)} | ${pct(w.meanPredicted)} vs ${pct(w.observed)} |`;
}

function totalRow(label: string, r: TeamBacktestResult): string {
  return `| ${label} | ${r.total.n} | ${r.total.mae.toFixed(2)} | ${r.total.rmse.toFixed(2)} | ${r.total.bias.toFixed(2)} |`;
}

async function main() {
  const mlbDates = dateSeries("2025-05-15", "2025-09-20", 7);
  const nhlDates = dateSeries("2025-10-08", "2025-12-20", 4);
  const nflDates = dateSeries("2025-09-07", "2025-12-21", 7);

  const [mlbStandings, nhlStandings, nflStandings] = await Promise.all([
    fetchJson("https://site.api.espn.com/apis/v2/sports/baseball/mlb/standings?season=2024"),
    fetchJson("https://site.api.espn.com/apis/v2/sports/hockey/nhl/standings?season=20242025"),
    fetchJson("https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season=2024"),
  ]);
  const [mlbBoards, nhlBoards, nflBoards] = await Promise.all([
    fetchScoreboards("https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard", mlbDates),
    fetchScoreboards("https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard", nhlDates),
    fetchScoreboards("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard", nflDates),
  ]);

  const { completedTeamGames } = await import("../lib/sports/validation");
  const mlb = backtestMlb(completedTeamGames(mlbBoards), parseMlbStandings(mlbStandings));
  const nhl = backtestNhl(completedTeamGames(nhlBoards), parseNhlStandings(nhlStandings));
  const nfl = backtestNfl(completedTeamGames(nflBoards), parseTeamRates(nflStandings));

  const rows = [
    ["MLB 2025 (ratings: 2024 final standings)", mlb],
    ["NHL 2025-26 (ratings: 2024-25 final standings)", nhl],
    ["NFL 2025 (ratings: 2024 final standings)", nfl],
  ] as const;

  console.log("## Moneyline (home win) validation\n");
  console.log("| Sample | Games | Skipped | Accuracy | Model Brier | Baseline Brier | Model log loss | Baseline log loss | Mean predicted vs observed |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const [label, r] of rows) console.log(winRow(label, r));
  console.log("\n## Totals validation\n");
  console.log("| Sample | Games | MAE | RMSE | Bias (predicted - actual) |");
  console.log("| --- | ---: | ---: | ---: | ---: |");
  for (const [label, r] of rows) console.log(totalRow(label, r));
  console.log("\n## Calibration bins (model predicted vs observed home-win rate)\n");
  for (const [label, r] of rows) {
    console.log(`### ${label}`);
    console.log("| Bin | Games | Predicted | Observed |");
    console.log("| --- | ---: | ---: | ---: |");
    for (const b of r.win.calibration) {
      if (b.n === 0) continue;
      console.log(`| ${Math.round(b.low * 100)}-${Math.round(b.high * 100)}% | ${b.n} | ${pct(b.predicted)} | ${pct(b.observed)} |`);
    }
    console.log("");
  }
  console.log("Dates — MLB:", mlbDates.join(", "));
  console.log("Dates — NHL:", nhlDates.join(", "));
  console.log("Dates — NFL:", nflDates.join(", "));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
