import { NextResponse } from "next/server";
import { resolveLedgerDb } from "@/lib/ledger-store";
import { diagnoseHealth, isHealAction, performHeal } from "@/lib/self-heal";
import { requireWriteAuth } from "@/lib/auth-route";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await resolveLedgerDb();
    const report = await diagnoseHealth(db);
    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Health check failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(req: Request) {
  const denied = await requireWriteAuth(req);
  if (denied) return denied;
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Send a JSON body with an action" }, { status: 400 });
  }
  const action = body && typeof body === "object" ? (body as { action?: unknown }).action : undefined;
  if (!isHealAction(action)) {
    return NextResponse.json({ error: "Unknown repair action" }, { status: 400 });
  }
  try {
    const db = await resolveLedgerDb();
    const result = await performHeal(action, db);
    const report = await diagnoseHealth(db);
    return NextResponse.json({ result, report }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Repair failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
