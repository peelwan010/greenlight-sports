import { NextResponse } from "next/server";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";
import { buildModelBotReport } from "@/lib/model-bot";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const rows = await listPredictions(db, 5000);
    return NextResponse.json({ storage: db ? "d1" : "memory", ...buildModelBotReport(rows) });
  } catch {
    return NextResponse.json({ storage: "unavailable", ...buildModelBotReport([]) });
  }
}
