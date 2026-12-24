import { NextResponse } from "next/server";
import { countLedgerTotals, listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { buildModelBotReport } from "@/lib/model-bot";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const rows = await listPredictions(db, 5000);
    const totals = await countLedgerTotals(db);
    return NextResponse.json({ storage: db ? "d1" : "memory", totals, ...buildModelBotReport(rows) });
  } catch {
    return NextResponse.json({
      storage: "unavailable",
      totals: { total: 0, settled: 0, pushes: 0, pending: 0 },
      ...buildModelBotReport([]),
    });
  }
}
