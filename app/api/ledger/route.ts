import { NextResponse } from "next/server";
import { summarizeLedger } from "@/lib/ledger";
import { settleDuePredictions } from "@/lib/ledger-settle";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { settleOverviewPicks } from "@/lib/overview-picks";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const settle = url.searchParams.get("settle") === "1";
  try {
    const db = await resolveLedgerDb();
    const settleReport = settle ? await settleDuePredictions(db) : null;
    if (settle) await settleOverviewPicks(db);
    const rows = await listPredictions(db, 5000);
    return NextResponse.json({
      storage: db ? "d1" : "memory",
      summary: summarizeLedger(rows),
      settleReport,
      recent: rows.slice(0, 50),
    });
  } catch {
    const rows = await listPredictions(null, 5000);
    return NextResponse.json({ storage: "memory", summary: summarizeLedger(rows), settleReport: null, recent: rows.slice(0, 50) });
  }
}

export async function POST() {
  try {
    const db = await resolveLedgerDb();
    const report = await settleDuePredictions(db);
    const overviewPicks = await settleOverviewPicks(db);
    return NextResponse.json({ storage: db ? "d1" : "memory", settleReport: report, overviewPicks });
  } catch {
    return NextResponse.json({ storage: "unavailable", settleReport: null, overviewPicks: null });
  }
}
