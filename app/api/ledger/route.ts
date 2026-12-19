import { NextResponse } from "next/server";
import { summarizeLedger } from "@/lib/ledger";
import { settleDuePredictions } from "@/lib/ledger-settle";
import { listPredictions, resolveLedgerDb } from "@/lib/ledger-store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const settle = url.searchParams.get("settle") === "1";
  try {
    const db = await resolveLedgerDb();
    const settleReport = settle ? await settleDuePredictions(db) : null;
    const rows = await listPredictions(db, 5000);
    return NextResponse.json({
      storage: db ? "d1" : "memory",
      summary: summarizeLedger(rows),
      settleReport,
      recent: rows.slice(0, 50),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "ledger failed" }, { status: 500 });
  }
}

export async function POST() {
  try {
    const db = await resolveLedgerDb();
    const report = await settleDuePredictions(db);
    return NextResponse.json({ storage: db ? "d1" : "memory", settleReport: report });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "settle failed" }, { status: 500 });
  }
}
