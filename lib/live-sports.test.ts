import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveData, resetLiveDataCache } from "./live-data";

const json = (body: unknown) => new Response(JSON.stringify(body));
const HOME_NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet", "Kilo"];
const AWAY_NAMES = ["Lima", "Mike", "November", "Oscar", "Papa", "Quebec", "Romeo", "Sierra", "Tango", "Uniform", "Victor"];

describe("MLB and tennis live providers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T18:00:00Z"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    resetLiveDataCache();
  });

  it("parses a live MLB game with situation, plays, box score and team stats", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/baseball/mlb/scoreboard")) {
          return json({
            events: [
              {
                id: "401",
                date: "2026-12-21T17:00:00Z",
                status: { period: 5, type: { state: "in", detail: "Top 5th" } },
                competitions: [
                  {
                    competitors: [
                      { homeAway: "home", id: "10", score: "3", team: { id: "10", displayName: "Home Team", shortDisplayName: "Home", abbreviation: "HOM" } },
                      { homeAway: "away", id: "20", score: "2", team: { id: "20", displayName: "Away Team", shortDisplayName: "Away", abbreviation: "AWY" } },
                    ],
                  },
                ],
              },
            ],
          });
        }
        if (url.includes("/baseball/mlb/summary?event=401")) {
          return json({
            situation: { outs: 1, onFirst: true, onSecond: false, onThird: false, balls: 2, strikes: 1 },
            plays: [{ period: { number: 5 }, text: "Single to left", homeScore: 3, awayScore: 2, scoringPlay: false, team: { id: "10" }, scoreValue: 0 }],
            boxscore: {
              teams: [
                { team: { id: "10" }, statistics: [{ name: "hits", value: 6 }, { name: "runs", value: 3 }, { name: "errors", value: 0 }] },
                { team: { id: "20" }, statistics: [{ name: "hits", value: 5 }, { name: "runs", value: 2 }, { name: "errors", value: 1 }] },
              ],
              players: [
                {
                  team: { id: "10" },
                  statistics: [
                    { type: "batting", names: ["AB", "R", "H", "RBI", "HR"], athletes: [{ athlete: { id: "p1", displayName: "Test Hitter" }, stats: ["4", "1", "2", "1", "0"] }] },
                    { type: "pitching", names: ["IP", "H", "R", "ER", "BB", "K"], athletes: [{ athlete: { id: "p2", displayName: "Test Pitcher" }, stats: ["6.0", "5", "2", "2", "1", "7"] }] },
                  ],
                },
              ],
            },
          });
        }
        return json({});
      }),
    );
    const data = await getLiveData({ force: true });
    expect(data.mlb).toHaveLength(1);
    const game = data.mlb[0];
    expect(game.home.abbr).toBe("HOM");
    expect(game.home.score).toBe(3);
    expect(game.period).toBe(5);
    expect(game.clock).toBe("Top 5th");
    expect(game.detail).toMatchObject({ half: "top", outs: 1, bases: { first: true, second: false, third: false } });
    expect(game.plays).toHaveLength(1);
    expect(game.plays[0].text).toBe("Single to left");
    expect(game.home.stats).toMatchObject({ hits: 6, runs: 3, errors: 0 });
    const hitter = game.players.find((p) => p.name === "Test Hitter");
    const pitcher = game.players.find((p) => p.name === "Test Pitcher");
    expect(hitter?.statLine).toBe("2-4, 1 RBI, 1 R");
    expect(pitcher?.statLine).toBe("6.0 IP, 2 ER, 7 K");
  });

  it("caps MLB summary fetches per cycle while still returning every live game", async () => {
    const summaryUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/baseball/mlb/scoreboard")) {
          return json({
            events: Array.from({ length: 11 }, (_, i) => ({
              id: String(500 + i),
              date: "2026-12-21T17:00:00Z",
              status: { period: 3, type: { state: "in", detail: "Top 3rd" } },
              competitions: [
                {
                  competitors: [
                    { homeAway: "home", id: `id${HOME_NAMES[i]}`, score: "1", team: { id: `id${HOME_NAMES[i]}`, displayName: HOME_NAMES[i], shortDisplayName: HOME_NAMES[i], abbreviation: HOME_NAMES[i].slice(0, 3).toUpperCase() } },
                    { homeAway: "away", id: `id${AWAY_NAMES[i]}`, score: "0", team: { id: `id${AWAY_NAMES[i]}`, displayName: AWAY_NAMES[i], shortDisplayName: AWAY_NAMES[i], abbreviation: AWAY_NAMES[i].slice(0, 3).toUpperCase() } },
                  ],
                },
              ],
            })),
          });
        }
        if (url.includes("/baseball/mlb/summary?event=")) {
          summaryUrls.push(url);
          return json({ situation: { outs: 0, onFirst: false, onSecond: false, onThird: false } });
        }
        return json({});
      }),
    );
    const data = await getLiveData({ force: true });
    expect(data.mlb).toHaveLength(11);
    expect(summaryUrls.length).toBeLessThanOrEqual(8);
    expect(data.mlb.every((g) => g.provider === "espn")).toBe(true);
  });

  it("parses a live tennis match with completed sets and current games", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/tennis/atp/scoreboard")) {
          return json({
            events: [
              {
                id: "t1",
                date: "2026-12-21T16:00:00Z",
                groupings: [
                  {
                    competitions: [
                      {
                        id: "c1",
                        status: { type: { state: "in", detail: "Set 2" } },
                        competitors: [
                          { homeAway: "home", athlete: { id: "1", displayName: "Alice Ace", shortName: "A. Ace" }, linescores: [{ value: 6 }, { value: 3 }] },
                          { homeAway: "away", athlete: { id: "2", displayName: "Bea Backhand", shortName: "B. Backhand" }, linescores: [{ value: 4 }, { value: 2 }] },
                        ],
                      },
                      { id: "c2", status: { type: { state: "post" } }, competitors: [] },
                    ],
                  },
                ],
              },
            ],
          });
        }
        return json({});
      }),
    );
    const data = await getLiveData({ force: true });
    expect(data.tennis).toHaveLength(1);
    const match = data.tennis[0];
    expect(match.home.name).toBe("Alice Ace");
    expect(match.home.score).toBe(1);
    expect(match.away.score).toBe(0);
    expect(match.detail).toMatchObject({ sets: [{ a: 6, b: 4 }], gamesA: 3, gamesB: 2, serveFirst: "second" });
  });
});
