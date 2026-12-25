import { NextResponse } from "next/server";
import { summarizeLedger } from "@/lib/ledger";
import { settleDuePredictions } from "@/lib/ledger-settle";
import { countLedgerTotals, listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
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
    const rows = await listPredictions(db, 5000);
    const totals = await countLedgerTotals(db);
    const liveValidation = await liveValidationSummary(db);
    return NextResponse.json({
      storage: db ? "d1" : "memory",
      summary: { ...summarizeLedger(rows), ...totals },
      settleReport,
      liveSettleReport,
      liveValidation,
      recent: rows.slice(0, 50),
    });
  } catch {
    const rows = await listPredictions(null, 5000);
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
