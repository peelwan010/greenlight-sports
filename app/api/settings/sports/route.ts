import { NextResponse } from "next/server";
import { resolveLedgerDb } from "@/lib/ledger-store";
import {
  FIXED_SPORTS,
  getResolvedSportSettings,
  isSwitchableSport,
  saveSportSetting,
} from "@/lib/sport-settings";
import { requireWriteAuth } from "@/lib/auth-route";

export const dynamic = "force-dynamic";

async function payload(now = new Date()) {
  const db = await resolveLedgerDb();
  const sports = await getResolvedSportSettings({ now, db });
  return {
    now: now.toISOString(),
    sports: sports.filter((s) => s.key !== "mlb"),
    fixed: FIXED_SPORTS.map((s) => ({ ...s, enabled: true, source: "Always available year-round" })),
  };
}

export async function GET() {
  try {
    return NextResponse.json(await payload(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "sports settings failed" }, { status: 500 });
  }
}

async function update(req: Request) {
  const denied = await requireWriteAuth(req);
  if (denied) return denied;
  try {
    const body = (await req.json()) as { sport?: string; mode?: string; enabled?: boolean };
    const sport = String(body.sport ?? "");
    if (!isSwitchableSport(sport)) {
      return NextResponse.json({ error: "sport must be one of nba, mlb, tennis" }, { status: 400 });
    }
    const mode = body.mode ?? (typeof body.enabled === "boolean" ? (body.enabled ? "on" : "off") : undefined);
    if (mode !== "auto" && mode !== "on" && mode !== "off") {
      return NextResponse.json({ error: "mode must be auto, on or off" }, { status: 400 });
    }
    const db = await resolveLedgerDb();
    await saveSportSetting(sport, mode, db);
    return NextResponse.json({ ...(await payload()), updated: { sport, mode } }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const message = e instanceof Error ? e.message : "saving sport setting failed";
    if (/daily row write limit|write budget/i.test(message)) {
      return NextResponse.json(
        { error: "The daily database write limit is reached, so changes can't be saved until 00:00 UTC.", code: "write_limit" },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const POST = update;
export const PATCH = update;
