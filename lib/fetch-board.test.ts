import { describe, expect, it, vi, afterEach } from "vitest";
import { fetchBoard, formatAge, isStaleBoard, redactStaleBoard } from "./fetch-board";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchBoard", () => {
  it("returns parsed JSON on the first successful response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchBoard<{ ok: boolean }>("/api/overview", [])).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries transient 503 responses and then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ value: 7 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchBoard<{ value: number }>("/api/overview", [1, 1])).resolves.toEqual({ value: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects error payloads and stops after all attempts", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ error: "overview failed" }, 500));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchBoard("/api/overview", [1, 1])).rejects.toThrow("overview failed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("annotates a stale snapshot response with __staleSnapshotAt", async () => {
    const at = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify({ games: [] }), {
            status: 200,
            headers: { "content-type": "application/json", "x-gl-stale": "1", "x-gl-snapshot-at": at },
          }),
      ),
    );
    const board = await fetchBoard<{ games: unknown[]; __staleSnapshotAt?: string }>("/api/basketball");
    expect(board.__staleSnapshotAt).toBe(at);
    expect(isStaleBoard(board)).toBe(true);
  });

  it("does not annotate a fresh snapshot response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        async () =>
          new Response(JSON.stringify({ games: [] }), {
            status: 200,
            headers: { "content-type": "application/json", "x-gl-stale": "0", "x-gl-snapshot-at": new Date().toISOString() },
          }),
      ),
    );
    const board = await fetchBoard<{ games: unknown[] }>("/api/basketball");
    expect(isStaleBoard(board)).toBe(false);
  });

  it("redacts picks and odds from a stale board but keeps fixtures", () => {
    const board = {
      games: [
        {
          id: "g1",
          status: "scheduled",
          kickoff: "2026-12-26T20:00:00Z",
          market: { odds: [1.85], bookmakers: ["b"], moneyline: { home: 2.1 } },
          picks: [{ pick: "home" }],
          topMarket: { edge: 0.2 },
          players: [{ name: "A", market: { odds: [1.9] }, picks: [{ pick: "over" }] }],
        },
      ],
      picks: [{ pick: "x" }],
      topMarket: { edge: 0.1 },
      fixtures: [{ id: "f1" }],
    };
    const out = redactStaleBoard(structuredClone(board)) as typeof board;
    expect(out.picks).toEqual([]);
    expect(out.topMarket).toBeNull();
    const g = out.games[0] as Record<string, unknown>;
    expect(g.picks).toEqual([]);
    expect(g.topMarket).toBeNull();
    expect(g.market).toMatchObject({ odds: null, bookmakers: null, moneyline: null });
    expect(g.players).toEqual([{ name: "A", market: { odds: null }, picks: [] }]);
    expect(out.fixtures).toEqual([{ id: "f1" }]);
    expect(isStaleBoard(out)).toBe(false);
  });

  it("formats snapshot ages", () => {
    const now = Date.now();
    expect(formatAge(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5 min ago");
    expect(formatAge(new Date(now - 90 * 60_000).toISOString(), now)).toBe("1 h 30 min ago");
    expect(formatAge(new Date(now - 2 * 24 * 60 * 60_000).toISOString(), now)).toBe("2 d ago");
  });

  it("uses unique cache-busting keys for forced updates and a shared window bucket for polls", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const now = vi.spyOn(Date, "now");

    now.mockReturnValue(1_000_000);
    await fetchBoard("/api/overview?force=1", []);
    await fetchBoard("/api/overview?force=1", []);
    const first = new URL(String(fetchMock.mock.calls[0][0]), "http://local");
    const second = new URL(String(fetchMock.mock.calls[1][0]), "http://local");
    expect(first.searchParams.get("force")).toBe("1");
    expect(second.searchParams.get("force")).toBe("1");
    expect(first.searchParams.get("_cb")).not.toBe(second.searchParams.get("_cb"));

    now.mockReturnValue(2_000_000);
    await fetchBoard("/api/live", []);
    now.mockReturnValue(2_001_000);
    await fetchBoard("/api/live", []);
    const pollA = new URL(String(fetchMock.mock.calls[2][0]), "http://local");
    const pollB = new URL(String(fetchMock.mock.calls[3][0]), "http://local");
    expect(pollA.searchParams.get("_cb")).toBe(String(Math.floor(2_000_000 / 10_000)));
    expect(pollB.searchParams.get("_cb")).toBe(pollA.searchParams.get("_cb"));
    now.mockRestore();
  });

  it("supports a 5s cache bucket and 4s browser memo for the live board", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ live: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {});
    const now = vi.spyOn(Date, "now");
    const options = { cacheBucketMs: 5_000, memoTtlMs: 4_000 };

    now.mockReturnValue(5_000_000);
    await fetchBoard("/api/live", [], options);
    now.mockReturnValue(5_003_000);
    await fetchBoard("/api/live", [], options);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now.mockReturnValue(5_005_000);
    await fetchBoard("/api/live", [], options);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = new URL(String(fetchMock.mock.calls[0][0]), "http://local");
    const second = new URL(String(fetchMock.mock.calls[1][0]), "http://local");
    expect(first.searchParams.get("_cb")).toBe("1000");
    expect(second.searchParams.get("_cb")).toBe("1001");
    now.mockRestore();
  });
});
