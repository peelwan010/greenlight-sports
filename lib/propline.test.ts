import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachPlayerMarkets, type PlayerMarket, type PropPick } from "./basketball";
import {
  clearProplineCache,
  loadProplineNbaMarkets,
  parseProplineOdds,
  proplineQuota,
  proplineQuotaScope,
  reserveProplineQuota,
} from "./propline";

const NOW = Date.parse("2026-12-22T18:00:00Z");

function payload() {
  return [
    {
      id: "event-1",
      home_team: "Washington Wizards",
      away_team: "Toronto Raptors",
      commence_time: "2026-12-23T00:00:00Z",
      live: false,
      bookmakers: [
        {
          key: "ballybet",
          title: "Bally Bet",
          last_update: "2026-12-22T17:59:00Z",
          markets: [
            {
              key: "player_points",
              description: "Test Player Points",
              line_type: "main",
              suspended_at: null,
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 20.5, price: -110 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 20.5, price: 100 },
              ],
            },
            {
              key: "player_points",
              description: "Test Player Points Milestones",
              line_type: "milestone",
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 10, price: -500 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 10, price: 350 },
              ],
            },
            {
              key: "player_rebounds",
              description: "Test Player Rebounds",
              line_type: "main",
              suspended_at: null,
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 8.5, price: 110 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 7.5, price: -130 },
              ],
            },
            {
              key: "player_assists",
              description: "Test Player Assists",
              line_type: "main",
              suspended_at: "2026-12-22T17:58:00Z",
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 5.5, price: -105 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 5.5, price: -115 },
              ],
            },
          ],
        },
        {
          key: "draftkings",
          title: "DraftKings",
          last_update: "2026-12-22T17:59:30Z",
          markets: [
            {
              key: "player_points",
              description: "Test Player Points",
              line_type: "main",
              suspended_at: null,
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 20.5, price: 120 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 20.5, price: -140 },
              ],
            },
            {
              key: "player_threes",
              description: "Test Player Threes",
              line_type: "alternate",
              suspended_at: null,
              outcomes: [
                { name: "Over", description: "Test Player", player_id: "nba:203076", point: 2.5, price: 150 },
                { name: "Under", description: "Test Player", player_id: "nba:203076", point: 2.5, price: -200 },
              ],
            },
          ],
        },
      ],
    },
  ];
}

function pick(overrides: Partial<PropPick> = {}): PropPick {
  return {
    key: "pts:20.5:over",
    stat: "pts",
    statLabel: "Points",
    line: 20.5,
    side: "over",
    prob: 0.58,
    baselineProb: 0.55,
    gapLift: 0,
    mu: 21,
    baselineMu: 20.8,
    hitWithout: null,
    hitLast10: { hits: 6, n: 10, rate: 0.6 },
    hitSeason: { hits: 30, n: 50, rate: 0.6 },
    hitPrevSeason: { hits: 50, n: 100, rate: 0.5 },
    consistency: 70,
    verdict: "green",
    tier: "strong",
    edge: null,
    calibratedProb: 0.57,
    minEdge: 0.04,
    hitSeasonLabel: "",
    headToHead: { hits: 0, n: 0, rate: 0 },
    hitLast5: { hits: 0, n: 0, rate: 0 },
    hitPrevSeasonLabel: "",
    playerId: "203076",
    playerName: "Test Player",
    team: "WSH",
    opp: "TOR",
    gameId: "espn-1",
    ...overrides,
  } as PropPick;
}

describe("PropLine parsing and attachment", () => {
  it("keeps only complete exact Over/Under player markets and converts American prices", () => {
    const markets = parseProplineOdds(payload(), "2026-12-22T18:00:00Z");
    expect(markets).toHaveLength(3);
    const ballyPoints = markets.find((m) => m.bookmaker === "Bally Bet" && m.stat === "pts")!;
    expect(ballyPoints.line).toBe(20.5);
    expect(ballyPoints.overOdds).toBeCloseTo(1.909, 2);
    expect(ballyPoints.underOdds).toBeCloseTo(2.0, 2);
    expect(ballyPoints.playerId).toBe("203076");
    expect(ballyPoints.playerName).toBe("Test Player");
    expect(ballyPoints.eventHomeTeam).toBe("Washington Wizards");
    expect(ballyPoints.eventAwayTeam).toBe("Toronto Raptors");
    expect(ballyPoints.commenceTime).toBe("2026-12-23T00:00:00Z");
    expect(ballyPoints.providerTimestamp).toBe("2026-12-22T17:59:00Z");
    expect(markets.some((m) => m.stat === "reb" || m.stat === "ast")).toBe(false);
    const threes = markets.find((m) => m.stat === "tpm")!;
    expect(threes.line).toBe(2.5);
    expect(threes.overOdds).toBe(2.5);
  });

  it("attaches the highest verified price only to the exact matching player, stat and line", () => {
    const markets = parseProplineOdds(payload(), "2026-12-22T18:00:00Z");
    const attached = attachPlayerMarkets([pick()], markets, NOW)[0];
    expect(attached.marketVerified).toBe(true);
    expect(attached.bookmaker).toBe("DraftKings");
    expect(attached.decimalOdds).toBeCloseTo(2.2, 2);
    expect(attached.eventId).toBe("event-1");
    expect(attached.quoteTimestamp).toBe("2026-12-22T17:59:30Z");
    expect(attached.actionable).toBe(true);
    expect(attached.source).toBe("PropLine");

    const wrongLine = attachPlayerMarkets([pick({ line: 21.5 })], markets, NOW)[0];
    expect(wrongLine.marketVerified).toBe(false);
    expect(wrongLine.actionable).toBe(false);
    expect(wrongLine.lineSource).toBe("model");
  });

  it("does not attach stale quotes to current lines", () => {
    const markets = parseProplineOdds(payload(), "2026-12-22T18:00:00Z");
    const staleAt = NOW + 11 * 60_000;
    const attached = attachPlayerMarkets([pick()], markets, staleAt)[0];
    expect(attached.marketVerified).toBe(false);
    expect(attached.decimalOdds).toBeNull();
    expect(attached.actionable).toBe(false);
  });
});

describe("PropLine cache and failure handling", () => {
  const oldKey = process.env.PROPLINE_API_KEY;
  const oldFetch = globalThis.fetch;

  beforeEach(() => {
    clearProplineCache();
    process.env.PROPLINE_API_KEY = "test-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.PROPLINE_API_KEY;
    else process.env.PROPLINE_API_KEY = oldKey;
    clearProplineCache();
  });

  it("returns an unavailable empty snapshot without fetching when the server key is missing", async () => {
    delete process.env.PROPLINE_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const snap = await loadProplineNbaMarkets(false, NOW);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(snap.markets).toEqual([]);
    expect(snap.stale).toBe(true);
    expect(snap.error).toContain("not configured");
  });

  it("caches successful responses and serves the last good snapshot after a failure", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => payload(),
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = await loadProplineNbaMarkets(false, NOW);
    expect(first.markets).toHaveLength(3);
    expect(first.stale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers["X-API-Key"]).toBe("test-key");
    expect(fetchMock.mock.calls[0][0]).not.toContain("test-key");
    expect(proplineQuota(NOW)).toEqual({ day: "2026-12-22", used: 1, limit: 900 });

    const cached = await loadProplineNbaMarkets(false, NOW + 30_000);
    expect(cached.markets).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const stale = await loadProplineNbaMarkets(true, NOW + 31_000);
    expect(stale.stale).toBe(true);
    expect(stale.error).toContain("network down");
    expect(stale.markets).toHaveLength(3);
    expect(stale.fetchedAt).toBe(first.fetchedAt);
  });

  it("uses one atomic D1 upsert per request and stops at the daily guard", async () => {
    let used = 899;
    let writes = 0;
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: any[]) => ({
          all: async () => {
            if (sql.includes("INSERT INTO provider_quota")) {
              if (used < 900) {
                used += 1;
                writes += 1;
                return { results: [{ used }], success: true };
              }
              return { results: [], success: true };
            }
            return { results: [{ used }], success: true };
          },
          first: async () => ({ used }),
          run: async () => ({ success: true }),
        }),
        first: async () => ({ used }),
        all: async () => ({ results: [{ used }], success: true }),
        run: async () => ({ success: true }),
      }),
      batch: async () => [],
    } as any;
    const first = await reserveProplineQuota(db, NOW);
    expect(first).toEqual({ allowed: true, used: 900, shared: true });
    expect(proplineQuotaScope()).toBe("shared");
    const second = await reserveProplineQuota(db, NOW);
    expect(second).toEqual({ allowed: false, used: 900, shared: true });
    expect(writes).toBe(1);
    expect(proplineQuota(NOW)).toEqual({ day: "2026-12-22", used: 900, limit: 900 });
  });

  it("falls back to the per-process guard when D1 is unavailable", async () => {
    const brokenDb = { prepare: () => { throw new Error("no such table: provider_quota"); } } as any;
    const first = await reserveProplineQuota(brokenDb, NOW);
    expect(first).toEqual({ allowed: true, used: 1, shared: false });
    expect(proplineQuotaScope()).toBe("process");
    expect(proplineQuota(NOW)).toEqual({ day: "2026-12-22", used: 1, limit: 900 });
  });

  it("deduplicates concurrent requests into one provider call", async () => {
    let resolveFetch!: (value: unknown) => void;
    const fetchMock = vi.fn().mockImplementation(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const p1 = loadProplineNbaMarkets(true, NOW);
    const p2 = loadProplineNbaMarkets(true, NOW);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    resolveFetch({ ok: true, json: async () => payload() });
    const [a, b] = await Promise.all([p1, p2]);
    expect(a.markets).toHaveLength(3);
    expect(b.markets).toHaveLength(3);
  });
});

describe.runIf(process.env.PROPLINE_LIVE_TEST === "1")("PropLine live integration", () => {
  const oldFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = oldFetch;
    clearProplineCache();
  });

  it("loads real NBA player markets and attaches only an exact matching line", async () => {
    clearProplineCache();
    const nowMs = Date.now();
    const snap = await loadProplineNbaMarkets(true, nowMs);
    expect(snap.error).toBeNull();
    expect(snap.stale).toBe(false);
    expect(snap.markets.length).toBeGreaterThan(0);
    const fresh = snap.markets
      .filter((m) => {
        const stamp = Date.parse(m.providerTimestamp || m.retrievedAt || "");
        return Number.isFinite(stamp) && Math.abs(Date.now() - stamp) <= 10 * 60_000;
      })
      .sort((a, b) => a.line - b.line)[0];
    expect(fresh).toBeTruthy();
    const attached = attachPlayerMarkets(
      [pick({
        playerId: fresh.playerId,
        playerName: fresh.playerName,
        stat: fresh.stat,
        line: fresh.line,
        side: "over",
        prob: 0.58,
        calibratedProb: 0.57,
      })],
      [fresh],
      Date.now(),
    )[0];
    expect(attached.marketVerified).toBe(true);
    expect(attached.bookmaker).toBe(fresh.bookmaker);
    expect(attached.decimalOdds).toBeGreaterThan(1);
    expect(attached.eventId).toBe(fresh.matchId);
    expect(attached.source).toBe("PropLine");
  }, 30_000);
});
