import { after, NextResponse } from "next/server";
import { getFootballBoard } from "@/lib/football";
import { recordFootballBoard } from "@/lib/ledger-hook";
import { slimFootballBoard } from "@/lib/client-board";
import { cachedResponse } from "@/lib/route-cache";
import { isAuthorized } from "@/lib/auth";
import { serveBoardSnapshot } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const league = url.searchParams.get("league") ?? "all";
  const force = url.searchParams.get("force") === "1";
  const days = Math.min(6, Math.max(1, Number(url.searchParams.get("days") ?? 5)));
  const canWrite = await isAuthorized(req);
  try {
    const snapshot = await serveBoardSnapshot(`/api/football?league=${encodeURIComponent(league)}&days=${days}`);
    if (snapshot) return snapshot;
    const board = await cachedResponse(
      `football:${league}:${days}`,
      10_000,
      force,
      async () => {
        const loaded = await getFootballBoard({ league, force, days });
        if (canWrite) after(() => recordFootballBoard(loaded).catch((e) => console.error("ledger football", e)));
        return slimFootballBoard(loaded);
      },
      (task) => after(task),
    );
    return NextResponse.json(board, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "football board failed" }, { status: 500 });
  }
}
