import { NextResponse } from "next/server";
import { buildAccuracyReport } from "@/lib/accuracy-report";
import { loadAccuracyReport } from "@/lib/accuracy-data";
import { resolveLedgerDb } from "@/lib/ledger-store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const report = await loadAccuracyReport(db);
    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { storage: "unavailable", ...buildAccuracyReport([]) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}
