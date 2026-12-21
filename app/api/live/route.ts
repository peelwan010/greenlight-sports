import { NextResponse } from "next/server";
import { getLiveBoard } from "@/lib/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    // No route cache here: the live board either returns data from the current
    // provider poll, or the retained last-known-good snapshot when a provider fails.
    const board = await getLiveBoard({ force });
    return NextResponse.json(board, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "live board failed" }, { status: 500 });
  }
}
