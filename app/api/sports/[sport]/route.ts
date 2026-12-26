import { after, NextResponse } from "next/server";
import { getSportBoard, isNewSportKey } from "@/lib/sports";
import { recordSportsBoard } from "@/lib/ledger-hook";
import { cachedResponse } from "@/lib/route-cache";
import { isAuthorized } from "@/lib/auth";
import { serveBoardSnapshot } from "@/lib/board-snapshots";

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
    const snapshot = await serveBoardSnapshot(`/api/sports/${sport}`);
    if (snapshot) return snapshot;
    const board = await cachedResponse(
      `sports:${sport}`,
      15_000,
      force,
      async () => {
        const loaded = await getSportBoard(sport, { force });
        const status = loaded.refresh.status === "failed" && loaded.games.length === 0 && !loaded.disabled ? 503 : 200;
        if (status === 200 && !loaded.disabled && canWrite) {
          after(() => recordSportsBoard(loaded).catch((e) => console.error("ledger", sport, e)));
        }
        return loaded;
      },
      (task) => after(task),
    );
    const status = board.refresh.status === "failed" && board.games.length === 0 && !board.disabled ? 503 : 200;
    return NextResponse.json(board, {
      status,
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : `${sport} board failed` }, { status: 500 });
  }
}
