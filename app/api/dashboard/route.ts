import { NextResponse } from "next/server";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";
import { dashboardSnapshotPath, parseBoardTab } from "@/lib/board-slices";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const sport = url.searchParams.get("sport") === "basketball" ? "basketball" : "football";
  if (sport === "basketball") {
    try {
      if (!(await isSportEnabled("nba"))) {
        return NextResponse.json(
          { disabled: true, sport: "nba", league: "NBA", message: SPORT_DISABLED_MESSAGE, settingsHref: "/settings/sports" },
          { status: 423, headers: { "Cache-Control": "no-store" } },
        );
      }
    } catch {
      // Settings lookup failure must not block a saved snapshot.
    }
  }
  const { input, fallbacks } = dashboardSnapshotPath(sport, parseBoardTab(url.searchParams.get("tab")));
  return serveBoardSnapshotOr503(input, { fallbacks });
}
