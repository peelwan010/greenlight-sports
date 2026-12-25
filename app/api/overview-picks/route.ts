import { NextResponse } from "next/server";
import { overviewPicksOverview } from "@/lib/overview-picks";
import { resolveLedgerDb } from "@/lib/ledger-store";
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
    const { summary, settle: settleReport, fallback } = await overviewPicksOverview(db, { settle });
    return NextResponse.json({ storage: fallback || !db ? "memory" : "d1", summary, settleReport });
  } catch {
    const { summary, settle: settleReport } = await overviewPicksOverview(null, { settle });
    return NextResponse.json({ storage: "memory", summary, settleReport });
  }
}

export async function POST(req: Request) {
  const denied = await requireWriteAuth(req);
  if (denied) return denied;
  try {
    const db = await resolveLedgerDb();
    const { summary, settle: settleReport, fallback } = await overviewPicksOverview(db, { settle: true });
    return NextResponse.json({ storage: fallback || !db ? "memory" : "d1", summary, settleReport });
  } catch {
    const { summary, settle: settleReport } = await overviewPicksOverview(null, { settle: true });
    return NextResponse.json({ storage: "memory", summary, settleReport });
  }
}
