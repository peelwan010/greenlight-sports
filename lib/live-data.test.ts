import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveData, resetLiveDataCache } from "./live-data";

const emptyJson = () => new Response(JSON.stringify({ events: [], livescore: [], matches: [] }), { status: 200 });

const liveEspnBasketballEvent = (id: string, homeScore: number, awayScore: number) => ({
  id,
  date: "2026-12-21T17:30:00Z",
  status: { type: { state: "in" }, period: 3, displayClock: "08:30" },
  competitions: [
    {
      competitors: [
        { homeAway: "home", score: String(homeScore), team: { id: "2", abbreviation: "BOS", displayName: "Boston Celtics", shortDisplayName: "Celtics" } },
        { homeAway: "away", score: String(awayScore), team: { id: "13", abbreviation: "LAL", displayName: "Los Angeles Lakers", shortDisplayName: "Lakers" } },
      ],
    },
  ],
});

const espnBasketballSummary = {
  boxscore: {
    teams: [
      { team: { id: "2" }, statistics: [{ name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "29-60" }, { name: "rebounds", displayValue: "31" }] },
      { team: { id: "13" }, statistics: [{ name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "27-58" }, { name: "rebounds", displayValue: "28" }] },
    ],
    players: [
      {
        team: { id: "2" },
        statistics: [
          {
            labels: ["MIN", "PTS", "REB", "AST", "FG", "3PT", "FT", "TO", "STL", "BLK", "OREB", "DREB", "PF", "+/-"],
            athletes: [{ athlete: { id: "1", displayName: "Jayson Tatum" }, starter: true, stats: ["27:10", "24", "7", "4", "10-20", "4-8", "6-6", "2", "1", "0", "0", "7", "2", "+5"] }],
          },
        ],
      },
    ],
  },
  plays: [
    { period: { number: 3 }, clock: { displayValue: "8:30" }, homeScore: 78, awayScore: 72, scoringPlay: true, scoreValue: 2, team: { id: "2" }, text: "Tatum makes 2-pt" },
  ],
};

describe("live data providers and freshness", () => {
  beforeEach(() => {
    resetLiveDataCache();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T18:00:00Z"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    resetLiveDataCache();
  });

  it("parses a live ESPN basketball game with boxscore and plays", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/basketball/nba/scoreboard")) {
          return new Response(JSON.stringify({ events: [liveEspnBasketballEvent("401", 78, 72)] }));
        }
        if (url.includes("/basketball/nba/summary")) {
          return new Response(JSON.stringify(espnBasketballSummary));
        }
        return emptyJson();
      }),
    );
    const data = await getLiveData({ force: true });
    expect(data.basketball).toHaveLength(1);
    const game = data.basketball[0];
    expect(game.provider).toBe("espn");
    expect(game.home.abbr).toBe("BOS");
    expect(game.home.score).toBe(78);
    expect(game.period).toBe(3);
    expect(game.players).toHaveLength(1);
    expect(game.players[0].pts).toBe(24);
    expect(game.plays).toHaveLength(1);
    expect(game.quality.hasBoxscore).toBe(true);
    expect(game.quality.hasEvents).toBe(true);
    const report = data.providers.find((p) => p.name === "espn" && p.sport === "basketball");
    expect(report?.ok).toBe(true);
    expect(report?.lastSuccessAt).toBe("2026-12-21T18:00:00.000Z");
    expect(data.freshness.lastSuccessAt).toBeTruthy();
  });

  it("keeps last-known-good data on failure and never advances lastSuccessAt", async () => {
    let scoreboardCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/basketball/nba/scoreboard")) {
          scoreboardCalls++;
          if (scoreboardCalls <= 2) {
            return new Response(JSON.stringify({ events: [liveEspnBasketballEvent("402", 44, 41)] }));
          }
          return new Response("upstream down", { status: 503 });
        }
        if (url.includes("/basketball/nba/summary")) {
          return new Response(JSON.stringify({}));
        }
        return new Response("upstream down", { status: 503 });
      }),
    );
    const first = await getLiveData({ force: true });
    expect(first.basketball).toHaveLength(1);
    const firstSuccess = first.providers.find((p) => p.name === "espn" && p.sport === "basketball")?.lastSuccessAt;
    expect(firstSuccess).toBe("2026-12-21T18:00:00.000Z");

    vi.setSystemTime(new Date("2026-12-21T18:00:10Z"));
    const second = await getLiveData({ force: true });
    const report = second.providers.find((p) => p.name === "espn" && p.sport === "basketball");
    expect(report?.ok).toBe(false);
    expect(report?.fellBackToLastGood).toBe(true);
    expect(report?.lastSuccessAt).toBe(firstSuccess);
    expect(report?.lastAttemptAt).toBe("2026-12-21T18:00:10.000Z");
    expect(second.basketball).toHaveLength(1);
    expect(second.basketball[0].home.score).toBe(44);
    expect(second.freshness.lastSuccessAt).toBe(firstSuccess);
  });

  it("only runs providers reachable from the server runtime", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => emptyJson()));
    const data = await getLiveData({ force: true });
    expect(data.providers.map((p) => `${p.name}:${p.sport}`).sort()).toEqual([
      "espn:basketball",
      "espn:football",
      "espn:mlb",
      "espn:tennis",
      "openligadb:football",
    ]);
    expect(data.providers.every((p) => p.ok && !p.error)).toBe(true);
  });

  it("uses adaptive polling and lets force bypass cached cadence", async () => {
    const fetchMock = vi.fn(async () => emptyJson());
    vi.stubGlobal("fetch", fetchMock);
    await getLiveData({ force: true });
    const callsAfterFirst = fetchMock.mock.calls.length;
    vi.setSystemTime(new Date("2026-12-21T18:00:01Z"));
    const throttled = await getLiveData({});
    expect(throttled.providers.every((p) => p.throttled)).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
    await getLiveData({ force: true });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});
