import type { D1Like } from "./ledger-store";
import { reconcileD1WritesBudget, refundD1WritesBudget, reserveD1WritesBudget, rowsWrittenOf, rowsWrittenSum } from "./d1-budget";
import {
  LOGIN_DAILY_CAP,
  LOGIN_FALLBACK_DAILY_CAP,
  LOGIN_FALLBACK_LOCK_MS,
  LOGIN_FALLBACK_MAX_FAILURES,
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_STRICT_EXTRA_ATTEMPTS,
  secondsUntilUtcMidnight,
} from "./auth";

interface ThrottleRow {
  failures: number;
  locked_until: number;
  updated_at: number;
}

type MemoryThrottle = Map<string, ThrottleRow>;
const memoryKey = "__greenlightLoginThrottle";
const strictKey = "__greenlightLoginStrict";

interface StrictBucket {
  day: string;
  attempts: number;
  locked: Map<string, number>;
}

function memory(): MemoryThrottle {
  const g = globalThis as any;
  if (!g[memoryKey]) g[memoryKey] = new Map<string, ThrottleRow>();
  return g[memoryKey] as MemoryThrottle;
}

function strictBucket(dayKey: string): StrictBucket {
  const g = globalThis as any;
  const current = g[strictKey] as StrictBucket | undefined;
  if (current && current.day === dayKey) return current;
  const next: StrictBucket = { day: dayKey, attempts: 0, locked: new Map<string, number>() };
  g[strictKey] = next;
  return next;
}

export type LoginThrottleState =
  | { status: "ok"; clientFailures: number }
  | { status: "locked"; retryAfterSeconds: number }
  | { status: "capped"; retryAfterSeconds: number };

export type LoginAttemptReservation =
  | { status: "ok"; clientFailures: number; locked: boolean; remaining: number; strict?: boolean }
  | { status: "locked"; retryAfterSeconds: number }
  | { status: "capped"; retryAfterSeconds: number };

let markerSeq = 0;

/** Unique per attempt so the client update can see whether this attempt moved the day counter. */
function attemptMarker(nowMs: number): number {
  const seq = markerSeq++ & 1023;
  const rand = Math.floor(Math.random() * 1024);
  return nowMs * 4096 + ((seq * 1024 + rand) & 4095);
}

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

function recentFailures(row: ThrottleRow | null, nowMs: number, windowMs = LOGIN_LOCK_MS): number {
  if (!row) return 0;
  if (row.locked_until > nowMs) return row.failures;
  if (row.locked_until > 0) return 0;
  return nowMs - row.updated_at < windowMs ? row.failures : 0;
}

function lockedResult(lockedUntil: number, nowMs: number): { status: "locked"; retryAfterSeconds: number } {
  return { status: "locked", retryAfterSeconds: Math.max(1, Math.ceil((lockedUntil - nowMs) / 1000)) };
}

function cappedResult(nowMs: number): { status: "capped"; retryAfterSeconds: number } {
  return { status: "capped", retryAfterSeconds: secondsUntilUtcMidnight(nowMs) };
}

export async function readLoginThrottle(
  db: D1Like | null,
  clientKey: string,
  dayKey: string,
  nowMs: number,
): Promise<LoginThrottleState> {
  const [client, day] = await Promise.all([readRow(db, clientKey), readRow(db, dayKey)]);
  if (client && client.locked_until > nowMs) return lockedResult(client.locked_until, nowMs);
  if (day && day.failures >= LOGIN_DAILY_CAP) return cappedResult(nowMs);
  return { status: "ok", clientFailures: recentFailures(client, nowMs) };
}

/** Single-try lane after the site-wide cap: a client with no recent failures gets one try; a wrong code locks it until UTC midnight. */
function reserveStrictAttempt(
  clientKey: string,
  dayKey: string,
  nowMs: number,
  client: ThrottleRow | null,
): LoginAttemptReservation {
  if (recentFailures(client, nowMs) > 0) return cappedResult(nowMs);
  const bucket = strictBucket(dayKey);
  const lockedUntil = bucket.locked.get(clientKey) ?? 0;
  if (lockedUntil > nowMs) return lockedResult(lockedUntil, nowMs);
  if (bucket.attempts >= LOGIN_STRICT_EXTRA_ATTEMPTS) return cappedResult(nowMs);
  bucket.attempts += 1;
  return { status: "ok", clientFailures: 0, locked: false, remaining: 1, strict: true };
}

export function recordStrictFailure(clientKey: string, dayKey: string, nowMs: number): number {
  const bucket = strictBucket(dayKey);
  const retryAfterSeconds = secondsUntilUtcMidnight(nowMs);
  bucket.locked.set(clientKey, nowMs + retryAfterSeconds * 1000);
  return retryAfterSeconds;
}

function reserveMemoryAttempt(clientKey: string, dayKey: string, nowMs: number): LoginAttemptReservation {
  const store = memory();
  const client = store.get(clientKey) ?? null;
  const day = store.get(dayKey) ?? null;
  if (client && client.locked_until > nowMs) return lockedResult(client.locked_until, nowMs);
  if (day && day.failures >= LOGIN_FALLBACK_DAILY_CAP) return cappedResult(nowMs);
  const failures = recentFailures(client, nowMs, LOGIN_FALLBACK_LOCK_MS) + 1;
  const locked = failures >= LOGIN_FALLBACK_MAX_FAILURES;
  store.set(clientKey, {
    failures,
    locked_until: locked ? nowMs + LOGIN_FALLBACK_LOCK_MS : 0,
    updated_at: nowMs,
  });
  store.set(dayKey, {
    failures: (day?.failures ?? 0) + 1,
    locked_until: 0,
    updated_at: nowMs,
  });
  return {
    status: "ok",
    clientFailures: failures,
    locked,
    remaining: locked ? 0 : LOGIN_FALLBACK_MAX_FAILURES - failures,
  };
}

function statementChanged(result: { meta?: { changes?: number }; results?: unknown[] } | undefined): boolean {
  const changes = result?.meta?.changes;
  if (typeof changes === "number") return changes > 0;
  return (result?.results?.length ?? 0) > 0;
}

/**
 * Count one login attempt atomically before the code is checked.
 * Both limits are enforced in the same transaction: a locked client or a capped
 * UTC day is rejected without writing either counter or touching the write budget.
 */
export async function reserveLoginAttempt(
  db: D1Like | null,
  clientKey: string,
  dayKey: string,
  nowMs: number,
): Promise<LoginAttemptReservation> {
  if (!db) return reserveMemoryAttempt(clientKey, dayKey, nowMs);

  let state: LoginThrottleState;
  try {
    state = await readLoginThrottle(db, clientKey, dayKey, nowMs);
  } catch {
    return reserveMemoryAttempt(clientKey, dayKey, nowMs);
  }
  if (state.status === "locked") return state;
  if (state.status === "capped") {
    // Site-wide cap reached: let a client with no recent failures make one strict try
    // (so strangers cannot lock the owner out); this path never writes to D1.
    let clientRow: ThrottleRow | null = null;
    try {
      clientRow = await readRow(db, clientKey);
    } catch {
      clientRow = null;
    }
    return reserveStrictAttempt(clientKey, dayKey, nowMs, clientRow);
  }

  let budget: { allowed: boolean };
  try {
    budget = await reserveD1WritesBudget(db, 2, { live: false, essential: true, nowMs });
  } catch {
    return reserveMemoryAttempt(clientKey, dayKey, nowMs);
  }
  if (!budget.allowed) return reserveMemoryAttempt(clientKey, dayKey, nowMs);

  const staleBefore = nowMs - LOGIN_LOCK_MS;
  const marker = attemptMarker(nowMs);

  // Day counter runs first so its updated_at marker tells the client statement
  // whether the daily cap let this attempt through.
  const daySql = `INSERT INTO login_attempts (key, failures, locked_until, updated_at)
    SELECT ?, 1, 0, ?
    WHERE NOT EXISTS (SELECT 1 FROM login_attempts WHERE key = ? AND locked_until > ?)
      AND COALESCE((SELECT failures FROM login_attempts WHERE key = ?), 0) < ?
    ON CONFLICT(key) DO UPDATE SET
      failures = login_attempts.failures + 1,
      updated_at = excluded.updated_at
    WHERE login_attempts.failures < ?
      AND NOT EXISTS (SELECT 1 FROM login_attempts WHERE key = ? AND locked_until > ?)
    RETURNING failures`;
  const clientSql = `INSERT INTO login_attempts (key, failures, locked_until, updated_at)
    SELECT ?, 1, CASE WHEN 1 >= ? THEN ? ELSE 0 END, ?
    WHERE NOT EXISTS (SELECT 1 FROM login_attempts WHERE key = ? AND locked_until > ?)
      AND (
        COALESCE((SELECT failures FROM login_attempts WHERE key = ?), 0) < ?
        OR COALESCE((SELECT updated_at FROM login_attempts WHERE key = ?), -1) = ?
      )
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
      updated_at = excluded.updated_at
    WHERE login_attempts.locked_until <= ?
      AND (
        COALESCE((SELECT failures FROM login_attempts WHERE key = ?), 0) < ?
        OR COALESCE((SELECT updated_at FROM login_attempts WHERE key = ?), -1) = ?
      )
    RETURNING failures, locked_until`;

  let results: Awaited<ReturnType<D1Like["batch"]>>;
  try {
    results = await db.batch([
      db.prepare(daySql).bind(
        dayKey, marker,
        clientKey, nowMs,
        dayKey, LOGIN_DAILY_CAP,
        LOGIN_DAILY_CAP,
        clientKey, nowMs,
      ),
      db.prepare(clientSql).bind(
        clientKey, LOGIN_MAX_FAILURES, nowMs + LOGIN_LOCK_MS, nowMs,
        clientKey, nowMs,
        dayKey, LOGIN_DAILY_CAP,
        dayKey, marker,
        nowMs,
        staleBefore,
        nowMs,
        staleBefore,
        LOGIN_MAX_FAILURES, nowMs + LOGIN_LOCK_MS,
        nowMs,
        dayKey, LOGIN_DAILY_CAP,
        dayKey, marker,
      ),
    ]);
  } catch {
    await refundD1WritesBudget(db, 2, { live: false, essential: true, nowMs }).catch(() => {});
    return reserveMemoryAttempt(clientKey, dayKey, nowMs);
  }

  const dayRow = results?.[0]?.results?.[0] as { failures?: number } | undefined;
  const clientRow = results?.[1]?.results?.[0] as { failures?: number; locked_until?: number } | undefined;
  const counted = statementChanged(results?.[0]) && statementChanged(results?.[1]);
  if (counted) {
    await reconcileD1WritesBudget(db, { reserved: 2, actual: rowsWrittenSum(results), live: false, essential: true, nowMs }).catch(() => {});
  }
  if (!counted || !dayRow || !clientRow) {
    await refundD1WritesBudget(db, 2, { live: false, essential: true, nowMs }).catch(() => {});
    let after: LoginThrottleState;
    try {
      after = await readLoginThrottle(db, clientKey, dayKey, nowMs);
    } catch {
      return reserveMemoryAttempt(clientKey, dayKey, nowMs);
    }
    if (after.status === "capped") {
      let row: ThrottleRow | null = null;
      try {
        row = await readRow(db, clientKey);
      } catch {
        row = null;
      }
      return reserveStrictAttempt(clientKey, dayKey, nowMs, row);
    }
    if (after.status !== "ok") return after;
    return { status: "locked", retryAfterSeconds: 1 };
  }

  const failures = Number(clientRow.failures ?? 0);
  const locked = failures >= LOGIN_MAX_FAILURES || Number(clientRow.locked_until ?? 0) > nowMs;
  return {
    status: "ok",
    clientFailures: failures,
    locked,
    remaining: locked ? 0 : Math.max(0, LOGIN_MAX_FAILURES - failures),
  };
}

export async function clearClientFailures(db: D1Like | null, clientKey: string, nowMs: number): Promise<void> {
  const row = await readRow(db, clientKey);
  if (!row || (row.failures === 0 && row.locked_until === 0)) return;
  if (!db) {
    memory().delete(clientKey);
    return;
  }
  const budget = await reserveD1WritesBudget(db, 1, { live: false, essential: true, nowMs });
  if (!budget.allowed) return;
  const res = await db
    .prepare("UPDATE login_attempts SET failures = 0, locked_until = 0, updated_at = ? WHERE key = ?")
    .bind(nowMs, clientKey)
    .run();
  await reconcileD1WritesBudget(db, { reserved: 1, actual: rowsWrittenOf(res, 1), live: false, essential: true, nowMs }).catch(() => {});
}
