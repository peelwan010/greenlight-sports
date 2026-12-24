import { describe, expect, it, vi } from "vitest";
import { mergeFinished } from "./dashboard-window";
import { splitDashboardWindow } from "./tab-window";
import { cachedResponse, resetRouteCache } from "./route-cache";
import type { FootballDashboard } from "./dashboard-window";
import type { BasketballDashboard } from "./dashboard-window";
import type { DayFixture } from "./day-archive";

function fixture(sport: "football" | "basketball", id: string, completedAt: string): DayFixture {
  return {
    sport,
    id,
    dayIst: "2026-12-19",
    league: `League ${id}`,
    leagueShort: null,
    kickoff: completedAt,
    homeTeam: "Home",
    awayTeam: "Away",
    homeScore: 1,
    awayScore: 0,
    status: "STATUS_FULL_TIME",
    completedAt,
    tips: [],
  } as unknown as DayFixture;
}

describe("Overview finished window", () => {
  it("merges both sports newest-completed first without duplicate ids", () => {
    const football = {
      finished: [
        fixture("football", "1", "2026-12-19T20:00:00.000Z"),
        fixture("football", "2", "2026-12-19T18:00:00.000Z"),
      ],
    } as unknown as FootballDashboard;
    const basketball = {
      finished: [
        fixture("basketball", "2", "2026-12-20T03:30:00.000Z"),
        fixture("basketball", "1", "2026-12-20T04:30:00.000Z"),
      ],
    } as unknown as BasketballDashboard;

    const merged = mergeFinished(football, basketball);
    expect(merged.map((fx) => `${fx.sport}:${fx.id}`)).toEqual([
      "basketball:1",
      "basketball:2",
      "football:1",
      "football:2",
    ]);
  });

  it("handles a missing sport", () => {
    const football = {
      finished: [fixture("football", "1", "2026-12-19T20:00:00.000Z")],
    } as unknown as FootballDashboard;
    expect(mergeFinished(football, null).map((fx) => fx.id)).toEqual(["1"]);
    expect(mergeFinished(null, null)).toEqual([]);
  });
});

describe("route cache freshness", () => {
  it("refreshes expired entries before returning them to polling clients", async () => {
    resetRouteCache();
    let n = 0;
    const load = vi.fn(async () => {
      n += 1;
      return { n };
    });
    const tasks: (() => Promise<void>)[] = [];
    const schedule = (task: () => Promise<void>) => tasks.push(task);

    const first = await cachedResponse("k", 1000, false, load, schedule);
    expect(first).toEqual({ n: 1 });

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 5000);
    const refreshed = await cachedResponse("k", 1000, false, load, schedule);
    expect(refreshed).toEqual({ n: 2 });
    expect(tasks.length).toBe(0);
    vi.useRealTimers();

    const fresh = await cachedResponse("k", 1000, false, load, schedule);
    expect(fresh).toEqual({ n: 2 });
  });

  it("falls back to the cached snapshot when a forced refresh fails", async () => {
    resetRouteCache();
    await cachedResponse("k2", 1000, false, async () => ({ ok: true }), () => {});
    const fallback = await cachedResponse(
      "k2",
      1000,
      true,
      async () => {
        throw new Error("origin down");
      },
      () => {},
    );
    expect(fallback).toEqual({ ok: true });
  });
});

describe("tennis dashboard window", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const at = (hours: number) => new Date(now + hours * 3600_000).toISOString();
  const match = (id: string, statusState: string, startHours: number) => ({
    id,
    statusState,
    kickoff: at(startHours),
    sport: "tennis" as const,
  });

  it("buckets tennis into last 24h finished, live/next 12h today and 12-24h upcoming", () => {
    const split = splitDashboardWindow(
      [
        match("done-3h", "post", -5),
        match("done-30h", "post", -30),
        match("live-long", "in", -3.5),
        match("today-10h", "pre", 10),
        match("upcoming-20h", "pre", 20),
        match("later-30h", "pre", 30),
      ],
      now,
    );
    expect(split.finished.map((m) => m.id)).toEqual(["done-3h"]);
    expect(split.live.map((m) => m.id)).toEqual(["live-long"]);
    expect(split.today.map((m) => m.id)).toEqual(["today-10h"]);
    expect(split.upcoming.map((m) => m.id)).toEqual(["upcoming-20h"]);
  });
});
