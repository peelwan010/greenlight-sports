import { after, NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";
import { recordBasketballBoard } from "@/lib/ledger-hook";
import { slimBasketballBoard } from "@/lib/client-board";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  try {
    const board = await getBasketballBoard({ force });
    after(() => recordBasketballBoard(board).catch((e) => console.error("ledger basketball", e)));
    return NextResponse.json(slimBasketballBoard(board), {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "basketball board failed" }, { status: 500 });
  }
}
