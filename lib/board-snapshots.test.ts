import { describe, it, expect } from "vitest";
import { BOARD_SNAPSHOT_SCHEDULE_KEY, boardSnapshotKey, boardSnapshotResponse, readBoardSnapshot, serveBoardSnapshot } from "./board-snapshots";
import type { D1Like } from "./ledger-store";

function fakeDb(row: { payload?: string; fetched_at?: string } | null): D1Like {
  return {
    prepare: () =>
      ({
        bind: () => ({
          first: async () => row,
        }),
      }) as never,
    batch: async () => [],
  };
}

function lookupDb(rows: Record<string, { payload?: string; fetched_at?: string }>): D1Like {
  return {
    prepare: () =>
      ({
        bind: (key: string) => ({
          first: async () => rows[key] ?? null,
        }),
      }) as never,
    batch: async () => [],
  };
}

describe("board snapshots", () => {
  it("canonicalises keys by dropping force/_cb and sorting params", () => {
    expect(boardSnapshotKey("/api/dashboard?sport=basketball&force=1&_cb=123")).toBe("gl-board:/api/dashboard?sport=basketball");
    expect(boardSnapshotKey("/api/football?league=all&force=1&days=3")).toBe("gl-board:/api/football?days=3&league=all");
    expect(boardSnapshotKey("/api/basketball")).toBe("gl-board:/api/basketball");
  });

  it("serves a fresh snapshot payload without re-serialising it", async () => {
    const payload = JSON.stringify({ ok: true });
    const at = new Date().toISOString();
    const res = await serveBoardSnapshot("/api/basketball", { db: fakeDb({ payload, fetched_at: at }) });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toContain("application/json");
    expect(res!.headers.get("x-gl-snapshot-at")).toBe(at);
    expect(await res!.text()).toBe(payload);
  });

  it("treats an old snapshot as fresh when the schedule row verified it unchanged recently", async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const verifiedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const key = boardSnapshotKey("/api/basketball");
    const db = lookupDb({
      [key]: { payload: '{"games":[]}', fetched_at: old },
      [BOARD_SNAPSHOT_SCHEDULE_KEY]: { payload: JSON.stringify({ snapshotAt: verifiedAt, verified: [key] }), fetched_at: verifiedAt },
    });
    const res = await serveBoardSnapshot("/api/basketball", { db });
    expect(res).not.toBeNull();
    expect(res!.headers.get("x-gl-stale")).toBe("0");
    expect(res!.headers.get("x-gl-snapshot-at")).toBe(verifiedAt);
  });

  it("keeps an unverified old snapshot stale", async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const verifiedAt = new Date().toISOString();
    const key = boardSnapshotKey("/api/basketball");
    const db = lookupDb({
      [key]: { payload: '{"games":[]}', fetched_at: old },
      [BOARD_SNAPSHOT_SCHEDULE_KEY]: { payload: JSON.stringify({ snapshotAt: verifiedAt, verified: [boardSnapshotKey("/api/football")] }), fetched_at: verifiedAt },
    });
    const res = await serveBoardSnapshot("/api/basketball", { db });
    expect(res).not.toBeNull();
    expect(res!.headers.get("x-gl-stale")).toBe("1");
    expect(res!.headers.get("x-gl-snapshot-at")).toBe(old);
  });

  it("returns null when the snapshot is missing or empty, whatever its age", async () => {
    expect(await serveBoardSnapshot("/api/basketball", { db: fakeDb(null) })).toBeNull();
    expect(await serveBoardSnapshot("/api/basketball", { db: fakeDb({ payload: "", fetched_at: new Date().toISOString() }) })).toBeNull();
    expect(await readBoardSnapshot("gl-board:/api/basketball", null)).toBeNull();
  });

  it("serves an old snapshot at any age with x-gl-stale: 1 (stale + failed build)", async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const res = await serveBoardSnapshot("/api/basketball", { db: fakeDb({ payload: '{"games":[]}', fetched_at: old }) });
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("x-gl-stale")).toBe("1");
    expect(res!.headers.get("x-gl-snapshot-at")).toBe(old);
    expect(await res!.text()).toBe('{"games":[]}');
  });

  it("marks a fresh snapshot as not stale", async () => {
    const fresh = new Date().toISOString();
    const res = await serveBoardSnapshot("/api/basketball", { db: fakeDb({ payload: "{}", fetched_at: fresh }) });
    expect(res).not.toBeNull();
    expect(res!.headers.get("x-gl-stale")).toBe("0");
  });

  it("falls back to an older key when the per-tab snapshot is missing", async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const rows: Record<string, { payload: string; fetched_at: string }> = {
      "gl-board:/api/dashboard?sport=football": { payload: '{"legacy":true}', fetched_at: old },
    };
    const db: D1Like = {
      prepare: (sql: string) => ({
        bind: (key: string) => ({
          first: async () => (sql.includes("SELECT") ? rows[key] ?? null : null),
        }),
      }),
      batch: async () => [],
    } as never;
    const res = await serveBoardSnapshot("/api/dashboard?sport=football&tab=today", {
      db,
      fallbacks: ["/api/dashboard?sport=football"],
    });
    expect(res).not.toBeNull();
    expect(res!.headers.get("x-gl-stale")).toBe("1");
    expect(await res!.text()).toBe('{"legacy":true}');
  });

  it("reports snapshot age", async () => {
    const at = new Date(Date.now() - 5000).toISOString();
    const snap = await readBoardSnapshot("gl-board:/api/basketball", fakeDb({ payload: "{}", fetched_at: at }));
    expect(snap).not.toBeNull();
    expect(snap!.ageMs).toBeGreaterThanOrEqual(4000);
    expect(boardSnapshotResponse(snap!).headers.get("x-gl-snapshot-at")).toBe(at);
  });
});
