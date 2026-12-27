import { describe, expect, it } from "vitest";
import { dashboardSnapshotPath, parseBoardTab, visibleDashboardCounts } from "./board-slices";
import type { FootballDashboard } from "./dashboard-window";

describe("dashboard snapshot paths", () => {
  it("requests the per-tab snapshot key with the untabbed key as fallback", () => {
    expect(dashboardSnapshotPath("football", "today")).toEqual({
      input: "/api/dashboard?sport=football&tab=today",
      fallbacks: ["/api/dashboard?sport=football"],
    });
    expect(dashboardSnapshotPath("basketball", "upcoming")).toEqual({
      input: "/api/dashboard?sport=basketball&tab=upcoming",
      fallbacks: ["/api/dashboard?sport=basketball"],
    });
  });

  it("defaults an unknown or missing tab to today", () => {
    expect(parseBoardTab(null)).toBe("today");
    expect(parseBoardTab("finished")).toBe("finished");
    expect(parseBoardTab("bogus")).toBe("today");
  });
});

describe("visibleDashboardCounts", () => {
  const nowMs = Date.parse("2026-12-27T06:15:00Z");
  const fixture = (id: string, kickoff: string) => ({ id, statusState: "pre", kickoff, completedAt: null });

  it("recounts the active tab from the re-windowed board instead of stale saved counts", () => {
    const dashboard = {
      sport: "football",
      now: "2026-12-26T07:40:00Z",
      finished: [],
      counts: { finished: 0, today: 18, upcoming: 1 },
      ids: { live: [], today: [], upcoming: [] },
      board: {
        fixtures: [
          fixture("a", "2026-12-27T09:00:00Z"),
          fixture("b", "2026-12-27T10:30:00Z"),
          fixture("c", "2026-12-27T11:30:00Z"),
          fixture("d", "2026-12-27T19:00:00Z"),
        ],
      },
    } as unknown as FootballDashboard;

    expect(visibleDashboardCounts(dashboard, "today", nowMs).today).toBe(3);
    expect(visibleDashboardCounts(dashboard, "upcoming", nowMs).upcoming).toBe(1);
  });

  it("uses the displayed finished list length for the finished tab", () => {
    const dashboard = {
      sport: "football",
      now: "2026-12-27T06:15:00Z",
      finished: [{ id: "f1" }, { id: "f2" }],
      counts: { finished: 9, today: 0, upcoming: 0 },
      ids: { live: [], today: [], upcoming: [] },
      board: { fixtures: [] },
    } as unknown as FootballDashboard;

    expect(visibleDashboardCounts(dashboard, "finished", nowMs).finished).toBe(2);
  });
});
