import { NextResponse } from "next/server";
import { summarizeLedger } from "@/lib/ledger";
import { aggregateLedger, summarizeLedgerFromGroups } from "@/lib/ledger-aggregate";
import { settleDuePredictions } from "@/lib/ledger-settle";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { liveValidationSummary, settleLivePredictions } from "@/lib/live-validation";
import { settleOverviewPicks } from "@/lib/overview-picks";
import { requireWriteAuth } from "@/lib/auth-route";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const settle = url.searchParams.get("settle") === "1";
  if (settle) {
    const denied = await requireWriteAuth(req);
    if (denied) return denied;
  }
  try {
    const db = await resolveLedgerDb();
    const settleReport = settle ? await settleDuePredictions(db) : null;
    const liveSettleReport = settle ? await settleLivePredictions(db) : null;
    if (settle) await settleOverviewPicks(db);
    const recent = await listPredictions(db, 50);
    const summary = db
      ? summarizeLedgerFromGroups(await aggregateLedger(db, ["sport", "verdict", "market_group", "model_version"]))
      : summarizeLedger(await listPredictions(null, Number.MAX_SAFE_INTEGER));
    const liveValidation = await liveValidationSummary(db);
    return NextResponse.json({
      storage: db ? "d1" : "memory",
      summary,
      settleReport,
      liveSettleReport,
      liveValidation,
      recent,
    });
  } catch {
    const rows = await listPredictions(null, Number.MAX_SAFE_INTEGER);
    return NextResponse.json({ storage: "memory", summary: summarizeLedger(rows), settleReport: null, liveValidation: null, recent: rows.slice(0, 50) });
  }
}

export async function POST(req: Request) {
  const denied = await requireWriteAuth(req);
  if (denied) return denied;
  try {
    const db = await resolveLedgerDb();
    const report = await settleDuePredictions(db);
    const liveSettleReport = await settleLivePredictions(db);
    const overviewPicks = await settleOverviewPicks(db);
    const liveValidation = await liveValidationSummary(db);
    return NextResponse.json({ storage: db ? "d1" : "memory", settleReport: report, liveSettleReport, liveValidation, overviewPicks });
  } catch {
    return NextResponse.json({ storage: "unavailable", settleReport: null, liveSettleReport: null, liveValidation: null, overviewPicks: null });
  }
}
