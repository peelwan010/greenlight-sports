import { NextResponse } from "next/server";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET() {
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
  return serveBoardSnapshotOr503("/api/basketball");
}
