import { after, NextResponse } from "next/server";
import { getOverviewWithBoards } from "@/lib/dashboard-window";
import { slimOverview } from "@/lib/client-board";
import { recordBasketballBoard, recordFootballBoard } from "@/lib/ledger-hook";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const force = searchParams.get("force") === "1";
  try {
    const { overview, footballBoard, basketballBoard } = await getOverviewWithBoards({ force });
    if (footballBoard) {
      after(() => recordFootballBoard(footballBoard).catch((e) => console.error("ledger football", e)));
    }
    if (basketballBoard) {
      after(() => recordBasketballBoard(basketballBoard).catch((e) => console.error("ledger basketball", e)));
    }
    return NextResponse.json(slimOverview(overview), {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "overview failed" }, { status: 500 });
  }
}
