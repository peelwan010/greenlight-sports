import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachPlayerMarkets, evaluateAvailableLines, playerMarketLines, type PlayerMarket, type PropPick } from "./basketball";
import {
  clearProplineCache,
  loadProplineNbaMarkets,
  loadProplineSoccerOdds,
  parseProplineSoccerOdds,
  proplineSoccerKey,
  parseProplineOdds,
  proplineQuota,
  proplineQuotaScope,
  reserveProplineQuota,
  verifyProplineKey,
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
    expect(fetchMock.mock.calls[0][0]).toContain("markets=player_points");
    expect(fetchMock.mock.calls[0][0]).not.toContain("bookmakers=");
    expect(proplineQuota(NOW)).toMatchObject({
      day: "2026-12-22",
      used: 1,
      limit: 900,
      regularUsed: 1,
      liveUsed: 0,
      regularLimit: 360,
      liveLimit: 540,
    });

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

  it("waits for a slow market payload instead of aborting at 4.5 seconds", async () => {
    const fetchMock = vi.fn(
      (_url: any, init: any) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve({ ok: true, json: async () => payload() }), 4_800);
          init.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal.reason ?? new Error("aborted"));
          });
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const snap = await loadProplineNbaMarkets(true, NOW);
    expect(snap.stale).toBe(false);
    expect(snap.markets).toHaveLength(3);
  }, 10_000);

  it("splits the guard 40/60 and lets live requests use only the live reserve", async () => {
    const regular = await reserveProplineQuota(null, NOW);
    expect(regular).toEqual({ allowed: true, used: 1, shared: false });
    expect(proplineQuotaScope()).toBe("process");
    expect(proplineQuota(NOW)).toMatchObject({
      day: "2026-12-22",
      used: 1,
      limit: 900,
      regularUsed: 1,
      liveUsed: 0,
      regularLimit: 360,
      liveLimit: 540,
    });

    const beforeGame = await reserveProplineQuota(null, NOW, { liveActive: false });
    expect(beforeGame.allowed).toBe(true);
    expect(proplineQuota(NOW).liveUsed).toBe(0);

    const live = await reserveProplineQuota(null, NOW, { liveActive: true });
    expect(live.allowed).toBe(true);
    expect(proplineQuota(NOW).liveUsed).toBe(1);
  });

  it("paces the daytime share across the day before releasing the live reserve", async () => {
    // NOW is 18:00 UTC, so 75% of the 360 regular allowance (270) has accrued.
    for (let i = 0; i < 270; i++) {
      expect((await reserveProplineQuota(null, NOW)).allowed).toBe(true);
    }
    expect((await reserveProplineQuota(null, NOW)).reason).toBe("regular_pace");
    expect((await reserveProplineQuota(null, NOW, { liveActive: true })).allowed).toBe(true);

    const late = Date.UTC(2026, 11, 22, 23, 59, 59);
    const released = await reserveProplineQuota(null, late, { borrowLive: true });
    expect(released.allowed).toBe(true);
  });

  it("refuses requests on a shared database whose budget migration is missing", async () => {
    const brokenDb = { prepare: () => { throw new Error("no such table: provider_quota"); } } as any;
    const first = await reserveProplineQuota(brokenDb, NOW);
    expect(first).toEqual({ allowed: false, used: 0, shared: true, reason: "migration_missing" });
    expect(proplineQuotaScope()).toBe("shared");
    expect(proplineQuota(NOW).used).toBe(0);
  });

  it("verifies the key with an authenticated check and reports rejection without exposing it", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 });
    vi.stubGlobal("fetch", fetchMock);
    const rejected = await verifyProplineKey(true, NOW);
    expect(rejected).toEqual({ ok: false, status: 401, error: "rejected" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers["X-API-Key"]).toBe("test-key");
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("test-key");

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200 });
    expect(await verifyProplineKey(true, NOW + 1)).toEqual({ ok: true, status: 200, error: null });

    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await verifyProplineKey(true, NOW + 2)).toEqual({ ok: false, status: null, error: "unreachable" });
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

describe("available bookmaker line selection", () => {
  const NOW = Date.parse("2026-12-22T18:00:00Z");

  function market(overrides: Partial<PlayerMarket>): PlayerMarket {
    return {
      playerId: "nba:203076",
      playerName: "Test Player",
      matchId: "event-1",
      stat: "pts",
      line: 14.5,
      overOdds: 1.9,
      underOdds: 1.9,
      bookmaker: "DraftKings",
      source: "PropLine",
      providerTimestamp: new Date(NOW - 60_000).toISOString(),
      ...overrides,
    };
  }

  it("lists only fresh lines offered for the matching player and stat", () => {
    const markets = [
      market({ line: 16.5, overOdds: 4.5, underOdds: 1.18 }),
      market({ line: 14.5 }),
      market({ line: 14.5, bookmaker: "FanDuel" }),
      market({ line: 10.5, providerTimestamp: new Date(NOW - 30 * 60_000).toISOString() }),
      market({ line: 6.5, stat: "reb" }),
      market({ line: 13.5, playerName: "Other Player", playerId: "nba:999" }),
    ];
    expect(playerMarketLines(markets, { id: "nba:203076", name: "Test Player" }, "pts", NOW)).toEqual([14.5, 16.5]);
  });

  it("recommends an offered bookmaker line and side with confidence instead of an unavailable model line", () => {
    const markets = [
      market({ line: 14.5, overOdds: 1.9, underOdds: 1.9 }),
      market({ line: 16.5, overOdds: 4.5, underOdds: 1.18, bookmaker: "FanDuel" }),
      market({ line: 10.5, providerTimestamp: new Date(NOW - 30 * 60_000).toISOString() }),
    ];
    const lines = playerMarketLines(markets, { id: "nba:203076", name: "Test Player" }, "pts", NOW);
    const result = evaluateAvailableLines({
      stat: "pts",
      lines,
      mu: 10,
      sd: 3,
      series: [10, 11, 9, 10, 12, 10, 11, 10],
      prevSeries: [10, 10, 11, 9, 10, 12],
      oppFactor: 1,
      playerId: "nba:203076",
      playerName: "Test Player",
      markets,
      nowMs: NOW,
    });
    expect(result.rec).toBeTruthy();
    expect(result.rec!.line).toBe(14.5);
    expect(result.rec!.side).toBe("under");
    expect(result.rec!.prob).toBeGreaterThan(0.5);
    expect(result.rec!.marketVerified).toBe(true);
    expect(result.rec!.lineSource).toBe("bookmaker");
    expect(result.rec!.decimalOdds).toBeGreaterThan(1);
    expect(result.all.map((p) => p.line).sort((a, b) => a - b)).toEqual([14.5, 16.5]);
    expect(result.all.every((p) => p.marketVerified)).toBe(true);
  });
});

describe("PropLine soccer odds", () => {
  it("maps football competitions to PropLine sport keys", () => {
    expect(proplineSoccerKey("eng.1")).toBe("soccer_epl");
    expect(proplineSoccerKey("uefa.champions")).toBe("soccer_uefa_champions_league");
    expect(proplineSoccerKey("unknown.league")).toBeNull();
  });

  it("parses h2h, main totals and main spread with best prices across books", () => {
    const payload = [
      {
        id: "evt-1",
        home_team: "Arsenal",
        away_team: "Chelsea",
        commence_time: "2026-12-24T15:00:00Z",
        bookmakers: [
          {
            key: "draftkings",
            markets: [
              { key: "h2h", line_type: "main", outcomes: [
                { name: "Arsenal", price: 120 }, { name: "Draw", price: 240 }, { name: "Chelsea", price: 230 },
              ] },
              { key: "totals", line_type: "main", outcomes: [
                { name: "Over", point: 2.5, price: -110 }, { name: "Under", point: 2.5, price: -110 },
              ] },
              { key: "spreads", line_type: "main", outcomes: [
                { name: "Arsenal", side: "home", point: -0.5, price: -105 }, { name: "Chelsea", side: "away", point: 0.5, price: -115 },
              ] },
            ],
          },
          {
            key: "fanduel",
            markets: [
              { key: "h2h", line_type: "main", outcomes: [
                { name: "Arsenal", price: 130 }, { name: "Draw", price: 230 }, { name: "Chelsea", price: 220 },
              ] },
              { key: "totals", line_type: "main", outcomes: [
                { name: "Over", point: 2.5, price: 105 }, { name: "Under", point: 2.5, price: -125 },
              ] },
            ],
          },
        ],
      },
    ];
    const fixtures = parseProplineSoccerOdds(payload, "2026-12-23T18:00:00Z");
    expect(fixtures).toHaveLength(1);
    const fx = fixtures[0];
    expect(fx.homeTeam).toBe("Arsenal");
    expect(fx.awayTeam).toBe("Chelsea");
    expect(fx.odds.provider).toBe("PropLine");
    expect(fx.odds.bookCount).toBe(2);
    expect(fx.odds.home).toBeGreaterThan(1);
    expect(fx.odds.draw).toBeGreaterThan(1);
    expect(fx.odds.away).toBeGreaterThan(1);
    expect(fx.odds.totalLine).toBe(2.5);
    expect(fx.odds.spreadHomeLine).toBe(-0.5);
    expect(fx.odds.best?.home?.odds).toBeGreaterThan(fx.odds.home ?? 0);
    expect(fx.odds.best?.overOdds?.odds).toBeGreaterThan(fx.odds.overOdds ?? 0);
  });

  it.skipIf(!process.env.PROPLINE_LIVE_TEST)("loads live EPL odds from PropLine", async () => {
    clearProplineCache();
    const snap = await loadProplineSoccerOdds("eng.1", true);
    expect(snap.fixtures.length).toBeGreaterThan(0);
    const fx = snap.fixtures.find((f) => f.odds.home != null || f.odds.totalLine != null);
    expect(fx).toBeTruthy();
    expect(fx!.odds.provider).toBe("PropLine");
    expect(fx!.odds.bookCount).toBeGreaterThan(0);
  }, 30_000);
});
