import { after, NextResponse } from "next/server";
import { getSportDashboard } from "@/lib/dashboard-window";
import { recordBasketballBoard, recordFootballBoard } from "@/lib/ledger-hook";
import { cachedResponse } from "@/lib/route-cache";
import type { SportKey } from "@/lib/tab-window";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { isAuthorized } from "@/lib/auth";
import { serveBoardSnapshot } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sport: SportKey = searchParams.get("sport") === "basketball" ? "basketball" : "football";
  const force = searchParams.get("force") === "1";
  const canWrite = await isAuthorized(request);
  try {
    if (sport === "basketball" && !(await isSportEnabled("nba"))) {
      return NextResponse.json(
        { disabled: true, sport: "nba", league: "NBA", message: SPORT_DISABLED_MESSAGE, settingsHref: "/settings/sports" },
        { status: 423, headers: { "Cache-Control": "no-store" } },
      );
    }
    const snapshot = await serveBoardSnapshot(`/api/dashboard?sport=${sport}`);
    if (snapshot) return snapshot;
    const dashboard = await cachedResponse(
      `dashboard:${sport}`,
      10_000,
      force,
      async () => {
        const result = await getSportDashboard(sport, { force });
        if (canWrite) {
          if (result.sport === "football") {
            recordFootballBoard(result.board).catch((e) => console.error("ledger football", e));
          } else {
            recordBasketballBoard(result.board).catch((e) => console.error("ledger basketball", e));
          }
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
