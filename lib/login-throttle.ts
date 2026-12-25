import type { D1Like } from "./ledger-store";
import { reserveD1WritesBudget } from "./d1-budget";
import { LOGIN_DAILY_CAP, LOGIN_LOCK_MS, LOGIN_MAX_FAILURES, secondsUntilUtcMidnight } from "./auth";

interface ThrottleRow {
  failures: number;
  locked_until: number;
  updated_at: number;
}

type MemoryThrottle = Map<string, ThrottleRow>;
const memoryKey = "__greenlightLoginThrottle";

function memory(): MemoryThrottle {
  const g = globalThis as any;
  if (!g[memoryKey]) g[memoryKey] = new Map<string, ThrottleRow>();
  return g[memoryKey] as MemoryThrottle;
}

export type LoginThrottleState =
  | { status: "ok"; clientFailures: number }
  | { status: "locked"; retryAfterSeconds: number }
  | { status: "capped"; retryAfterSeconds: number };

async function readRow(db: D1Like | null, key: string): Promise<ThrottleRow | null> {
  if (!db) {
    const row = memory().get(key);
    return row ? { ...row } : null;
  }
  const row = await db
    .prepare("SELECT failures, locked_until, updated_at FROM login_attempts WHERE key = ?")
    .bind(key)
    .first<{ failures?: number; locked_until?: number; updated_at?: number }>();
  if (!row) return null;
  return {
    failures: Number(row.failures ?? 0),
    locked_until: Number(row.locked_until ?? 0),
    updated_at: Number(row.updated_at ?? 0),
  };
}

function recentFailures(row: ThrottleRow | null, nowMs: number): number {
  if (!row) return 0;
  if (row.locked_until > nowMs) return row.failures;
  if (row.locked_until > 0) return 0;
  return nowMs - row.updated_at < LOGIN_LOCK_MS ? row.failures : 0;
}

export async function readLoginThrottle(
  db: D1Like | null,
  clientKey: string,
  dayKey: string,
  nowMs: number,
): Promise<LoginThrottleState> {
  const [client, day] = await Promise.all([readRow(db, clientKey), readRow(db, dayKey)]);
  if (client && client.locked_until > nowMs) {
    return { status: "locked", retryAfterSeconds: Math.max(1, Math.ceil((client.locked_until - nowMs) / 1000)) };
  }
  if (day && day.failures >= LOGIN_DAILY_CAP) {
    return { status: "capped", retryAfterSeconds: secondsUntilUtcMidnight(nowMs) };
  }
  return { status: "ok", clientFailures: recentFailures(client, nowMs) };
}

export interface FailedLoginResult {
  budgetDenied: boolean;
  locked: boolean;
  failures: number;
  remaining: number;
}

export async function recordFailedLogin(
  db: D1Like | null,
  clientKey: string,
  dayKey: string,
  nowMs: number,
): Promise<FailedLoginResult> {
  const [client, day] = await Promise.all([readRow(db, clientKey), readRow(db, dayKey)]);
  const failures = recentFailures(client, nowMs) + 1;
  const locked = failures >= LOGIN_MAX_FAILURES;
  const remaining = locked ? 0 : LOGIN_MAX_FAILURES - failures;

  if (!db) {
    const store = memory();
    store.set(clientKey, {
      failures,
      locked_until: locked ? nowMs + LOGIN_LOCK_MS : 0,
      updated_at: nowMs,
    });
    store.set(dayKey, {
      failures: Math.min(LOGIN_DAILY_CAP, (day?.failures ?? 0) + 1),
      locked_until: 0,
      updated_at: nowMs,
    });
    return { budgetDenied: false, locked, failures, remaining };
  }

  const budget = await reserveD1WritesBudget(db, 2, { live: false, nowMs });
  if (!budget.allowed) {
    return { budgetDenied: true, locked: false, failures: failures - 1, remaining: 0 };
  }

  const staleBefore = nowMs - LOGIN_LOCK_MS;
  const clientSql = `INSERT INTO login_attempts (key, failures, locked_until, updated_at)
    VALUES (?, 1, 0, ?)
    ON CONFLICT(key) DO UPDATE SET
      failures = CASE
        WHEN login_attempts.locked_until > ? THEN login_attempts.failures
        WHEN login_attempts.updated_at <= ? OR login_attempts.locked_until > 0 THEN 1
        ELSE login_attempts.failures + 1
      END,
      locked_until = CASE
        WHEN login_attempts.locked_until > ? THEN login_attempts.locked_until
        WHEN login_attempts.updated_at <= ? OR login_attempts.locked_until > 0 THEN 0
        WHEN login_attempts.failures + 1 >= ? THEN ?
        ELSE 0
      END,
      updated_at = ?`;
  const daySql = `INSERT INTO login_attempts (key, failures, locked_until, updated_at)
    VALUES (?, 1, 0, ?)
    ON CONFLICT(key) DO UPDATE SET
      failures = CASE WHEN login_attempts.failures < ? THEN login_attempts.failures + 1 ELSE login_attempts.failures END,
      updated_at = excluded.updated_at`;

  await db.batch([
    db.prepare(clientSql).bind(
      clientKey,
      nowMs,
      nowMs,
      staleBefore,
      nowMs,
      staleBefore,
      LOGIN_MAX_FAILURES,
      nowMs + LOGIN_LOCK_MS,
      nowMs,
    ),
    db.prepare(daySql).bind(dayKey, nowMs, LOGIN_DAILY_CAP),
  ]);

  return { budgetDenied: false, locked, failures, remaining };
}

export async function clearClientFailures(db: D1Like | null, clientKey: string, nowMs: number): Promise<void> {
  const row = await readRow(db, clientKey);
  if (!row || (row.failures === 0 && row.locked_until === 0)) return;
  if (!db) {
    memory().delete(clientKey);
    return;
  }
  const budget = await reserveD1WritesBudget(db, 1, { live: false, nowMs });
  if (!budget.allowed) return;
  await db
    .prepare("UPDATE login_attempts SET failures = 0, locked_until = 0, updated_at = ? WHERE key = ?")
    .bind(nowMs, clientKey)
    .run();
}
