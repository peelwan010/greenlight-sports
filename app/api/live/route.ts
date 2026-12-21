import { after, NextResponse } from "next/server";
import { getLiveBoard } from "@/lib/live";
import { cachedResponse } from "@/lib/route-cache";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const board = await cachedResponse("live", 4_000, force, () => getLiveBoard({ force: false }), (task) => after(task));
    return NextResponse.json(board, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=4, stale-while-revalidate=10" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "live board failed" }, { status: 500 });
  }
}
