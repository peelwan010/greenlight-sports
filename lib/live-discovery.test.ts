import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { discoverLiveGames } from "./live-discovery";
import { liveCheckFailed, liveStatusLabel, resolveLiveView } from "./live-view";

function event(id: string, state: string, homeScore: number, awayScore: number, home = "Home FC", away = "Away FC") {
  return {
    id,
    status: { type: { state, detail: state === "in" ? "12:34" : state === "post" ? "FT" : "Scheduled" } },
    competitions: [
      {
        date: "2026-12-26T12:00:00Z",
        competitors: [
          { homeAway: "home", displayName: home, score: String(homeScore), team: { displayName: home } },
          { homeAway: "away", displayName: away, score: String(awayScore), team: { displayName: away } },
        ],
      },
    ],
  };
}

function scoreboard(events: any[]) {
  return { events };
}

describe("discoverLiveGames", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/soccer/eng.1/")) {
        return new Response(JSON.stringify(scoreboard([event("e1", "in", 2, 1), event("e2", "pre", 0, 0)])), { status: 200 });
      }
      if (url.includes("/basketball/nba/")) {
        return new Response(JSON.stringify(scoreboard([event("b1", "in", 55, 51, "Knicks", "Lakers")])), { status: 200 });
      }
      if (url.includes("/baseball/mlb/")) {
        return new Response(JSON.stringify(scoreboard([event("m1", "post", 3, 2, "Yankees", "Red Sox")])), { status: 200 });
      }
      if (url.includes("/tennis/")) {
        return new Response(JSON.stringify(scoreboard([])), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("counts live games per sport from ESPN scoreboards without touching D1", async () => {
    const result = await discoverLiveGames();
    expect(result.live).toBe(2);
    expect(result.counts).toEqual({ football: 1, basketball: 1, mlb: 0, tennis: 0 });
    const live = result.games.filter((g) => g.state === "in");
    expect(live.map((g) => `${g.sport}:${g.id}`).sort()).toEqual(["basketball:b1", "football:e1"]);
  });

  it("dedupes the same event found on two IST days and prefers the live one", async () => {
    const seenUrls = new Set<string>();
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/soccer/eng.1/")) {
        // Same event id returned for both dates, live only on the first payload.
        const first = !seenUrls.has(url);
        seenUrls.add(url);
        return new Response(JSON.stringify(scoreboard([event("e1", first ? "in" : "pre", 1, 0)])), { status: 200 });
      }
      return new Response(JSON.stringify(scoreboard([])), { status: 200 });
    }));
    const result = await discoverLiveGames();
    const football = result.games.filter((g) => g.sport === "football");
    expect(football).toHaveLength(1);
    expect(result.counts.football).toBe(1);
  });

  it("reports fetch errors instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    const result = await discoverLiveGames();
    expect(result.live).toBe(0);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("ignores a stale snapshot with a finished match and shows only live discovery games", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/basketball/nba/")) {
        // One finished game (post) plus two live games.
        return new Response(
          JSON.stringify(scoreboard([
            event("done", "post", 110, 98, "Knicks", "Heat"),
            event("live1", "in", 55, 51, "Lakers", "Suns"),
            event("live2", "in", 30, 28, "Celtics", "Bucks"),
          ])),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify(scoreboard([])), { status: 200 });
    }));
    const discovery = await discoverLiveGames();
    const discoveredLive = discovery.games.filter((g) => g.state === "in");
    expect(discoveredLive.map((g) => g.id).sort()).toEqual(["live1", "live2"]);

    // The stale snapshot still carries the finished match as "live" (boardLive = 1).
    const view = resolveLiveView({ stale: true, boardLive: 1, discoveryLive: discoveredLive.length });
    expect(view).toEqual({ useDiscovery: true, liveCount: 2 });
  });

  it("keeps board live games when the snapshot is fresh, and falls back only when it has none", () => {
    expect(resolveLiveView({ stale: false, boardLive: 3, discoveryLive: 8 })).toEqual({ useDiscovery: false, liveCount: 3 });
    expect(resolveLiveView({ stale: false, boardLive: 0, discoveryLive: 4 })).toEqual({ useDiscovery: true, liveCount: 4 });
    expect(resolveLiveView({ stale: false, boardLive: 0, discoveryLive: 0 })).toEqual({ useDiscovery: false, liveCount: 0 });
    expect(resolveLiveView({ stale: true, boardLive: 5, discoveryLive: 0 })).toEqual({ useDiscovery: true, liveCount: 0 });
  });

  it("says the live check failed instead of reporting 0 live", () => {
    const errors = { live: 0, errors: ["football: HTTP 503"] };
    expect(liveCheckFailed(errors)).toBe(true);
    expect(liveCheckFailed({ live: 0, errors: [], failed: true })).toBe(true);
    expect(liveCheckFailed({ live: 0, errors: [] }, true)).toBe(true);
    expect(liveStatusLabel({ liveCount: 0, checkFailed: true })).toBe("Couldn't check live matches");
    expect(liveStatusLabel({ liveCount: 0, checkFailed: false })).toBe("0 LIVE");
    expect(liveStatusLabel({ liveCount: 3, checkFailed: true })).toBe("3 LIVE");
    // A healthy check with genuinely no games is a real zero.
    expect(liveCheckFailed({ live: 0, errors: [] })).toBe(false);
    // Some sources failing while live games were found still reports the live count.
    expect(liveCheckFailed({ live: 2, errors: ["tennis: timeout"] })).toBe(false);
  });
});
