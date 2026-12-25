import { NextResponse } from "next/server";
import { runLearning, learningStatus } from "@/lib/learn";
import { resolveLedgerDb } from "@/lib/ledger-store";
import { DEFAULT_SETTINGS } from "@/lib/model-settings";
import { requireWriteAuth } from "@/lib/auth-route";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    if (!db) return NextResponse.json({ storage: "memory", settings: DEFAULT_SETTINGS, experiments: [] });
    const status = await learningStatus(db);
    return NextResponse.json({ storage: "d1", ...status });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "learning status failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const denied = await requireWriteAuth(req);
  if (denied) return denied;
  try {
    const db = await resolveLedgerDb();
    if (!db) return NextResponse.json({ ok: false, skipped: "D1 ledger is not bound in this environment" }, { status: 503 });
    const report = await runLearning(db);
    return NextResponse.json({ storage: "d1", ...report });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "learning failed" }, { status: 500 });
  }
}
