import { buildAccuracyReport, buildAccuracyReportFromGroups, buildMarketBenchmark } from "./accuracy-report";
import { aggregateLedger } from "./ledger-aggregate";
import { listPredictions, type D1Like } from "./ledger-store";

/** Full-ledger accuracy report: SQL aggregates on D1, in-memory rows otherwise. */
export async function loadAccuracyReport(db: D1Like | null, now = new Date()) {
  if (db) {
    const groups = await aggregateLedger(db, ["sport", "verdict"]);
    let benchmark = [] as ReturnType<typeof buildMarketBenchmark>;
    try {
      const res = await db.prepare(
        `SELECT sport, market_group, predicted_at, settled_at, outcome, raw_prob, market_no_vig_prob, closing_market_no_vig_prob
         FROM predictions WHERE settled_at IS NOT NULL AND market_no_vig_prob IS NOT NULL
         ORDER BY predicted_at DESC LIMIT 50000`,
      ).all();
      const rows = ((res.results ?? []) as any[]).map((r) => ({
        predictionId: "", sport: r.sport, marketGroup: r.market_group, predictedAt: r.predicted_at,
        settledAt: r.settled_at, outcome: r.outcome, rawProb: r.raw_prob,
        marketNoVigProb: r.market_no_vig_prob, closingMarketNoVigProb: r.closing_market_no_vig_prob,
      })) as any[];
      benchmark = buildMarketBenchmark(rows);
    } catch (e) {
      console.warn("market benchmark query failed", e);
    }
    return {
      storage: "d1" as const,
      ...buildAccuracyReportFromGroups(groups, now),
      marketBenchmark: benchmark,
      benchmarkNote: null,
    };
  }
  const rows = await listPredictions(null, Number.MAX_SAFE_INTEGER);
  return { storage: "memory" as const, ...buildAccuracyReport(rows, now) };
}
