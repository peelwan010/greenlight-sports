import { after, NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";
import { recordBasketballBoard } from "@/lib/ledger-hook";
import { slimBasketballBoard } from "@/lib/client-board";
import { cachedResponse } from "@/lib/route-cache";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { isAuthorized } from "@/lib/auth";
import { serveBoardSnapshot } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  const canWrite = await isAuthorized(req);
  try {
    if (!(await isSportEnabled("nba"))) {
      return NextResponse.json(
        { disabled: true, sport: "nba", league: "NBA", message: SPORT_DISABLED_MESSAGE, settingsHref: "/settings/sports" },
        { status: 423, headers: { "Cache-Control": "no-store" } },
      );
    }
    const snapshot = await serveBoardSnapshot("/api/basketball");
    if (snapshot) return snapshot;
    const board = await cachedResponse(
      "basketball",
      10_000,
      force,
      async () => {
        const loaded = await getBasketballBoard({ force });
        if (canWrite) after(() => recordBasketballBoard(loaded).catch((e) => console.error("ledger basketball", e)));
        return slimBasketballBoard(loaded);
      },
      (task) => after(task),
    );
    return NextResponse.json(board, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "basketball board failed" }, { status: 500 });
  }
}
