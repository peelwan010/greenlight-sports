import { describe, expect, it, vi, afterEach } from "vitest";
import { fetchBoard } from "./fetch-board";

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
