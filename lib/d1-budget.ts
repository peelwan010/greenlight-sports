import type { D1Like, D1Result } from "./ledger-store";
import { allocateDailyBudget, catchUpRegularCap, reconcileDailyBudget, refundDailyBudget, reserveDailyBudget, type BudgetBucket, type DailyBudgetPolicy } from "./daily-budget";

/** Rows written by one statement as reported by D1; falls back to changes for older runtimes. */
export function rowsWrittenOf(result: Partial<D1Result> | null | undefined, fallback = 0): number {
  const meta = result?.meta as { rows_written?: unknown; changes?: unknown } | undefined;
  const written = meta?.rows_written;
  if (typeof written === "number" && Number.isFinite(written)) return Math.max(0, Math.floor(written));
  const changes = meta?.changes;
  if (typeof changes === "number" && Number.isFinite(changes)) return Math.max(0, Math.floor(changes));
  return fallback;
}

export function rowsWrittenSum(results: Array<Partial<D1Result> | null | undefined> | null | undefined): number {
  return (results ?? []).reduce((acc, r) => acc + rowsWrittenOf(r), 0);
}

/** Conservative D1 row-write estimate per prediction insert/update before actuals are known. */
export const PREDICTION_WRITE_ESTIMATE = 9;
export const OVERVIEW_PICK_WRITE_ESTIMATE = 5;
export const LIVE_PREDICTION_WRITE_ESTIMATE = 4;

/** Default matches the Cloudflare D1 free daily row-write allowance. */
export const D1_DEFAULT_DAILY_WRITE_LIMIT = 100_000;

export function d1DailyWriteLimit(): number {
  const configured = Number(process.env.D1_DAILY_WRITE_LIMIT);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : D1_DEFAULT_DAILY_WRITE_LIMIT;
}

export const D1_DAILY_UTILIZATION = 0.85;
export const D1_LIVE_SHARE = 0.7;
export const D1_REGULAR_SHARE = 1 - D1_LIVE_SHARE;
export const D1_HISTORY_DAYS = 7;
export const D1_LIVE_FLOOR = 10_000;
export const D1_LIVE_CUSHION = 1.25;

export function d1AdaptiveLiveLimit(totalLimit: number, peakLiveUsed: number): number {
  const cap = Math.floor(totalLimit * D1_LIVE_SHARE + 1e-6);
  const floor = Math.min(D1_LIVE_FLOOR, cap);
  const peak = Number.isFinite(peakLiveUsed) && peakLiveUsed > 0 ? peakLiveUsed : 0;
  return Math.min(cap, Math.max(floor, Math.ceil(peak * D1_LIVE_CUSHION)));
}

export function d1WriteBudgetPolicy(liveLimit?: number): DailyBudgetPolicy {
  const planLimit = d1DailyWriteLimit();
  const total = Math.floor(planLimit * D1_DAILY_UTILIZATION);
  const live = liveLimit === undefined ? Math.floor(total * D1_LIVE_SHARE + 1e-6) : Math.min(total, Math.max(0, Math.floor(liveLimit)));
  return { provider: "d1_writes", planLimit, regularShare: total > 0 ? (total - live) / total : D1_REGULAR_SHARE, liveLimit: live, utilization: D1_DAILY_UTILIZATION };
}

export async function resolveD1WriteBudgetPolicy(db: D1Like | null, nowMs: number = Date.now()): Promise<DailyBudgetPolicy> {
  const total = Math.floor(d1DailyWriteLimit() * D1_DAILY_UTILIZATION);
  const defaultLive = Math.floor(total * D1_LIVE_SHARE + 1e-6);
  if (!db) return d1WriteBudgetPolicy(defaultLive);
  const endDay = new Date(nowMs).toISOString().slice(0, 10);
  const startDay = new Date(nowMs - D1_HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  try {
    const row = await db.prepare(
      `SELECT COALESCE(MAX(live_used), 0) AS peak FROM provider_quota
       WHERE provider = 'd1_writes' AND day >= ? AND day < ?`,
    ).bind(startDay, endDay).first<{ peak?: number }>();
    const peak = Number(row?.peak ?? 0);
    return d1WriteBudgetPolicy(peak > 0 ? Math.max(defaultLive, d1AdaptiveLiveLimit(total, peak)) : defaultLive);
  } catch {
    return d1WriteBudgetPolicy();
  }
}

/** After 23:00 UTC regular work may use whatever the live reserve did not spend. */
export function d1LiveReserveReleased(nowMs: number): boolean {
  return new Date(nowMs).getUTCHours() >= 23;
}

export interface D1BudgetReservation {
  allowed: boolean;
  totalLimit: number;
  regularLimit: number;
  liveLimit: number;
  used: number;
  regularUsed: number;
  regularCap: number;
  available: number;
  reason?: "exhausted" | "regular_pace" | "live_reserve" | "live_inactive" | "migration_missing";
}

/**
 * Reserve rows (plus one row for the budget update itself) before writing.
 * Call refundD1WritesBudget with the rows the write did not actually change.
 */
export function d1WriteBucket(opts: { live: boolean; reserve?: boolean; essential?: boolean }): BudgetBucket {
  if (opts.essential) return "essential";
  if (opts.reserve) return "reserve";
  return opts.live ? "live" : "regular";
}

export async function reserveD1WritesBudget(
  db: D1Like | null,
  rows: number,
  opts: { live: boolean; reserve?: boolean; essential?: boolean; catchUp?: boolean; nowMs?: number },
): Promise<D1BudgetReservation> {
  if (!db || rows <= 0) {
    const policyAllocation = allocateDailyBudget(d1DailyWriteLimit(), D1_REGULAR_SHARE, D1_DAILY_UTILIZATION);
    const regularCap = opts.catchUp ? catchUpRegularCap(policyAllocation.regular) : policyAllocation.regular;
    return {
      allowed: true, totalLimit: policyAllocation.total, regularLimit: policyAllocation.regular, liveLimit: policyAllocation.live,
      used: 0, regularUsed: 0, regularCap, available: Math.max(0, regularCap - 1),
    };
  }
  const nowMs = opts.nowMs ?? Date.now();
  const nonEssential = !opts.essential && !opts.reserve;
  const borrowLive = !opts.live && nonEssential && d1LiveReserveReleased(nowMs);
  const policy = await resolveD1WriteBudgetPolicy(db, nowMs);
  const reservation = await reserveDailyBudget(db, policy, {
    bucket: d1WriteBucket(opts),
    liveActive: opts.live,
    borrowLive,
    catchUp: !opts.live && nonEssential && opts.catchUp === true,
    cost: Math.floor(rows) + 1,
    nowMs,
  });
  const regularCap = borrowLive
    ? reservation.totalLimit
    : opts.catchUp
      ? catchUpRegularCap(reservation.regularLimit)
      : reservation.regularLimit;
  const available = opts.live ? 0 : Math.max(0, regularCap - reservation.regularUsed - 1);
  return {
    allowed: reservation.allowed,
    totalLimit: reservation.totalLimit,
    regularLimit: reservation.regularLimit,
    liveLimit: reservation.liveLimit,
    used: reservation.used,
    regularUsed: reservation.regularUsed,
    regularCap,
    available,
    ...(reservation.reason ? { reason: reservation.reason } : {}),
  };
}

export async function refundD1WritesBudget(
  db: D1Like | null,
  rows: number,
  opts: { live: boolean; reserve?: boolean; essential?: boolean; nowMs?: number },
): Promise<void> {
  if (!db || rows <= 0) return;
  await refundDailyBudget(db, d1WriteBudgetPolicy(), {
    bucket: d1WriteBucket(opts),
    cost: Math.floor(rows),
    nowMs: opts.nowMs,
  });
}

/**
 * Replace a conservative reservation with the real rows D1 reported writing
 * (`meta.rows_written`). Shortfalls are refunded and overruns are charged.
 */
export async function reconcileD1WritesBudget(
  db: D1Like | null,
  opts: { reserved: number; actual: number; live: boolean; reserve?: boolean; essential?: boolean; nowMs?: number },
): Promise<void> {
  if (!db || (opts.reserved <= 0 && opts.actual <= 0)) return;
  const policy = await resolveD1WriteBudgetPolicy(db, opts.nowMs ?? Date.now());
  await reconcileDailyBudget(db, policy, {
    bucket: d1WriteBucket(opts),
    reserved: opts.reserved,
    actual: opts.actual,
    nowMs: opts.nowMs,
  });
}

const BUDGET_COLUMNS = ["regular_used", "live_used", "live_until"] as const;

export type BudgetMigrationState = "ready" | "missing_table" | "missing_columns" | "unknown";

export async function budgetMigrationState(db: D1Like | null): Promise<BudgetMigrationState> {
  if (!db) return "missing_table";
  try {
    const rows = (await db.prepare("PRAGMA table_info(provider_quota)").all()).results ?? [];
    if (rows.length === 0) return "missing_table";
    const names = new Set(rows.map((r) => String((r as { name?: unknown }).name ?? "")));
    return BUDGET_COLUMNS.every((c) => names.has(c)) ? "ready" : "missing_columns";
  } catch {
    return "unknown";
  }
}

export async function applyD1BudgetMigration(db: D1Like | null): Promise<{ ok: boolean; added: string[]; detail: string }> {
  if (!db) return { ok: false, added: [], detail: "No shared database is bound in this environment." };
  const state = await budgetMigrationState(db);
  if (state === "ready") {
    await recordBudgetMigration(db);
    return { ok: true, added: [], detail: "The daily budget split columns are already present." };
  }
  if (state !== "missing_columns") {
    return {
      ok: false,
      added: [],
      detail: state === "missing_table" ? "provider_quota does not exist yet; deploy migration 0009 first." : "Could not read the provider_quota schema.",
    };
  }
  const rows = (await db.prepare("PRAGMA table_info(provider_quota)").all()).results ?? [];
  const names = new Set(rows.map((r) => String((r as { name?: unknown }).name ?? "")));
  const added: string[] = [];
  for (const column of BUDGET_COLUMNS) {
    if (names.has(column)) continue;
    try {
      await db.prepare(`ALTER TABLE provider_quota ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`).run();
      added.push(column);
    } catch (e) {
      return { ok: false, added, detail: `Could not add ${column}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  await db.prepare("UPDATE provider_quota SET regular_used = used WHERE regular_used = 0 AND live_used = 0").run();
  await recordBudgetMigration(db);
  return { ok: true, added, detail: `Added ${added.join(", ") || "no"} columns and moved existing daily usage to the regular bucket.` };
}

const BUDGET_MIGRATION_NAME = "0014_daily_budget_buckets.sql";

/** Record the budget migration so a later Wrangler deploy does not try to re-apply it. */
async function recordBudgetMigration(db: D1Like): Promise<void> {
  try {
    await db.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)").bind(BUDGET_MIGRATION_NAME).run();
  } catch {
    // Older test databases have no d1_migrations table; the columns are what matter.
  }
}
