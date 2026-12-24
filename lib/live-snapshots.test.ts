import { beforeEach, describe, expect, it, vi } from "vitest";

const mlbResultMock = vi.fn();
const tennisResultMock = vi.fn();
vi.mock("./ledger-settle", () => ({
  mlbResult: (...args: unknown[]) => mlbResultMock(...args),
  tennisResult: (...args: unknown[]) => tennisResultMock(...args),
}));

import {
  liveSnapshotFingerprint,
  liveValidationSummary,
  recordLivePredictions,
  resetLiveValidationMemory,
  settleLivePredictions,
  snapshotsFromBoard,
} from "./live-validation";

function fakeDb(handlers: { rows?: any[]; pendingCount?: number } = {}) {
  const calls: Array<{ sql: string; args: any[] }> = [];
  const db = {
    prepare(sql: string) {
      const stmt = {
        args: [] as any[],
        bind(...args: any[]) {
          stmt.args = args;
          return stmt;
        },
        async run() {
          calls.push({ sql, args: stmt.args });
          return { success: true };
        },
        async all() {
          if (sql.includes("INSERT INTO provider_quota")) {
            const live = Number(stmt.args[4] ?? 0);
            const regular = Number(stmt.args[3] ?? 0);
            return { results: [{ used: live + regular, regular_used: regular, live_used: live }] };
          }
          if (!sql.includes("provider_quota")) calls.push({ sql, args: stmt.args });
          return { results: handlers.rows ?? [] };
        },
        async first() {
          if (!sql.includes("provider_quota")) calls.push({ sql, args: stmt.args });
          return { n: handlers.pendingCount ?? 0 };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
  return { db: db as any, calls };
}

const board = {
  mlb: [
    {
      id: "401",
      kickoff: "2026-12-21T17:00:00Z",
      home: { name: "Alpha", score: 3 },
      away: { name: "Bravo", score: 2 },
      clock: "Top 5th",
      homeProb: 0.6,
      awayProb: 0.4,
      preHome: 0.52,
    },
  ],
  tennis: [
    {
      id: "atp:t1:c1",
      kickoff: "2026-12-21T15:00:00Z",
      home: { name: "Alice Ace", score: 1 },
      away: { name: "Bea Backhand", score: 0 },
      clock: "Set 2",
      homeProb: 0.7,
      awayProb: 0.3,
      preHome: 0.6,
    },
  ],
} as any;

describe("live snapshots", () => {
  beforeEach(() => {
    resetLiveValidationMemory();
    mlbResultMock.mockReset();
    tennisResultMock.mockReset();
  });

  it("extracts first in-play snapshots with settlement ids", () => {
    const snaps = snapshotsFromBoard(board, new Date("2026-12-21T18:00:00Z"));
    expect(snaps).toHaveLength(2);
    expect(snaps[0]).toMatchObject({ sport: "mlb", matchId: "401", gameDate: "2026-12-21", homeTeam: "Alpha", homeProb: 0.6, preHomeProb: 0.52 });
    expect(snaps[1]).toMatchObject({ sport: "tennis", matchId: "c1", gameDate: "2026-12-21", homeTeam: "Alice Ace", homeProb: 0.7 });
    expect(liveSnapshotFingerprint(snaps[0])).toBe("mlb:401:2026-12-21");
  });

  it("records each match snapshot once even when polled again", async () => {
    const { db, calls } = fakeDb();
    const snaps = snapshotsFromBoard(board);
    expect(await recordLivePredictions(snaps, db)).toBe(2);
    expect(await recordLivePredictions(snaps, db)).toBe(0);
    expect(calls.filter((c) => c.sql.includes("INSERT OR IGNORE"))).toHaveLength(2);
    expect(calls[0].args[0]).toBe("mlb:401:2026-12-21");
  });

  it("settles logged snapshots against final results", async () => {
    const old = new Date("2026-12-21T15:00:00Z").toISOString();
    mlbResultMock.mockResolvedValue({ sport: "mlb", matchId: "401", homeScore: 5, awayScore: 3 });
    tennisResultMock.mockResolvedValue({ sport: "tennis", matchId: "c1", homeScore: 1, awayScore: 2 });
    const { db, calls } = fakeDb({
      rows: [
        { fingerprint: "mlb:401:2026-12-21", sport: "mlb", match_id: "401", game_date: "2026-12-21", home_prob: 0.6, away_prob: 0.4, first_seen_at: old },
        { fingerprint: "tennis:c1:2026-12-21", sport: "tennis", match_id: "c1", game_date: "2026-12-21", home_prob: 0.7, away_prob: 0.3, first_seen_at: old },
      ],
    });
    const report = await settleLivePredictions(db, new Date("2026-12-22T00:00:00Z"));
    expect(report.checked).toBe(2);
    expect(report.settled).toBe(2);
    const updates = calls.filter((c) => c.sql.includes("UPDATE live_predictions SET settled_at = ?, outcome"));
    expect(updates).toHaveLength(2);
    expect(updates[0].args.slice(0, 4)).toEqual(["2026-12-22T00:00:00.000Z", 1, 1, "5-3"]);
    expect(updates[1].args.slice(0, 4)).toEqual(["2026-12-22T00:00:00.000Z", 0, 0, "1-2"]);
  });

  it("summarises settled snapshots with hit rate, mean probability and Brier", async () => {
    const { db } = fakeDb({ pendingCount: 1 });
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      if (sql.includes("SELECT home_prob, outcome")) {
        return {
          all: async () => ({
            results: [
              { home_prob: 0.6, outcome: 1 },
              { home_prob: 0.7, outcome: 0 },
              { home_prob: 0.8, outcome: 1 },
            ],
          }),
        } as any;
      }
      return origPrepare(sql);
    };
    const summary = await liveValidationSummary(db);
    expect(summary).not.toBeNull();
    expect(summary!.n).toBe(3);
    expect(summary!.hits).toBe(2);
    expect(summary!.hitRate).toBeCloseTo(2 / 3, 6);
    expect(summary!.meanProb).toBeCloseTo(0.7, 6);
    const brier = ((0.6 - 1) ** 2 + (0.7 - 0) ** 2 + (0.8 - 1) ** 2) / 3;
    expect(summary!.brier).toBeCloseTo(brier, 6);
    expect(summary!.pending).toBe(1);
  });
});
