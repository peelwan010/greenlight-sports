import { NextRequest, NextResponse } from "next/server";
import { espnJson } from "@/lib/espn";
import { getBasketballBoard } from "@/lib/basketball";
import { loadProplineNbaMarkets } from "@/lib/propline";

export async function GET(req: NextRequest) {
  const stage = req.nextUrl.searchParams.get("stage") ?? "board";
  try {
    if (stage === "espn") {
      const data = await espnJson("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard", true);
      return NextResponse.json({ ok: true, stage, events: (data as any)?.events?.length ?? -1 });
    }
    if (stage === "propline") {
      const snap = await loadProplineNbaMarkets(true);
      return NextResponse.json({ ok: true, stage, markets: snap.markets.length, error: snap.error, stale: snap.stale });
    }
    const board = await getBasketballBoard({
      force: true,
      skipPropline: stage === "nopline",
      skipArchive: stage === "noarchive",
    });
    return NextResponse.json({ ok: true, stage, refresh: board.refresh, games: board.games.length, players: board.players.length });
  } catch (e) {
    return NextResponse.json({
      ok: false,
      stage,
      name: e instanceof Error ? e.name : typeof e,
      message: e instanceof Error ? e.message : String(e),
      stack: e instanceof Error ? (e.stack ?? "").slice(0, 1200) : "",
    });
  }
}
