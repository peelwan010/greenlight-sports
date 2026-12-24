import { NextResponse } from "next/server";
import { resolveLedgerDb } from "@/lib/ledger-store";
import { buildOperationsSnapshot } from "@/lib/operations";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    return NextResponse.json(await buildOperationsSnapshot(db));
  } catch (e) {
    console.error("operations snapshot", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not load operations status" }, { status: 500 });
  }
}
