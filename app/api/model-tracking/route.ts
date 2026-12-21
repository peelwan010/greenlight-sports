import { NextResponse } from "next/server";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { buildModelTracking } from "@/lib/model-tracking";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const rows = await listPredictions(db, 5000);
    return NextResponse.json({ storage: db ? "d1" : "memory", ...buildModelTracking(rows) });
  } catch {
    return NextResponse.json({ storage: "unavailable", ...buildModelTracking([]) });
  }
}
