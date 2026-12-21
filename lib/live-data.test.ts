import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveData, NBA_CDN_BOXSCORE_URL, NBA_CDN_SCOREBOARD_URL, resetLiveDataCache } from "./live-data";

const emptyJson = () => new Response(JSON.stringify({ events: [], livescore: [], matches: [] }), { status: 200 });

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

  it("parses a live NBA CDN game and boxscore as an independent basketball provider", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === NBA_CDN_SCOREBOARD_URL) {
          return new Response(
            JSON.stringify({
              scoreboard: {
                games: [
                  {
                    gameId: "0022500001",
                    gameStatus: 2,
                    gameClock: "PT08M30.00S",
                    period: 3,
                    gameEt: "2026-12-21T15:00:00Z",
                    homeTeam: { teamTricode: "BOS", teamCity: "Boston", teamName: "Celtics", score: 78 },
                    awayTeam: { teamTricode: "LAL", teamCity: "Los Angeles", teamName: "Lakers", score: 72 },
                  },
                ],
              },
            }),
          );
        }
        if (url.startsWith(NBA_CDN_BOXSCORE_URL)) {
          return new Response(
            JSON.stringify({
              game: {
                home: {
                  statistics: { fieldGoalsMade: 29, fieldGoalsAttempted: 60, reboundsTotal: 31 },
                  players: [{ personId: 1, name: "Jayson Tatum", position: "F", statistics: { minutes: "PT27M10.00S", points: 24, reboundsTotal: 7, assists: 4 } }],
                },
                away: {
                  statistics: { fieldGoalsMade: 27, fieldGoalsAttempted: 58, reboundsTotal: 28 },
                  players: [{ personId: 2, name: "LeBron James", position: "F", statistics: { minutes: "PT26M00.00S", points: 19, reboundsTotal: 6, assists: 8 } }],
                },
              },
            }),
          );
        }
        return emptyJson();
      }),
    );
    const data = await getLiveData({ force: true });
    expect(data.basketball).toHaveLength(1);
    const game = data.basketball[0];
    expect(game.provider).toBe("nba_cdn");
    expect(game.home.abbr).toBe("BOS");
    expect(game.home.score).toBe(78);
    expect(game.period).toBe(3);
    expect(game.players).toHaveLength(2);
    expect(game.players[0].pts).toBe(24);
    expect(game.quality.hasBoxscore).toBe(true);
    const report = data.providers.find((p) => p.name === "nba_cdn" && p.sport === "basketball");
    expect(report?.ok).toBe(true);
    expect(report?.lastSuccessAt).toBe("2026-12-21T18:00:00.000Z");
    expect(data.freshness.lastSuccessAt).toBeTruthy();
  });

  it("keeps last-known-good data on failure and never advances lastSuccessAt", async () => {
    let nbaCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === NBA_CDN_SCOREBOARD_URL) {
          nbaCalls++;
          if (nbaCalls === 1) {
            return new Response(
              JSON.stringify({
                scoreboard: {
                  games: [
                    {
                      gameId: "0022500002",
                      gameStatus: 2,
                      gameClock: "PT05M00.00S",
                      period: 2,
                      homeTeam: { teamTricode: "NYK", teamCity: "New York", teamName: "Knicks", score: 44 },
                      awayTeam: { teamTricode: "MIA", teamCity: "Miami", teamName: "Heat", score: 41 },
                    },
                  ],
                },
              }),
            );
          }
          return new Response("Access Denied", { status: 403 });
        }
        if (url.startsWith(NBA_CDN_BOXSCORE_URL)) return new Response("Access Denied", { status: 403 });
        if (url.includes("site.api.espn.com") || url.includes("thesportsdb") || url.includes("openligadb")) {
          return new Response("upstream down", { status: 503 });
        }
        return emptyJson();
      }),
    );
    const first = await getLiveData({ force: true });
    expect(first.basketball).toHaveLength(1);
    const firstSuccess = first.providers.find((p) => p.name === "nba_cdn" && p.sport === "basketball")?.lastSuccessAt;
    expect(firstSuccess).toBe("2026-12-21T18:00:00.000Z");

    vi.setSystemTime(new Date("2026-12-21T18:00:10Z"));
    const second = await getLiveData({ force: true });
    const report = second.providers.find((p) => p.name === "nba_cdn" && p.sport === "basketball");
    expect(report?.ok).toBe(false);
    expect(report?.fellBackToLastGood).toBe(true);
    expect(report?.lastSuccessAt).toBe(firstSuccess);
    expect(report?.lastAttemptAt).toBe("2026-12-21T18:00:10.000Z");
    expect(second.basketball).toHaveLength(1);
    expect(second.basketball[0].home.score).toBe(44);
    expect(second.freshness.lastSuccessAt).toBe(firstSuccess);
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
