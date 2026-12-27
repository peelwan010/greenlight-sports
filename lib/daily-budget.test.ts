import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocateDailyBudget, catchUpRegularCap, refundDailyBudget, reserveDailyBudget, type DailyBudgetPolicy } from "./daily-budget";
import { D1_DEFAULT_DAILY_WRITE_LIMIT, applyD1BudgetMigration, d1DailyWriteLimit, reserveD1WritesBudget, refundD1WritesBudget, resolveD1WriteBudgetPolicy } from "./d1-budget";
import type { D1Like } from "./ledger-store";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown; run(...args: unknown[]): { changes: number } };
  };
};

function sqliteDb(extraSql = ""): D1Like {
  const db = new DatabaseSync(":memory:");
  if (extraSql) db.exec(extraSql);
  db.exec(`CREATE TABLE provider_quota (
    provider TEXT NOT NULL,
    day TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    regular_used INTEGER NOT NULL DEFAULT 0,
    live_used INTEGER NOT NULL DEFAULT 0,
    live_until INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (provider, day)
  )`);
  return {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const bound = (...args: unknown[]) => ({
        all: async () => ({ results: stmt.all(...args), success: true }),
        first: async () => stmt.get(...args) ?? null,
        run: async () => ({ success: true, meta: { changes: stmt.run(...args).changes } }),
      });
      return {
        ...bound(),
        bind(...args: unknown[]) {
          return bound(...args);
        },
      };
    },
  } as unknown as D1Like;
}

const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);
const policy: DailyBudgetPolicy = { provider: "propline", planLimit: 1000, regularShare: 0.3, utilization: 0.99 };

describe("daily budget", () => {
  it("allocates 99% of the plan and splits it 70/30", () => {
    expect(allocateDailyBudget(1000, 0.3, 0.99)).toEqual({ planLimit: 1000, total: 990, regular: 297, live: 693 });
  });

  it("atomically enforces live reserve, daytime pacing, total cap and live release in SQLite", async () => {
    const db = sqliteDb();
    const regular = await reserveDailyBudget(db, policy, { bucket: "regular", nowMs: NOW });
    expect(regular).toMatchObject({ allowed: true, used: 1, shared: true, totalLimit: 990, regularLimit: 297, liveLimit: 693 });

    const liveDeniedInactive = await reserveDailyBudget(db, policy, { bucket: "live", liveActive: false, nowMs: NOW });
    expect(liveDeniedInactive).toMatchObject({ allowed: false, reason: "live_inactive" });

    for (let i = 0; i < 222; i++) {
      expect((await reserveDailyBudget(db, policy, { bucket: "regular", nowMs: NOW })).allowed).toBe(true);
    }
    const paced = await reserveDailyBudget(db, policy, { bucket: "regular", nowMs: NOW });
    expect(paced).toMatchObject({ allowed: false, regularUsed: 223, reason: "regular_pace" });

    for (let i = 0; i < 693; i++) {
      expect((await reserveDailyBudget(db, policy, { bucket: "live", liveActive: true, nowMs: NOW })).allowed).toBe(true);
    }
    const liveFull = await reserveDailyBudget(db, policy, { bucket: "live", liveActive: true, nowMs: NOW });
    expect(liveFull).toMatchObject({ allowed: false, used: 916, liveUsed: 693, reason: "live_reserve" });

    const late = Date.UTC(2026, 11, 22, 23, 59, 59);
    for (let i = 0; i < 74; i++) {
      expect((await reserveDailyBudget(db, policy, { bucket: "regular", borrowLive: true, nowMs: late })).allowed).toBe(true);
    }
    const totalFull = await reserveDailyBudget(db, policy, { bucket: "regular", borrowLive: true, nowMs: late });
    expect(totalFull).toMatchObject({ allowed: false, used: 990, reason: "exhausted" });
  });

  it("allows catch-up backlog work up to the regular cap without touching the live reserve", async () => {
    const db = sqliteDb();
    const burst = await reserveDailyBudget(db, policy, { bucket: "regular", catchUp: true, cost: 150, nowMs: NOW });
    expect(burst).toMatchObject({ allowed: true, used: 150, regularUsed: 150, liveUsed: 0 });
    expect(catchUpRegularCap(300)).toBe(210);
    const over = await reserveDailyBudget(db, policy, { bucket: "regular", catchUp: true, cost: 150, nowMs: NOW });
    expect(over).toMatchObject({ allowed: false, reason: "regular_pace", regularUsed: 150, liveUsed: 0 });
    const remaining = await reserveDailyBudget(db, policy, { bucket: "regular", catchUp: true, cost: 60, nowMs: NOW });
    expect(remaining.allowed).toBe(false);
    const fits = await reserveDailyBudget(db, policy, { bucket: "regular", catchUp: true, cost: 56, nowMs: NOW });
    expect(fits).toMatchObject({ allowed: true, regularUsed: 206 });
  });

  it("refunds rows a write did not actually change", async () => {
    const db = sqliteDb();
    await reserveDailyBudget(db, policy, { bucket: "regular", cost: 10, nowMs: NOW });
    await refundDailyBudget(db, policy, { bucket: "regular", cost: 9, nowMs: NOW });
    const after = await reserveDailyBudget(db, policy, { bucket: "regular", nowMs: NOW });
    expect(after).toMatchObject({ allowed: true, used: 2, regularUsed: 2 });
  });
});

describe("D1 write budget", () => {
  const oldLimit = process.env.D1_DAILY_WRITE_LIMIT;
  beforeEach(() => {
    delete process.env.D1_DAILY_WRITE_LIMIT;
  });
  afterEach(() => {
    if (oldLimit === undefined) delete process.env.D1_DAILY_WRITE_LIMIT;
    else process.env.D1_DAILY_WRITE_LIMIT = oldLimit;
  });

  it("defaults to the free D1 allowance and honors a configured plan limit", () => {
    expect(d1DailyWriteLimit()).toBe(D1_DEFAULT_DAILY_WRITE_LIMIT);
    process.env.D1_DAILY_WRITE_LIMIT = "1000";
    expect(d1DailyWriteLimit()).toBe(1000);
  });

  it("reserves and refunds live D1 rows through the shared counter", async () => {
    const db = sqliteDb();
    const reserved = await reserveD1WritesBudget(db, 40, { live: true, nowMs: NOW });
    expect(reserved).toMatchObject({ allowed: true, used: 41, totalLimit: 85_000, regularLimit: 25_500, liveLimit: 59_500 });
    await refundD1WritesBudget(db, 25, { live: true, nowMs: NOW });
    const next = await reserveD1WritesBudget(db, 1, { live: true, nowMs: NOW });
    expect(next).toMatchObject({ allowed: true, used: 18 });
  });

  it("keeps a 70% live reserve of the 85% daily pool even with lower historical peaks", async () => {
    const db = sqliteDb();
    const insert = (day: string, liveUsed: number) => db.prepare(
      `INSERT INTO provider_quota (provider, day, used, regular_used, live_used, live_until, updated_at)
       VALUES ('d1_writes', ?, ?, 20000, ?, 0, ?)`,
    ).bind(day, liveUsed + 20000, liveUsed, `${day}T23:59:00Z`).run();

    await insert("2026-12-20", 20_000);
    await insert("2026-12-14", 80_000); // 8 days before NOW: outside the window
    await insert("2026-12-22", 90_000); // today: excluded until the next UTC day
    let policy = await resolveD1WriteBudgetPolicy(db, NOW);
    expect(policy.utilization).toBe(0.85);
    expect(policy.liveLimit).toBe(59_500);

    await insert("2026-12-15", 30_000); // exactly 7 days before NOW: included
    policy = await resolveD1WriteBudgetPolicy(db, NOW);
    expect(policy.liveLimit).toBe(59_500);

    // After UTC midnight, Dec 22 becomes completed but liveLimit stays capped at 70% of 85,000.
    policy = await resolveD1WriteBudgetPolicy(db, Date.UTC(2026, 11, 23, 0, 1));
    expect(policy.liveLimit).toBe(59_500);
  });

  it("stops reserve (settlement) writes at 85% and leaves the margin for essential settings", async () => {
    process.env.D1_DAILY_WRITE_LIMIT = "100";
    const db = sqliteDb();
    const settlement = await reserveD1WritesBudget(db, 84, { live: false, reserve: true, nowMs: NOW });
    expect(settlement).toMatchObject({ allowed: true, used: 85 });
    const stopped = await reserveD1WritesBudget(db, 1, { live: false, reserve: true, nowMs: NOW });
    expect(stopped).toMatchObject({ allowed: false, reason: "exhausted" });
    const setting = await reserveD1WritesBudget(db, 13, { live: false, essential: true, nowMs: NOW });
    expect(setting).toMatchObject({ allowed: true, used: 99 });
    const full = await reserveD1WritesBudget(db, 1, { live: false, essential: true, nowMs: NOW });
    expect(full).toMatchObject({ allowed: false, reason: "exhausted" });
  });

  it("records migration 0014 in d1_migrations so a later deploy does not re-apply it", async () => {
    const db = sqliteDb(
      "CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    );
    const res = await applyD1BudgetMigration(db);
    expect(res.ok).toBe(true);
    const rows = (await db.prepare("SELECT name FROM d1_migrations").all()).results ?? [];
    expect(rows.map((r: any) => r.name)).toEqual(["0014_daily_budget_buckets.sql"]);
  });

  it("blocks regular writes past the daytime pace unless the live reserve is released", async () => {
    process.env.D1_DAILY_WRITE_LIMIT = "100";
    const db = sqliteDb();
    // 85% of 100 = 85 total; 30% regular = 25. Noon: 50% (13) has accrued, less the tracking row.
    const tooMany = await reserveD1WritesBudget(db, 15, { live: false, nowMs: Date.UTC(2026, 11, 22, 12) });
    expect(tooMany.allowed).toBe(false);
    const small = await reserveD1WritesBudget(db, 5, { live: false, nowMs: Date.UTC(2026, 11, 22, 12) });
    expect(small.allowed).toBe(true);
  });
});
