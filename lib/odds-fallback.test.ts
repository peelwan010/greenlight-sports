import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearProplineCache, loadProplineNbaMarkets } from "./propline";
import {
  loadEvqbetNbaMarkets,
  loadUnabatedNbaMarkets,
  parseEvqbetProps,
  parseUnabatedProps,
  statFromBetTypeName,
} from "./odds-fallback";

const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
const RETRIEVED = new Date(NOW).toISOString();

function res(body: unknown, init: { ok?: boolean; status?: number; headers?: Record<string, string> } = {}) {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    headers: { get: (name: string) => init.headers?.[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

const evqbetPayload = {
  data: [
    {
      sport: "nba",
      player: "Jayson Tatum",
      market: "player_points",
      line: 28.5,
      game: "Celtics @ Lakers",
      commence_time: "2026-12-23T02:00:00.000Z",
      bookmakers: [
        { book: "draftkings", over: -115, under: -105 },
        { book: "fanduel", over: -110, under: -110 },
      ],
    },
    { sport: "nfl", player: "Patrick Mahomes", market: "player_points", line: 1.5, bookmakers: [{ book: "x", over: -110, under: -110 }] },
  ],
};

describe("EvqBet fallback", () => {
  const oldKey = process.env.EVQBET_API_KEY;
  const oldFetch = globalThis.fetch;
  beforeEach(() => {
    clearProplineCache();
    process.env.EVQBET_API_KEY = "evq-test";
  });
  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.EVQBET_API_KEY;
    else process.env.EVQBET_API_KEY = oldKey;
    clearProplineCache();
  });

  it("parses only NBA player markets and converts American odds", () => {
    const markets = parseEvqbetProps(evqbetPayload, RETRIEVED);
    expect(markets).toHaveLength(2);
    expect(markets[0]).toMatchObject({
      playerName: "Jayson Tatum",
      stat: "pts",
      line: 28.5,
      bookmaker: "draftkings",
      source: "EvqBet",
      eventAwayTeam: "Celtics",
      eventHomeTeam: "Lakers",
    });
    expect(markets[0].overOdds).toBeCloseTo(1.8696, 3);
    expect(markets[0].underOdds).toBeCloseTo(1.9524, 3);
  });

  it("fetches with the bearer key and returns markets", async () => {
    const fetchMock = vi.fn().mockResolvedValue(res(evqbetPayload));
    vi.stubGlobal("fetch", fetchMock);
    const result = await loadEvqbetNbaMarkets(null, NOW);
    expect(result.error).toBeNull();
    expect(result.markets).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://evqbet.com/v1/player-props?sport=nba");
    expect(init.headers.Authorization).toBe("Bearer evq-test");
    expect(String(url)).not.toContain("evq-test");
  });

  it("pauses EvqBet after a 429", async () => {
    const fetchMock = vi.fn().mockResolvedValue(res({}, { ok: false, status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await loadEvqbetNbaMarkets(null, NOW);
    expect(first.markets).toEqual([]);
    expect(first.error).toContain("429");
    const second = await loadEvqbetNbaMarkets(null, NOW + 1_000);
    expect(second.error).toContain("paused");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to EvqBet when PropLine fails", async () => {
    process.env.PROPLINE_API_KEY = "pl-test";
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("prop-line.com")) return Promise.resolve(res({}, { ok: false, status: 500 }));
      if (url.includes("evqbet.com")) return Promise.resolve(res(evqbetPayload));
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);
    const snap = await loadProplineNbaMarkets(true, NOW);
    expect(snap.stale).toBe(false);
    expect(snap.provider).toBe("EvqBet");
    expect(snap.markets).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    delete process.env.PROPLINE_API_KEY;
  });
});

describe("Unabated fallback", () => {
  const oldKey = process.env.UNABATED_API_KEY;
  const oldFetch = globalThis.fetch;
  beforeEach(() => {
    clearProplineCache();
    process.env.UNABATED_API_KEY = "unabated-test";
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.UNABATED_API_KEY;
    else process.env.UNABATED_API_KEY = oldKey;
    clearProplineCache();
  });

  it("maps bet type names to stats", () => {
    expect(statFromBetTypeName("Player Points")).toBe("pts");
    expect(statFromBetTypeName("Player Rebounds")).toBe("reb");
    expect(statFromBetTypeName("Player Assists")).toBe("ast");
    expect(statFromBetTypeName("Player Threes")).toBe("tpm");
    expect(statFromBetTypeName("Player Points + Rebounds + Assists")).toBe("pra");
    expect(statFromBetTypeName("Moneyline")).toBeNull();
  });

  it("parses paired over/under lines and team abbreviations", () => {
    const payload = {
      success: true,
      data: {
        odds: {
          nba: {
            periodTypes: {
              full: {
                pregame: {
                  g1: {
                    eventId: "e1",
                    eventName: "Thunder Oklahoma City OKC @ Pacers Indiana IND",
                    eventStart: "2026-12-23T00:00:00.000Z",
                    betTypeId: 301,
                    sides: {
                      s0: {
                        sideIndex: 0,
                        sideName: "Jayson Tatum",
                        personId: 123,
                        marketSourceLines: {
                          a: { marketSourceId: 1, points: 28.5, price: -115, statusId: 1, disabled: false },
                        },
                      },
                      s1: {
                        sideIndex: 1,
                        sideName: "Jayson Tatum",
                        personId: 123,
                        marketSourceLines: {
                          b: { marketSourceId: 1, points: 28.5, price: -105, statusId: 1, disabled: false },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const markets = parseUnabatedProps(payload, RETRIEVED, new Map([[301, "Player Points"]]));
    expect(markets).toHaveLength(1);
    expect(markets[0]).toMatchObject({
      playerName: "Jayson Tatum",
      stat: "pts",
      line: 28.5,
      bookmaker: "Book 1",
      source: "Unabated",
      eventHomeTeam: "IND",
      eventAwayTeam: "OKC",
    });
    expect(markets[0].overOdds).toBeCloseTo(1.8696, 3);
    expect(markets[0].underOdds).toBeCloseTo(1.9524, 3);
  });

  it("fetches odds, loads bet types, and returns markets", async () => {
    vi.useFakeTimers({ now: NOW });
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith("/market/nba/props/odds")) {
        return Promise.resolve(res({ success: true, data: { odds: {} } }));
      }
      if (url.endsWith("/bettype")) {
        return Promise.resolve(res({ data: [{ betTypeId: 301, betTypeName: "Player Points" }] }));
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);
    const promise = loadUnabatedNbaMarkets(null, NOW);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await promise;
    expect(result.markets).toEqual([]);
    expect(result.error).toContain("no matchable");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers["X-Api-Key"]).toBe("unabated-test");
  });

  it("honors 429 Retry-After even on forced refreshes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(res({}, { ok: false, status: 429, headers: { "retry-after": "3600" } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await loadUnabatedNbaMarkets(null, NOW, true);
    expect(first.error).toContain("429");
    const second = await loadUnabatedNbaMarkets(null, NOW + 60_000, true);
    expect(second.error).toContain("paused");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks a second request inside the 5 second spacing window", async () => {
    const { reserveUnabatedSlot, UNABATED_MIN_INTERVAL_MS } = await import("./odds-fallback");
    const first = await reserveUnabatedSlot(null, NOW);
    expect(first.allowed).toBe(true);
    const second = await reserveUnabatedSlot(null, NOW + 1_000);
    expect(second.allowed).toBe(false);
    if (!second.allowed) {
      expect(second.reason).toBe("rate_limited");
      expect(UNABATED_MIN_INTERVAL_MS).toBe(5_000);
    }
    const third = await reserveUnabatedSlot(null, NOW + 5_000);
    expect(third.allowed).toBe(true);
  });
});

describe("fallback backoff and parsing hardening", () => {
  const oldEvq = process.env.EVQBET_API_KEY;
  const oldPl = process.env.PROPLINE_API_KEY;
  const oldUnabated = process.env.UNABATED_API_KEY;
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (oldEvq === undefined) delete process.env.EVQBET_API_KEY; else process.env.EVQBET_API_KEY = oldEvq;
    if (oldPl === undefined) delete process.env.PROPLINE_API_KEY; else process.env.PROPLINE_API_KEY = oldPl;
    if (oldUnabated === undefined) delete process.env.UNABATED_API_KEY; else process.env.UNABATED_API_KEY = oldUnabated;
    clearProplineCache();
  });

  it("EvqBet backoff is not bypassed by force", async () => {
    clearProplineCache();
    process.env.EVQBET_API_KEY = "evq-test";
    const fetchMock = vi.fn().mockResolvedValue(res({}, { ok: false, status: 429, headers: { "retry-after": "120" } }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await loadEvqbetNbaMarkets(null, NOW, true);
    expect(first.error).toContain("429");
    const second = await loadEvqbetNbaMarkets(null, NOW + 5_000, true);
    expect(second.error).toContain("paused");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("PropLine 429 Retry-After pauses retries even with force", async () => {
    clearProplineCache();
    delete process.env.EVQBET_API_KEY;
    delete process.env.UNABATED_API_KEY;
    process.env.PROPLINE_API_KEY = "pl-test";
    const fetchMock = vi.fn().mockImplementation((url: string) =>
      String(url).includes("prop-line.com")
        ? Promise.resolve(res({}, { ok: false, status: 429, headers: { "retry-after": "3600" } }))
        : Promise.reject(new Error(`unexpected ${url}`)),
    );
    vi.stubGlobal("fetch", fetchMock);
    await loadProplineNbaMarkets(true, NOW);
    await loadProplineNbaMarkets(true, NOW + 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("EvqBet parser accepts alternate field and sport names", () => {
    const markets = parseEvqbetProps(
      {
        props: [
          {
            sport_slug: "basketball_nba",
            player_name: "P.J. Washington",
            market_slug: "Points",
            points: 14.5,
            event: "Lakers @ Celtics",
            commenceTime: "2026-12-23T00:00:00.000Z",
            books: [{ bookmaker: "fanduel", over_odds: "+110", under_odds: -130 }],
          },
        ],
      },
      RETRIEVED,
    );
    expect(markets).toHaveLength(1);
    expect(markets[0]).toMatchObject({ playerName: "P.J. Washington", stat: "pts", line: 14.5, bookmaker: "fanduel" });
  });

  it("reports the active fallback provider in the health check", async () => {
    clearProplineCache();
    process.env.PROPLINE_API_KEY = "pl-test";
    process.env.EVQBET_API_KEY = "evq-test";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) =>
        String(url).includes("prop-line.com") ? Promise.resolve(res({}, { ok: false, status: 500 })) : Promise.resolve(res(evqbetPayload)),
      ),
    );
    await loadProplineNbaMarkets(true, Date.now());
    const { proplineKeyCheck } = await import("./self-heal");
    const check = await proplineKeyCheck(async () => ({ ok: true, status: 200, error: null }));
    expect(check.status).toBe("warn");
    expect(check.title).toContain("EvqBet");
  });
});
