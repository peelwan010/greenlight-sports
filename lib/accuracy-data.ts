import { buildAccuracyReport, buildAccuracyReportFromGroups } from "./accuracy-report";
import { aggregateLedger } from "./ledger-aggregate";
import { listPredictions, type D1Like } from "./ledger-store";

/** Full-ledger accuracy report: SQL aggregates on D1, in-memory rows otherwise. */
export async function loadAccuracyReport(db: D1Like | null, now = new Date()) {
  if (db) {
    const groups = await aggregateLedger(db, ["sport", "verdict"]);
    return { storage: "d1" as const, ...buildAccuracyReportFromGroups(groups, now) };
  }
  const rows = await listPredictions(null, Number.MAX_SAFE_INTEGER);
  return { storage: "memory" as const, ...buildAccuracyReport(rows, now) };
}
