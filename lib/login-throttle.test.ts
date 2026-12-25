import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  LOGIN_DAILY_CAP,
  LOGIN_FALLBACK_DAILY_CAP,
  LOGIN_FALLBACK_LOCK_MS,
  LOGIN_FALLBACK_MAX_FAILURES,
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_STRICT_EXTRA_ATTEMPTS,
} from "./auth";
import type { D1Like, D1Result, D1Stmt } from "./ledger-store";
import { recordStrictFailure, reserveLoginAttempt } from "./login-throttle";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      all(...args: unknown[]): unknown[];
      get(...args: unknown[]): unknown;
      run(...args: unknown[]): { changes: number };
    };
  };
};

interface TestDb {
  db: D1Like;
  writes: () => number;
}

function sqliteDb(): TestDb {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE login_attempts (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);
  sqlite.exec(`CREATE TABLE provider_quota (
    provider TEXT NOT NULL,
    day TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    regular_used INTEGER NOT NULL DEFAULT 0,
    live_used INTEGER NOT NULL DEFAULT 0,
    live_until INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (provider, day)
  )`);

  let writes = 0;
  const isWrite = (sql: string) => !/^\s*(SELECT|PRAGMA)/i.test(sql);

  function execute(sql: string, args: unknown[]): D1Result {
    if (isWrite(sql)) writes++;
    const stmt = sqlite.prepare(sql);
    if (/\bRETURNING\b/i.test(sql)) {
      const results = stmt.all(...args) as Record<string, unknown>[];
      return { results, success: true, meta: { changes: results.length } };
    }
    const info = stmt.run(...args);
    return { results: [], success: true, meta: { changes: info.changes } };
  }

  function makeStmt(sql: string, args: unknown[] = []): D1Stmt & { _execute: () => D1Result } {
    const bound = {
      bind(...values: unknown[]) {
        return makeStmt(sql, values.map((v) => (v === undefined ? null : v)));
      },
      async first<T = any>() {
        if (isWrite(sql)) writes++;
        return (sqlite.prepare(sql).get(...args) ?? null) as T | null;
      },
      async all<T = any>() {
        if (isWrite(sql)) writes++;
        const results = sqlite.prepare(sql).all(...args) as T[];
        return { results, success: true, meta: { changes: results.length } };
      },
      async run() {
        return execute(sql, args);
      },
      _execute: () => execute(sql, args),
    };
    return bound as D1Stmt & { _execute: () => D1Result };
  }

  const db = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch(stmts: D1Stmt[]) {
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => (s as D1Stmt & { _execute: () => D1Result })._execute());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Like;

  return { db, writes: () => writes };
}

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const DAY = `day:${new Date(NOW).toISOString().slice(0, 10)}`;

describe("login attempt reservation", () => {
  it("counts attempts and locks a client after five tries", async () => {
    const { db } = sqliteDb();
    for (let i = 1; i <= LOGIN_MAX_FAILURES; i++) {
      const res = await reserveLoginAttempt(db, "client:a", DAY, NOW);
      expect(res).toMatchObject({ status: "ok", clientFailures: i, locked: i === LOGIN_MAX_FAILURES });
      expect(res.status === "ok" ? res.remaining : -1).toBe(LOGIN_MAX_FAILURES - i);
    }
    const dayRow = await db
      .prepare("SELECT failures FROM login_attempts WHERE key = ?")
      .bind(DAY)
      .first<{ failures: number }>();
    expect(dayRow?.failures).toBe(LOGIN_MAX_FAILURES);

    const sixth = await reserveLoginAttempt(db, "client:a", DAY, NOW);
    expect(sixth.status).toBe("locked");
    if (sixth.status === "locked") expect(sixth.retryAfterSeconds).toBe(Math.ceil(LOGIN_LOCK_MS / 1000));
  });

  it("does not write once a client is locked", async () => {
    const test = sqliteDb();
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await reserveLoginAttempt(test.db, "client:a", DAY, NOW);
    const afterLock = await reserveLoginAttempt(test.db, "client:a", DAY, NOW);
    expect(afterLock.status).toBe("locked");

    const before = test.writes();
    const blocked = await reserveLoginAttempt(test.db, "client:a", DAY, NOW);
    expect(blocked.status).toBe("locked");
    expect(test.writes()).toBe(before);
  });

  it("counts attempts across clients and enforces the daily cap without writing once capped", async () => {
    const test = sqliteDb();
    const day = "day:2026-12-25-cap";
    for (let i = 0; i < LOGIN_DAILY_CAP; i++) {
      const res = await reserveLoginAttempt(test.db, `client:${i}`, day, NOW);
      expect(res.status).toBe("ok");
    }
    const before = test.writes();
    const blocked = await reserveLoginAttempt(test.db, "client:0", day, NOW);
    expect(blocked.status).toBe("capped");
    expect(test.writes()).toBe(before);

    // A fresh client gets one strict try so a stranger cannot lock the owner out.
    const fresh = await reserveLoginAttempt(test.db, "client:owner", day, NOW);
    expect(fresh).toMatchObject({ status: "ok", strict: true, remaining: 1 });
    expect(test.writes()).toBe(before);

    const dayRow = await test.db
      .prepare("SELECT failures FROM login_attempts WHERE key = ?")
      .bind(day)
      .first<{ failures: number }>();
    expect(dayRow?.failures).toBe(LOGIN_DAILY_CAP);
  });

  it("locks a strict-lane client until midnight after a wrong code", async () => {
    const test = sqliteDb();
    const day = "day:2026-12-25-strict";
    for (let i = 0; i < LOGIN_DAILY_CAP; i++) await reserveLoginAttempt(test.db, `client:${i}`, day, NOW);
    const before = test.writes();
    const fresh = await reserveLoginAttempt(test.db, "client:strict", day, NOW);
    expect(fresh).toMatchObject({ status: "ok", strict: true });
    recordStrictFailure("client:strict", day, NOW);
    const again = await reserveLoginAttempt(test.db, "client:strict", day, NOW);
    expect(again.status).toBe("locked");
    expect(test.writes()).toBe(before);
  });

  it("enforces the client lock under concurrent attempts", async () => {
    const { db } = sqliteDb();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => reserveLoginAttempt(db, "client:race", DAY, NOW)),
    );
    const counted = results.filter((r) => r.status === "ok");
    expect(counted).toHaveLength(LOGIN_MAX_FAILURES);
    expect(counted.filter((r) => r.status === "ok" && r.locked)).toHaveLength(1);
    expect(results.filter((r) => r.status === "locked")).toHaveLength(12 - LOGIN_MAX_FAILURES);

    const clientRow = await db
      .prepare("SELECT failures, locked_until FROM login_attempts WHERE key = ?")
      .bind("client:race")
      .first<{ failures: number; locked_until: number }>();
    expect(clientRow?.failures).toBe(LOGIN_MAX_FAILURES);
    expect(Number(clientRow?.locked_until ?? 0)).toBeGreaterThan(NOW);

    const dayRow = await db
      .prepare("SELECT failures FROM login_attempts WHERE key = ?")
      .bind(DAY)
      .first<{ failures: number }>();
    expect(dayRow?.failures).toBe(LOGIN_MAX_FAILURES);
  });

  it("enforces the daily cap under concurrent attempts from many clients", async () => {
    const { db } = sqliteDb();
    const day = "day:2026-12-25-concurrent";
    const results = await Promise.all(
      Array.from({ length: LOGIN_DAILY_CAP + 15 }, (_, i) => reserveLoginAttempt(db, `client:race-${i}`, day, NOW)),
    );
    const strict = results.filter((r) => r.status === "ok" && r.strict);
    expect(results.filter((r) => r.status === "ok")).toHaveLength(LOGIN_DAILY_CAP + LOGIN_STRICT_EXTRA_ATTEMPTS);
    expect(strict).toHaveLength(LOGIN_STRICT_EXTRA_ATTEMPTS);
    expect(results.filter((r) => r.status === "capped")).toHaveLength(15 - LOGIN_STRICT_EXTRA_ATTEMPTS);

    const dayRow = await db
      .prepare("SELECT failures FROM login_attempts WHERE key = ?")
      .bind(day)
      .first<{ failures: number }>();
    expect(dayRow?.failures).toBe(LOGIN_DAILY_CAP);
  });

  it("falls back to a much stricter in-memory throttle when the D1 write budget is denied", async () => {
    const { db } = sqliteDb();
    const noWrites = {
      prepare(sql: string) {
        if (/provider_quota/i.test(sql)) throw new Error("D1 daily row write limit reached");
        return db.prepare(sql);
      },
      batch: (stmts: D1Stmt[]) => db.batch(stmts),
    } as unknown as D1Like;
    const day = "day:2000-01-01";
    for (let i = 1; i <= LOGIN_FALLBACK_MAX_FAILURES; i++) {
      const res = await reserveLoginAttempt(noWrites, "client:budget-fallback", day, NOW);
      expect(res).toMatchObject({ status: "ok", clientFailures: i, locked: i === LOGIN_FALLBACK_MAX_FAILURES });
    }
    const next = await reserveLoginAttempt(noWrites, "client:budget-fallback", day, NOW);
    expect(next.status).toBe("locked");
    if (next.status === "locked") expect(next.retryAfterSeconds).toBe(Math.ceil(LOGIN_FALLBACK_LOCK_MS / 1000));

    // The site-wide fallback allowance is far lower than the D1 one.
    const day2 = "day:2000-01-03";
    for (let i = 0; i < LOGIN_FALLBACK_DAILY_CAP; i++) {
      const res = await reserveLoginAttempt(noWrites, `client:budget-day-${i}`, day2, NOW);
      expect(res.status).toBe("ok");
    }
    const capped = await reserveLoginAttempt(noWrites, "client:budget-day-extra", day2, NOW);
    expect(capped.status).toBe("capped");
  });

  it("falls back to the stricter in-memory throttle when the D1 transaction fails", async () => {
    const { db } = sqliteDb();
    const failingBatch = {
      prepare: (sql: string) => db.prepare(sql),
      batch: async () => {
        throw new Error("D1_ERROR: daily row write limit");
      },
    } as unknown as D1Like;
    const day = "day:2000-01-02";
    const first = await reserveLoginAttempt(failingBatch, "client:batch-fallback", day, NOW);
    expect(first).toMatchObject({ status: "ok", clientFailures: 1, locked: false });
    const second = await reserveLoginAttempt(failingBatch, "client:batch-fallback", day, NOW);
    expect(second).toMatchObject({ status: "ok", clientFailures: 2, locked: true });
    const third = await reserveLoginAttempt(failingBatch, "client:batch-fallback", day, NOW);
    expect(third.status).toBe("locked");
  });
});
