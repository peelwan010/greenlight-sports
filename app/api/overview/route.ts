import { after, NextResponse } from "next/server";
import { getOverviewWithBoards } from "@/lib/dashboard-window";
import { slimOverview } from "@/lib/client-board";
import { recordBasketballBoard, recordFootballBoard, recordSportsBoard } from "@/lib/ledger-hook";
import { syncOverviewPicks } from "@/lib/overview-picks";
import { cachedResponse } from "@/lib/route-cache";
import { isAuthorized } from "@/lib/auth";
import { serveBoardSnapshot } from "@/lib/board-snapshots";

export const dynamic = "force-dynamic";

async function loadOverview(force: boolean, canWrite: boolean) {
  const { overview, footballBoard, basketballBoard, sportsBoards } = await getOverviewWithBoards({ force });
  if (canWrite) {
    if (footballBoard) {
      recordFootballBoard(footballBoard).catch((e) => console.error("ledger football", e));
    }
    if (basketballBoard) {
      recordBasketballBoard(basketballBoard).catch((e) => console.error("ledger basketball", e));
    }
    for (const board of sportsBoards) {
      recordSportsBoard(board).catch((e) => console.error("ledger", board.sport, e));
    }
    syncOverviewPicks({ overview, football: footballBoard, basketball: basketballBoard, sports: sportsBoards }).catch((e) => console.error("overview picks", e));
  }
  return slimOverview(overview);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const force = searchParams.get("force") === "1";
  const canWrite = await isAuthorized(request);
  try {
    const snapshot = await serveBoardSnapshot("/api/overview");
    if (snapshot) return snapshot;
    const payload = await cachedResponse("overview", 10_000, force, () => loadOverview(force, canWrite), (task) => after(task));
    return NextResponse.json(payload, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "overview failed" }, { status: 500 });
  }
}
