import { describe, expect, it } from "vitest";
import {
  estimateMigrationWrites,
  evaluateGuard,
  splitSqlStatements,
  tablesReferenced,
} from "./migration-guard.mjs";

describe("migration write estimator", () => {
  it("matches the observed 48,418-row index build at 96,836 writes", () => {
    const sql = "CREATE INDEX IF NOT EXISTS idx_predictions_settled_predicted ON predictions (settled_at, predicted_at DESC);";
    const result = estimateMigrationWrites(sql, { predictions: 48418 }, { predictions: 3 }, { includeBookkeeping: false });
    expect(result.total).toBe(96836);
    expect(result.items[0]).toMatchObject({ kind: "create-index", table: "predictions", rows: 48418, writes: 96836 });
  });

  it("sums every index affected by a migration file plus bookkeeping", () => {
    const sql = `
      -- two indexes on predictions, one on day_fixtures
      CREATE INDEX IF NOT EXISTS idx_a ON predictions (settled_at);
      CREATE INDEX IF NOT EXISTS idx_b ON predictions (predicted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_c ON day_fixtures (kickoff);
    `;
    const result = estimateMigrationWrites(sql, { predictions: 1000, day_fixtures: 50 }, {});
    expect(result.total).toBe(1000 * 2 * 2 + 50 * 2 + 1);
  });

  it("counts a table rewrite by row and existing index count", () => {
    const sql = `
      CREATE TABLE predictions_new (id TEXT PRIMARY KEY);
      INSERT INTO predictions_new (id) SELECT id FROM predictions;
    `;
    const result = estimateMigrationWrites(sql, { predictions: 500 }, { predictions: 4 }, { includeBookkeeping: false });
    expect(result.total).toBe(500 * 5);
    expect(result.items[0].writes).toBe(0);
    expect(result.items[1]).toMatchObject({ kind: "insert-select", table: "predictions", writes: 2500 });
  });

  it("treats ADD COLUMN as metadata-only", () => {
    const result = estimateMigrationWrites("ALTER TABLE predictions ADD COLUMN note TEXT;", { predictions: 900000 }, {}, { includeBookkeeping: false });
    expect(result.total).toBe(0);
  });

  it("ignores semicolons inside quotes and comments", () => {
    const statements = splitSqlStatements("-- drop; everything\nCREATE TABLE t (a TEXT DEFAULT 'x;y');");
    expect(statements).toHaveLength(1);
    expect(tablesReferenced(statements[0])).toEqual([]);
  });

  it("finds tables referenced by pending migrations", () => {
    const sql = `
      UPDATE predictions SET outcome = NULL WHERE settled_at IS NULL;
      CREATE INDEX idx_x ON day_fixtures (kickoff);
      INSERT INTO copy (a) SELECT a FROM predictions;
    `;
    expect(tablesReferenced(sql).sort()).toEqual(["day_fixtures", "predictions"]);
  });
});

describe("migration guard decision", () => {
  it("blocks when the estimate exceeds today's remaining writes", () => {
    expect(evaluateGuard({ estimate: 96836, usedToday: 147369, dailyLimit: 100000 })).toEqual({ remaining: 0, allowed: false });
  });

  it("allows when the estimate fits the remaining writes", () => {
    expect(evaluateGuard({ estimate: 100, usedToday: 20000, dailyLimit: 100000 })).toEqual({ remaining: 80000, allowed: true });
  });
});
