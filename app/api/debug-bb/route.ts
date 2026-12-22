import { NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";
import { slimBasketballBoard } from "@/lib/client-board";

export async function GET() {
  try {
    const board = await getBasketballBoard({ force: true });
    const slim = slimBasketballBoard(board);
    return NextResponse.json({
      ok: true,
      refresh: board.refresh,
      games: board.games.length,
      slimGames: slim.games.length,
    });
  } catch (e) {
    return NextResponse.json({
      ok: false,
      name: e instanceof Error ? e.name : typeof e,
      message: e instanceof Error ? e.message : String(e),
      stack: e instanceof Error ? (e.stack ?? "").slice(0, 2000) : "",
      cause: e instanceof Error && e.cause ? String(e.cause).slice(0, 500) : null,
    });
  }
}
