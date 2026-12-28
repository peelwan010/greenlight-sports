import { after, NextResponse } from "next/server";
import { getBasketballBoard } from "@/lib/basketball";
import { getFootballBoard } from "@/lib/football";
import { getArchivedDayBoard, isDayKey, type DaySport } from "@/lib/day-archive";
import { resolveLedgerDb } from "@/lib/ledger-store";
import { loadSettings } from "@/lib/model-settings";
import { cachedResponse } from "@/lib/route-cache";
import { isSportEnabled } from "@/lib/sport-settings";
import { isAuthorized } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const rawDay = url.searchParams.get("day");
  const day = isDayKey(rawDay) ? rawDay : "today";
  const sportParam = url.searchParams.get("sport");
  const sport: DaySport | "all" = sportParam === "football" || sportParam === "basketball" ? sportParam : "all";
  const force = url.searchParams.get("force") === "1";
  const canWrite = await isAuthorized(req);
  try {
    const board = await cachedResponse(
      `days:${day}:${sport}`,
      15_000,
      force,
      async () => {
        if (day !== "yesterday") {
          const settings = await loadSettings(await resolveLedgerDb());
          const jobs: Promise<unknown>[] = [];
          if (sport !== "basketball") jobs.push(getFootballBoard({ force, days: 4, settings }));
          if (sport !== "football" && (await isSportEnabled("nba"))) jobs.push(getBasketballBoard({ force, days: 4, settings }));
          await Promise.allSettled(jobs);
        }
        return getArchivedDayBoard(day, { sport, refreshResults: day === "yesterday" && canWrite });
      },
      (task) => after(task),
    );
    return NextResponse.json(board, {
      headers: force ? { "Cache-Control": "no-store" } : { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=60" },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "day board failed" }, { status: 500 });
  }
}
