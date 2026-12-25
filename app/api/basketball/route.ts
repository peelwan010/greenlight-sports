import { after, NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";
import { recordBasketballBoard } from "@/lib/ledger-hook";
import { slimBasketballBoard } from "@/lib/client-board";
import { isSportEnabled, SPORT_DISABLED_MESSAGE } from "@/lib/sport-settings";
import { isAuthorized } from "@/lib/auth";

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
    const board = await getBasketballBoard({ force });
    if (canWrite) after(() => recordBasketballBoard(board).catch((e) => console.error("ledger basketball", e)));
    return NextResponse.json(slimBasketballBoard(board), {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "basketball board failed" }, { status: 500 });
  }
}
