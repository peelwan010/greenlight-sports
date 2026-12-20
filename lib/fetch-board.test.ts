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
});
