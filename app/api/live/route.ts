import { NextResponse } from "next/server";
import { getLiveBoard } from "@/lib/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const board = await getLiveBoard({ force });
    return NextResponse.json(board, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=45" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "live board failed" }, { status: 500 });
  }
}
