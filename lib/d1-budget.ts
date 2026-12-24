import type { D1Like } from "./ledger-store";
import { allocateDailyBudget, catchUpRegularCap, refundDailyBudget, reserveDailyBudget, type DailyBudgetPolicy } from "./daily-budget";

/** Default matches the Cloudflare D1 free daily row-write allowance. */
export const D1_DEFAULT_DAILY_WRITE_LIMIT = 100_000;

export function d1DailyWriteLimit(): number {
  const configured = Number(process.env.D1_DAILY_WRITE_LIMIT);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : D1_DEFAULT_DAILY_WRITE_LIMIT;
}

export function d1WriteBudgetPolicy(): DailyBudgetPolicy {
  return { provider: "d1_writes", planLimit: d1DailyWriteLimit(), regularShare: 0.3, utilization: 0.99 };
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
export async function reserveD1WritesBudget(
  db: D1Like | null,
  rows: number,
  opts: { live: boolean; catchUp?: boolean; nowMs?: number },
): Promise<D1BudgetReservation> {
  if (!db || rows <= 0) {
    const allocation = allocateDailyBudget(d1DailyWriteLimit(), 0.3, 0.99);
    const regularCap = opts.catchUp ? catchUpRegularCap(allocation.regular) : allocation.regular;
    return {
      allowed: true, totalLimit: allocation.total, regularLimit: allocation.regular, liveLimit: allocation.live,
      used: 0, regularUsed: 0, regularCap, available: Math.max(0, regularCap - 1),
    };
  }
  const nowMs = opts.nowMs ?? Date.now();
  const borrowLive = !opts.live && d1LiveReserveReleased(nowMs);
  const reservation = await reserveDailyBudget(db, d1WriteBudgetPolicy(), {
    bucket: opts.live ? "live" : "regular",
    liveActive: opts.live,
    borrowLive,
    catchUp: !opts.live && opts.catchUp === true,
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
  opts: { live: boolean; nowMs?: number },
): Promise<void> {
  if (!db || rows <= 0) return;
  await refundDailyBudget(db, d1WriteBudgetPolicy(), {
    bucket: opts.live ? "live" : "regular",
    cost: Math.floor(rows),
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
    return { ok: true, added: [], detail: "The 70/30 budget columns are already present." };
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
