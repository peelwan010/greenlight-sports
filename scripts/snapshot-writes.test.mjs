import { describe, expect, it } from "vitest";
import { buildSnapshotBatch, SNAPSHOT_BUDGET_OPTS, SNAPSHOT_WRITE_ESTIMATE } from "./snapshot-writes.mjs";

describe("snapshot writes", () => {
  it("writes only changed snapshots plus the schedule row", () => {
    const completedAt = new Date("2026-12-28T00:10:00.000Z");
    const batch = buildSnapshotBatch({
      pending: [
        { kind: "replace", key: "gl-board:/api/basketball", body: '{"a":1}', at: completedAt.toISOString() },
        { kind: "replace", key: "gl-board:/api/football", body: '{"b":2}', at: completedAt.toISOString() },
      ],
      meta: { verified: ["gl-board:/api/overview"], unchanged: 1 },
      metaKey: "gl-schedule:board-snapshots",
      completedAt,
    });
    expect(batch).toHaveLength(3);
    expect(batch.map((entry) => entry.params[0])).toEqual([
      "gl-board:/api/basketball",
      "gl-board:/api/football",
      "gl-schedule:board-snapshots",
    ]);
    expect(batch.filter((entry) => entry.sql.startsWith("UPDATE"))).toHaveLength(0);
  });

  it("emits no write at all for unchanged snapshots beyond the schedule row", () => {
    const completedAt = new Date("2026-12-28T00:10:00.000Z");
    const batch = buildSnapshotBatch({
      pending: [],
      meta: { verified: ["gl-board:/api/basketball", "gl-board:/api/football"], unchanged: 2 },
      metaKey: "gl-schedule:board-snapshots",
      completedAt,
    });
    expect(batch).toHaveLength(1);
    expect(batch[0].params[0]).toBe("gl-schedule:board-snapshots");
    expect(SNAPSHOT_WRITE_ESTIMATE).toBeGreaterThan(0);
  });

  it("ignores any non-replace pending entry", () => {
    const completedAt = new Date("2026-12-28T00:10:00.000Z");
    const batch = buildSnapshotBatch({
      pending: [{ kind: "touch", key: "gl-board:/api/basketball", body: "{}", at: completedAt.toISOString() }],
      meta: {},
      metaKey: "gl-schedule:board-snapshots",
      completedAt,
    });
    expect(batch.map((entry) => entry.params[0])).toEqual(["gl-schedule:board-snapshots"]);
  });

  it("reserves snapshot writes from the shared essential budget bucket", () => {
    expect(SNAPSHOT_BUDGET_OPTS).toEqual({ live: false, essential: true });
  });
});
