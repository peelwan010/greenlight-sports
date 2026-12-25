import { after, NextResponse } from "next/server";
import { getSportBoard, isNewSportKey } from "@/lib/sports";
import { recordSportsBoard } from "@/lib/ledger-hook";
import { isAuthorized } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ sport: string }> }) {
  const { sport } = await ctx.params;
  if (!isNewSportKey(sport)) {
    return NextResponse.json({ error: "sport must be one of mlb, tennis" }, { status: 404 });
  }
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  const canWrite = await isAuthorized(req);
  try {
    const board = await getSportBoard(sport, { force });
    const status = board.refresh.status === "failed" && board.games.length === 0 && !board.disabled ? 503 : 200;
    if (status === 200 && !board.disabled && canWrite) {
      after(() => recordSportsBoard(board).catch((e) => console.error("ledger", sport, e)));
    }
    return NextResponse.json(board, { status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : `${sport} board failed` }, { status: 500 });
  }
}
