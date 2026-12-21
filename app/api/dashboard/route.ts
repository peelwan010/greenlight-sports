import { after, NextResponse } from "next/server";
import { getSportDashboard } from "@/lib/dashboard-window";
import { recordBasketballBoard, recordFootballBoard } from "@/lib/ledger-hook";
import { cachedResponse } from "@/lib/route-cache";
import type { SportKey } from "@/lib/tab-window";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sport: SportKey = searchParams.get("sport") === "basketball" ? "basketball" : "football";
  const force = searchParams.get("force") === "1";
  try {
    const dashboard = await cachedResponse(
      `dashboard:${sport}`,
      10_000,
      force,
      async () => {
        const result = await getSportDashboard(sport, { force: false });
        if (result.sport === "football") {
          recordFootballBoard(result.board).catch((e) => console.error("ledger football", e));
        } else {
          recordBasketballBoard(result.board).catch((e) => console.error("ledger basketball", e));
        }
        return result;
      },
      (task) => after(task),
    );
    return NextResponse.json(dashboard, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "dashboard failed" }, { status: 500 });
  }
}
