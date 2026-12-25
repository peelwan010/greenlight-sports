import { NextResponse } from "next/server";
import { getLiveBoard } from "@/lib/live";
import { resolveLedgerDb } from "@/lib/ledger-store";
import { recordLivePredictions, snapshotsFromBoard } from "@/lib/live-validation";
import { isAuthorized } from "@/lib/auth";

const LIVE_CACHE_MS = 10_000;
let liveCache: { at: number; board: Awaited<ReturnType<typeof getLiveBoard>> } | null = null;

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const force = url.searchParams.get("force") === "1";
  const canWrite = await isAuthorized(req);
  try {
    // No route cache here: the live board either returns data from the current
    // provider poll, or the retained last-known-good snapshot when a provider fails.
    const now = Date.now();
    const fresh = !force && liveCache !== null && now - liveCache.at < LIVE_CACHE_MS;
    const board = fresh ? liveCache!.board : await getLiveBoard({ force });
    if (!fresh) {
      liveCache = { at: now, board };
      if (canWrite) {
        try {
          const snapshots = snapshotsFromBoard(board);
          if (snapshots.length) await recordLivePredictions(snapshots, await resolveLedgerDb());
        } catch (e) {
          console.error("live validation record", e);
        }
      }
    }
    return NextResponse.json(board, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "live board failed" }, { status: 500 });
  }
}
