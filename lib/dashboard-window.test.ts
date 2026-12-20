import { describe, expect, it } from "vitest";
import { mergeFinished } from "./dashboard-window";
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
