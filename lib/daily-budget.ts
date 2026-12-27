import type { D1Like } from "./ledger-store";

export type BudgetBucket = "regular" | "live" | "reserve" | "essential";

export interface DailyBudgetPolicy {
  /** Counter namespace in provider_quota, e.g. "propline" or "d1_writes". */
  provider: string;
  /** The provider's advertised daily limit before the safety margin. */
  planLimit: number;
  /** Fraction kept for regular use; the rest is the live reserve. */
  regularShare?: number;
  /** Exact daily live reserve; overrides regularShare when set. */
  liveLimit?: number;
  /** Fraction of planLimit we are willing to spend at all. */
  utilization?: number;
}

export interface DailyBudgetAllocation {
  planLimit: number;
  total: number;
  regular: number;
  live: number;
}

export interface DailyBudgetReservation {
  allowed: boolean;
  used: number;
  regularUsed: number;
  liveUsed: number;
  totalLimit: number;
  regularLimit: number;
  liveLimit: number;
  shared: boolean;
  reason?: "exhausted" | "regular_pace" | "live_reserve" | "live_inactive" | "migration_missing";
}

const DAY_MS = 86_400_000;

interface ProcessBudget {
  day: string;
  used: number;
  regularUsed: number;
  liveUsed: number;
}

const processBudgets = new Map<string, ProcessBudget>();
const warnedThresholds = new Set<string>();

export const BUDGET_WARN_FRACTION = 0.7;

export function budgetWarningLevel(used: number, limit: number): "ok" | "warning" | "critical" {
  if (limit <= 0) return "ok";
  if (used >= limit) return "critical";
  return used >= limit * BUDGET_WARN_FRACTION ? "warning" : "ok";
}

export function warnBudgetUse(provider: string, day: string, used: number, limit: number): void {
  const level = budgetWarningLevel(used, limit);
  if (level === "ok") return;
  const key = `${provider}:${day}:${level}`;
  if (warnedThresholds.has(key)) return;
  warnedThresholds.add(key);
  console.warn(`${provider} daily budget: ${used}/${limit} (${level})`);
}

/** Test hook for the in-memory budget used when D1 is absent. */
export function resetProcessDailyBudgets(): void {
  processBudgets.clear();
  warnedThresholds.clear();
}

export function allocateDailyBudget(
  planLimit: number,
  regularShare = 0.5,
  utilization = 0.99,
  liveLimit?: number,
): DailyBudgetAllocation {
  const safePlan = Math.max(0, Math.floor(planLimit));
  const safeShare = Math.min(1, Math.max(0, regularShare));
  const safeUse = Math.min(1, Math.max(0, utilization));
  const total = Math.floor(safePlan * safeUse);
  const exactLive = liveLimit === undefined ? null : Math.min(total, Math.max(0, Math.floor(liveLimit)));
  const live = exactLive ?? total - Math.floor(total * safeShare);
  return { planLimit: safePlan, total, regular: total - live, live };
}

function utcDay(nowMs: number): { day: string; elapsed: number } {
  const d = new Date(nowMs);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return {
    day: new Date(nowMs).toISOString().slice(0, 10),
    elapsed: Math.min(DAY_MS, Math.max(0, nowMs - start)),
  };
}

/** Regular budget accrued so far today, so the daytime half is spent across the whole day. */
export function regularAllowanceAt(regularLimit: number, nowMs: number): number {
  const { elapsed } = utcDay(nowMs);
  return Math.min(regularLimit, Math.ceil((regularLimit * elapsed) / DAY_MS));
}

/** Backlog catch-up may use at most this share of the regular bucket, leaving room for new writes. */
export const CATCH_UP_REGULAR_SHARE = 0.7;

export function catchUpRegularCap(regularLimit: number): number {
  return Math.floor(Math.max(0, regularLimit) * CATCH_UP_REGULAR_SHARE);
}

function resultFrom(
  allowed: boolean,
  allocation: DailyBudgetAllocation,
  used: number,
  regularUsed: number,
  liveUsed: number,
  shared: boolean,
  reason?: DailyBudgetReservation["reason"],
): DailyBudgetReservation {
  return {
    allowed,
    used,
    regularUsed,
    liveUsed,
    totalLimit: allocation.total,
    regularLimit: allocation.regular,
    liveLimit: allocation.live,
    shared,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Atomically reserve `cost` units from one bucket. Regular spending is paced
 * linearly across the UTC day unless `borrowLive` releases unused live capacity.
 * Live spending requires `liveActive` and never borrows from regular.
 */
export async function reserveDailyBudget(
  db: D1Like | null,
  policy: DailyBudgetPolicy,
  opts: { bucket: BudgetBucket; liveActive?: boolean; borrowLive?: boolean; catchUp?: boolean; cost?: number; nowMs?: number },
): Promise<DailyBudgetReservation> {
  const nowMs = opts.nowMs ?? Date.now();
  const cost = Math.max(1, Math.floor(opts.cost ?? 1));
  const allocation = allocateDailyBudget(policy.planLimit, policy.regularShare, policy.utilization, policy.liveLimit);
  const { day } = utcDay(nowMs);
  const bucket = opts.bucket;
  if (bucket === "live" && !opts.liveActive) {
    return resultFrom(false, allocation, 0, 0, 0, false, "live_inactive");
  }
  // Regular, live and reserve (settlement/archive) work share the non-essential cap.
  // Only essential writes (settings and login) may use the margin held for them and
  // board snapshots, up to the full plan limit.
  const planCap = Math.floor(policy.planLimit);
  const totalCap = bucket === "essential" ? planCap : allocation.total;
  const regularCap = bucket === "live" || bucket === "reserve" || bucket === "essential"
    ? totalCap
    : opts.borrowLive
      ? allocation.total
      : opts.catchUp
        ? catchUpRegularCap(allocation.regular)
        : Math.min(allocation.regular, regularAllowanceAt(allocation.regular, nowMs));
  const bucketCap = bucket === "live" ? allocation.live : bucket === "regular" ? regularCap : totalCap;
  if (cost > totalCap || cost > bucketCap) {
    const reason = bucket === "live" ? "live_reserve" : bucket === "regular" ? "regular_pace" : "exhausted";
    return resultFrom(false, allocation, 0, 0, 0, false, reason);
  }

  const regularCost = bucket === "regular" ? cost : 0;
  const liveCost = bucket === "live" ? cost : 0;
  const dbRegularCap = bucket === "regular" ? regularCap : totalCap;
  const dbLiveCap = bucket === "live" ? allocation.live : totalCap;
  if (db) {
    try {
      const res = await db
        .prepare(
          `INSERT INTO provider_quota
             (provider, day, used, regular_used, live_used, live_until, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(provider, day) DO UPDATE SET
             used = provider_quota.used + excluded.used,
             regular_used = provider_quota.regular_used + excluded.regular_used,
             live_used = provider_quota.live_used + excluded.live_used,
             updated_at = excluded.updated_at
           WHERE provider_quota.used + excluded.used <= ?
             AND provider_quota.regular_used + excluded.regular_used <= ?
             AND provider_quota.live_used + excluded.live_used <= ?
           RETURNING used, regular_used, live_used`,
        )
        .bind(
          policy.provider, day, cost, regularCost, liveCost, new Date(nowMs).toISOString(),
          totalCap, dbRegularCap, dbLiveCap,
        )
        .all();
      const row = res.results?.[0] as { used?: number; regular_used?: number; live_used?: number } | undefined;
      if (row && typeof row.used === "number") {
        warnBudgetUse(policy.provider, day, row.used, allocation.total);
        return resultFrom(true, allocation, row.used, Number(row.regular_used ?? 0), Number(row.live_used ?? 0), true);
      }
      const cur = (await db
        .prepare(`SELECT used, regular_used, live_used FROM provider_quota WHERE provider = ? AND day = ?`)
        .bind(policy.provider, day)
        .first()) as { used?: number; regular_used?: number; live_used?: number } | null;
      if (cur && typeof cur.used === "number") {
        const used = cur.used;
        const regularUsed = Number(cur.regular_used ?? 0);
        const liveUsed = Number(cur.live_used ?? 0);
        const reason =
          used + cost > totalCap
            ? "exhausted"
            : bucket === "live"
              ? "live_reserve"
              : bucket === "regular"
                ? "regular_pace"
                : "exhausted";
        return resultFrom(false, allocation, used, regularUsed, liveUsed, true, reason);
      }
      // A shared database that cannot confirm the reservation must not silently
      // fall back to per-worker counters: those do not share state and can overspend.
      return resultFrom(false, allocation, 0, 0, 0, true, "migration_missing");
    } catch {
      return resultFrom(false, allocation, 0, 0, 0, true, "migration_missing");
    }
  }

  const key = `${policy.provider}:${day}`;
  let cur = processBudgets.get(key);
  if (!cur) {
    cur = { day, used: 0, regularUsed: 0, liveUsed: 0 };
    processBudgets.set(key, cur);
  }
  const deniedReason =
    cur.used + cost > totalCap
      ? "exhausted"
      : bucket === "live" && cur.liveUsed + cost > allocation.live
        ? "live_reserve"
        : bucket === "regular" && cur.regularUsed + cost > regularCap
          ? "regular_pace"
          : null;
  if (deniedReason) return resultFrom(false, allocation, cur.used, cur.regularUsed, cur.liveUsed, false, deniedReason);
  cur.used += cost;
  if (bucket === "live") cur.liveUsed += cost;
  else if (bucket === "regular") cur.regularUsed += cost;
  warnBudgetUse(policy.provider, day, cur.used, allocation.total);
  return resultFrom(true, allocation, cur.used, cur.regularUsed, cur.liveUsed, false);
}

/**
 * Reconcile a reservation with the rows actually written (`meta.rows_written`).
 * A shortfall is refunded; an overrun is charged so the daily counter stays real.
 */
export async function reconcileDailyBudget(
  db: D1Like | null,
  policy: DailyBudgetPolicy,
  opts: { bucket: BudgetBucket; reserved: number; actual: number; nowMs?: number },
): Promise<void> {
  const reserved = Math.max(0, Math.floor(opts.reserved));
  const actual = Math.max(0, Math.floor(opts.actual));
  const delta = actual - reserved;
  if (!delta) return;
  if (delta < 0) {
    await refundDailyBudget(db, policy, { bucket: opts.bucket, cost: -delta, nowMs: opts.nowMs });
    return;
  }
  const nowMs = opts.nowMs ?? Date.now();
  const { day } = utcDay(nowMs);
  const regularDelta = opts.bucket === "regular" ? delta : 0;
  const liveDelta = opts.bucket === "live" ? delta : 0;
  if (db) {
    try {
      const res = await db
        .prepare(
          `UPDATE provider_quota SET
             used = used + ?,
             regular_used = regular_used + ?,
             live_used = live_used + ?,
             updated_at = ?
           WHERE provider = ? AND day = ?`,
        )
        .bind(delta, regularDelta, liveDelta, new Date(nowMs).toISOString(), policy.provider, day)
        .run();
      if (res?.success !== false) return;
    } catch {
      // In-memory fallback below.
    }
  }
  const cur = processBudgets.get(`${policy.provider}:${day}`);
  if (!cur) return;
  cur.used += delta;
  cur.regularUsed += regularDelta;
  cur.liveUsed += liveDelta;
}

/** Return unused reserved units after an operation wrote fewer rows than planned. */
export async function refundDailyBudget(
  db: D1Like | null,
  policy: DailyBudgetPolicy,
  opts: { bucket: BudgetBucket; cost: number; nowMs?: number },
): Promise<void> {
  const cost = Math.max(0, Math.floor(opts.cost));
  if (!cost) return;
  const nowMs = opts.nowMs ?? Date.now();
  const { day } = utcDay(nowMs);
  const regularCost = opts.bucket === "regular" ? cost : 0;
  const liveCost = opts.bucket === "live" ? cost : 0;
  // Reserve spending only adjusts the shared total; regular/live counters stay intact.
  if (db) {
    try {
      const res = await db
        .prepare(
          `UPDATE provider_quota SET
             used = MAX(0, used - ?),
             regular_used = MAX(0, regular_used - ?),
             live_used = MAX(0, live_used - ?),
             updated_at = ?
           WHERE provider = ? AND day = ?`,
        )
        .bind(cost, regularCost, liveCost, new Date(nowMs).toISOString(), policy.provider, day)
        .run();
      if (res?.success !== false) return;
    } catch {
      // No shared counter to refund; the in-memory budget is not used for migrated D1.
    }
  }
  const cur = processBudgets.get(`${policy.provider}:${day}`);
  if (!cur) return;
  cur.used = Math.max(0, cur.used - cost);
  cur.regularUsed = Math.max(0, cur.regularUsed - regularCost);
  cur.liveUsed = Math.max(0, cur.liveUsed - liveCost);
}
