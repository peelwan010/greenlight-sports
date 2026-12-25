import { NextResponse } from "next/server";
import { buildAccuracyReport } from "@/lib/accuracy-report";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const rows = await listPredictions(db, 5000);
    return NextResponse.json(
      { storage: db ? "d1" : "memory", ...buildAccuracyReport(rows) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { storage: "unavailable", ...buildAccuracyReport([]) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}
