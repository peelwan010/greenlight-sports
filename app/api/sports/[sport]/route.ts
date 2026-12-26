import { NextResponse } from "next/server";
import { isNewSportKey } from "@/lib/sports";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { serveBoardSnapshotOr503 } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ sport: string }> }) {
  const { sport } = await ctx.params;
  if (!isNewSportKey(sport)) {
    return NextResponse.json({ error: "sport must be one of mlb, tennis" }, { status: 404 });
  }
  const settingKey = sport === "mlb" ? "mlb" : "tennis";
  try {
    if (!(await isSportEnabled(settingKey))) {
      return NextResponse.json(
        { disabled: true, sport, message: SPORT_DISABLED_MESSAGE, settingsHref: "/settings/sports" },
        { status: 423, headers: { "Cache-Control": "no-store" } },
      );
    }
  } catch {
    // Settings lookup failure must not block a saved snapshot.
  }
  return serveBoardSnapshotOr503(`/api/sports/${sport}`);
}
