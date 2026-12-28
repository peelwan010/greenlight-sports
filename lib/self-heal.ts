import type { D1Like } from "./ledger-store";
import { DAILY_REQUEST_GUARD, lastOddsAttempt, proplineApiKey, verifyProplineKey, type ProplineKeyCheck } from "./propline";
import { fallbackProviderStatus } from "./odds-fallback";
import { applyD1BudgetMigration, budgetMigrationState } from "./d1-budget";
import { getResolvedSportSettings, saveSportSetting, type SwitchableSport } from "./sport-settings";
import { settleDuePredictions } from "./ledger-settle";
import { settleOverviewPicks } from "./overview-picks";
import { settleLivePredictions } from "./live-validation";
import { runLearning } from "./learn";

export type BoardSport = "football" | "basketball" | "mlb" | "tennis" | "live";

export const BOARD_SPORTS: { key: BoardSport; label: string; action: string; fixLabel: string }[] = [
  { key: "football", label: "Football", action: "refresh:football", fixLabel: "Refresh football" },
  { key: "basketball", label: "Basketball", action: "refresh:basketball", fixLabel: "Refresh basketball" },
  { key: "mlb", label: "MLB", action: "refresh:mlb", fixLabel: "Refresh MLB" },
  { key: "tennis", label: "Tennis", action: "refresh:tennis", fixLabel: "Refresh tennis" },
  { key: "live", label: "Live feed", action: "refresh:live", fixLabel: "Refresh live feed" },
];

export type HealAction =
  | "settle"
  | "learn"
  | "clear-quota"
  | "apply-budget-migration"
  | `sport:${SwitchableSport}`
  | `refresh:${BoardSport}`;

const SWITCHABLE = ["nba", "mlb", "tennis"] as const;
const BOARD_KEYS = ["football", "basketball", "mlb", "tennis", "live"] as const;

export function isHealAction(value: unknown): value is HealAction {
  if (typeof value !== "string") return false;
  if (value === "settle" || value === "learn" || value === "clear-quota" || value === "apply-budget-migration") return true;
  if (value.startsWith("sport:")) return (SWITCHABLE as readonly string[]).includes(value.slice(6));
  if (value.startsWith("refresh:")) return (BOARD_KEYS as readonly string[]).includes(value.slice(8));
  return false;
}

export type HealthStatus = "ok" | "info" | "warn" | "error";

export interface HealthCheck {
  id: string;
  status: HealthStatus;
  title: string;
  detail: string;
  action?: HealAction;
  fixLabel?: string;
}

export interface HealthSummary {
  ok: number;
  info: number;
  warn: number;
  error: number;
  fixable: number;
}

export interface HealthReport {
  checkedAt: string;
  storage: "d1" | "memory";
  summary: HealthSummary;
  checks: HealthCheck[];
}

export interface HealResult {
  ok: boolean;
  action: HealAction;
  title: string;
  detail: string;
  remaining?: number;
}

const SETTLE_GRACE_MS = 2 * 60 * 60 * 1000;
const LIVE_GRACE_MS = 90 * 60 * 1000;
export const MIN_LEARNING_ROWS = 60;

const REQUIRED_TABLES = [
  "predictions",
  "actual_bets",
  "sport_settings",
  "live_predictions",
  "overview_picks",
  "model_settings",
  "model_experiments",
  "provider_quota",
];

async function scalar(db: D1Like | null, sql: string, ...args: unknown[]): Promise<number | null> {
  if (!db) return null;
  try {
    const row = (await db.prepare(sql).bind(...args).first()) as Record<string, unknown> | null;
    if (!row) return null;
    const raw = Object.values(row)[0];
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function scalarText(db: D1Like | null, sql: string, ...args: unknown[]): Promise<string | null> {
  if (!db) return null;
  try {
    const row = (await db.prepare(sql).bind(...args).first()) as Record<string, unknown> | null;
    if (!row) return null;
    const raw = Object.values(row)[0];
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

function summarize(checks: HealthCheck[]): HealthSummary {
  const summary: HealthSummary = { ok: 0, info: 0, warn: 0, error: 0, fixable: 0 };
  for (const c of checks) {
    summary[c.status] += 1;
    if (c.action) summary.fixable += 1;
  }
  return summary;
}

function tableCheck(rows: unknown[]): HealthCheck {
  const present = new Set(
    rows
      .map((r) => (r && typeof r === "object" ? String((r as { name?: unknown }).name ?? "") : ""))
      .filter(Boolean),
  );
  const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
  if (missing.length > 0) {
    return {
      id: "database-tables",
      status: "error",
      title: `${missing.length} database table${missing.length === 1 ? "" : "s"} missing`,
      detail: `Missing: ${missing.join(", ")}. Migrations run automatically on the next deploy — deploy once to create them.`,
    };
  }
  return {
    id: "database-tables",
    status: "ok",
    title: "Database ready",
    detail: `All ${REQUIRED_TABLES.length} tables respond.`,
  };
}

export async function diagnoseHealth(db: D1Like | null, now = new Date()): Promise<HealthReport> {
  const checks: HealthCheck[] = [];
  const cutoff = new Date(now.getTime() - SETTLE_GRACE_MS).toISOString();
  const liveCutoff = new Date(now.getTime() - LIVE_GRACE_MS).toISOString();
  const today = now.toISOString().slice(0, 10);

  let dbChecked = false;
  if (!db) {
    checks.push({
      id: "storage",
      status: "info",
      title: "Shared database not bound here",
      detail: "This environment uses the in-memory ledger. Production binds D1, so settlement and learning checks run there.",
    });
  } else {
    let tables: unknown[] | null = null;
    try {
      const res = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      tables = res.results ?? [];
    } catch {
      tables = null;
    }
    if (tables === null) {
      checks.push({
        id: "database-tables",
        status: "error",
        title: "Database is not answering",
        detail: "The shared database rejected a basic query. Nothing can be repaired from here; check the Cloudflare D1 binding.",
      });
    } else {
      const tc = tableCheck(tables);
      checks.push(tc);
      dbChecked = tc.status === "ok";
    }
  }

  if (dbChecked && db) {
    const migration = await budgetMigrationState(db);
    if (migration === "missing_columns" || migration === "missing_table") {
      checks.push({
        id: "budget-migration",
        status: "error",
        title: "Daily budget split is not active",
        detail:
          migration === "missing_columns"
            ? "provider_quota lacks the 70/30 bucket columns, so budget-guarded writes are refused instead of risking an overrun."
            : "provider_quota is missing, so the API split, write budget and settlement cannot record anything.",
        ...(migration === "missing_columns" ? { action: "apply-budget-migration" as const, fixLabel: "Apply budget migration" } : {}),
      });
    } else if (migration === "unknown") {
      checks.push({
        id: "budget-migration",
        status: "warn",
        title: "Daily budget schema could not be checked",
        detail: "The provider_quota schema query failed; retry before relying on the daily split.",
      });
    }
    const pending = await scalar(db, "SELECT COUNT(*) AS n FROM predictions WHERE settled_at IS NULL AND match_date < ?", cutoff);
    if (pending === null) {
      checks.push({ id: "pending-settlements", status: "warn", title: "Could not read pending predictions", detail: "The settlement check query failed; try again or check the predictions table.", action: "settle", fixLabel: "Settle now" });
    } else if (pending > 0) {
      checks.push({
        id: "pending-settlements",
        status: pending > 100 ? "error" : "warn",
        title: `${pending} prediction${pending === 1 ? "" : "s"} waiting to be settled`,
        detail: "Finished games from more than two hours ago still have no result. Until they settle, accuracy, Brier scores and learning all miss them.",
        action: "settle",
        fixLabel: "Settle now",
      });
    } else {
      checks.push({ id: "pending-settlements", status: "ok", title: "Settlements are current", detail: "No finished prediction is waiting to be graded." });
    }

    const livePending = await scalar(db, "SELECT COUNT(*) AS n FROM live_predictions WHERE settled_at IS NULL AND first_seen_at < ?", liveCutoff);
    if (livePending !== null && livePending > 0) {
      checks.push({
        id: "live-settlements",
        status: "warn",
        title: `${livePending} live snapshot${livePending === 1 ? "" : "s"} waiting to be graded`,
        detail: "In-play MLB or tennis snapshots are older than 90 minutes and still have no outcome.",
        action: "settle",
        fixLabel: "Settle now",
      });
    } else if (livePending !== null) {
      checks.push({ id: "live-settlements", status: "ok", title: "Live snapshots are graded", detail: "No stale live snapshot is waiting." });
    }

    const pendingOverview = await scalar(db, "SELECT COUNT(*) AS n FROM overview_picks WHERE settled_at IS NULL AND match_date < ?", cutoff);
    if (pendingOverview !== null && pendingOverview > 0) {
      checks.push({
        id: "overview-picks",
        status: "warn",
        title: `${pendingOverview} published pick${pendingOverview === 1 ? "" : "s"} waiting to be settled`,
        detail: "Overview recommendations past kickoff have no result yet, so the public record understates accuracy.",
        action: "settle",
        fixLabel: "Settle now",
      });
    } else if (pendingOverview !== null) {
      checks.push({ id: "overview-picks", status: "ok", title: "Overview picks are settled", detail: "Every published pick with a final score has its result." });
    }

    const settledCount = await scalar(db, "SELECT COUNT(*) AS n FROM predictions WHERE settled_at IS NOT NULL");
    const lastSettled = await scalarText(db, "SELECT MAX(settled_at) AS last FROM predictions WHERE settled_at IS NOT NULL");
    const lastExperiment = await scalarText(db, "SELECT MAX(created_at) AS last FROM model_experiments");
    if (settledCount !== null && settledCount < MIN_LEARNING_ROWS) {
      checks.push({
        id: "learning",
        status: "info",
        title: "Not enough settled results to learn yet",
        detail: `${settledCount} of ${MIN_LEARNING_ROWS} settled predictions needed before thresholds can be refitted.`,
      });
    } else if (settledCount !== null && lastSettled && (!lastExperiment || lastSettled > lastExperiment)) {
      checks.push({
        id: "learning",
        status: "warn",
        title: "Learning is behind the latest results",
        detail: `${settledCount} settled predictions; the newest result (${lastSettled.slice(0, 16).replace("T", " ")} UTC) is newer than the last learning run (${lastExperiment ? lastExperiment.slice(0, 16).replace("T", " ") + " UTC" : "never"}).`,
        action: "learn",
        fixLabel: "Run learning now",
      });
    } else if (settledCount !== null) {
      checks.push({
        id: "learning",
        status: "ok",
        title: "Learning is up to date",
        detail: lastExperiment ? `Last run ${lastExperiment.slice(0, 16).replace("T", " ")} UTC on ${settledCount} settled predictions.` : "No learning run is due yet.",
      });
    }

    const quotaUsed = await scalar(db, "SELECT used FROM provider_quota WHERE provider = 'propline' AND day = ?", today);
    if (quotaUsed !== null && quotaUsed >= DAILY_REQUEST_GUARD) {
      checks.push({
        id: "propline-quota",
        status: "warn",
        title: "Daily player-prop quota is used up",
        detail: `${quotaUsed}/${DAILY_REQUEST_GUARD} PropLine requests used today. Props stay paused until 00:00 UTC unless the counter is reset.`,
        action: "clear-quota",
        fixLabel: "Reset today's counter",
      });
    } else if (quotaUsed !== null) {
      checks.push({
        id: "propline-quota",
        status: "ok",
        title: "Player-prop quota is fine",
        detail: `${quotaUsed}/${DAILY_REQUEST_GUARD} PropLine requests used today.`,
      });
    }
  }

  checks.push(await proplineKeyCheck());

  try {
    const settings = await getResolvedSportSettings({ db, now });
    for (const s of settings) {
      if (!s.inSeason && s.mode === "on") {
        checks.push({
          id: `sport-${s.key}`,
          status: "info",
          title: `${s.league} is forced on outside its season`,
          detail: `Season window ${s.seasonWindow}. Following the schedule would switch it off until the next season.`,
          action: `sport:${s.key}`,
          fixLabel: "Follow season schedule",
        });
      } else if (s.inSeason && s.mode === "off") {
        checks.push({
          id: `sport-${s.key}`,
          status: "warn",
          title: `${s.league} is switched off during its season`,
          detail: `Season window ${s.seasonWindow} is active, but the manual switch stops all collection, scores and predictions for ${s.league}.`,
          action: `sport:${s.key}`,
          fixLabel: "Follow season schedule",
        });
      } else {
        checks.push({
          id: `sport-${s.key}`,
          status: "ok",
          title: `${s.league} schedule is healthy`,
          detail: `${s.enabled ? "Active" : "Off"} — ${s.source}, ${s.inSeason ? "in season" : "off-season"} (${s.seasonWindow}).`,
        });
      }
    }
  } catch (e) {
    checks.push({
      id: "sport-settings",
      status: "error",
      title: "Sport switches could not be read",
      detail: e instanceof Error ? e.message : "Unknown error reading sport settings.",
    });
  }

  return {
    checkedAt: now.toISOString(),
    storage: db ? "d1" : "memory",
    summary: summarize(checks),
    checks,
  };
}

export async function proplineKeyCheck(check: () => Promise<ProplineKeyCheck> = () => verifyProplineKey()): Promise<HealthCheck> {
  if (!proplineApiKey()) {
    const fallback = fallbackProviderStatus();
    if (fallback.evqbet || fallback.unabated) {
      const names = [fallback.evqbet ? "EvqBet" : "", fallback.unabated ? "Unabated" : ""].filter(Boolean).join(" then ");
      return {
        id: "propline-key",
        status: "warn",
        title: "PropLine key is missing; fallback is active",
        detail: `PROPLINE_API_KEY is not set, so player props are served by ${names}. Add PROPLINE_API_KEY in the host's environment settings for the primary source.`,
      };
    }
    return {
      id: "propline-key",
      status: "warn",
      title: "Player-prop data source key is missing",
      detail: "No player-prop key is set (PROPLINE_API_KEY, EVQBET_API_KEY or UNABATED_API_KEY), so basketball player props and live props are skipped. Add one or more in the host's environment settings (Vault).",
    };
  }
  const result = await check();
  if (result.ok) {
    const last = lastOddsAttempt();
    if (last && Date.now() - last.at < 10 * 60_000) {
      if (last.provider && last.provider !== "PropLine") {
        return {
          id: "propline-key",
          status: "warn",
          title: `Fallback active: prices come from ${last.provider}`,
          detail: `The PropLine key is valid, but the last prop refresh failed${last.error ? ` (${last.error})` : ""} and ${last.provider} served the prices.`,
        };
      }
      if (!last.provider) {
        return {
          id: "propline-key",
          status: "warn",
          title: "PropLine key is valid, but the last refresh failed",
          detail: `The last prop refresh did not return data${last.error ? ` (${last.error})` : ""}. Prices are stale until a provider recovers.`,
        };
      }
    }
    return { id: "propline-key", status: "ok", title: "PropLine key accepted", detail: "A small authenticated request succeeded, so player props and live props can be priced." };
  }
  if (result.error === "rejected") {
    return {
      id: "propline-key",
      status: "error",
      title: "PropLine rejected the API key",
      detail: `The provider returned ${result.status ?? 401}. Replace PROPLINE_API_KEY in the host's environment settings; lines stay stale until then.`,
    };
  }
  if (result.error === "rate_limited") {
    return {
      id: "propline-key",
      status: "warn",
      title: "PropLine key check was rate-limited",
      detail: "The key is present, but the provider returned 429. Retry later to confirm the key and quota.",
    };
  }
  if (result.error === "unreachable") {
    return {
      id: "propline-key",
      status: "warn",
      title: "PropLine key could not be verified",
      detail: "The key is present, but the provider did not answer. This is a network check, not proof the key is valid.",
    };
  }
  return {
    id: "propline-key",
    status: "warn",
    title: "PropLine key check was inconclusive",
    detail: `The provider answered ${result.error ?? "with an unexpected status"}. Confirm the key and plan in the provider dashboard.`,
  };
}

export interface HealDeps {
  settle?: () => Promise<HealResult>;
  learn?: () => Promise<HealResult>;
  clearQuota?: () => Promise<HealResult>;
  setAuto?: (sport: SwitchableSport) => Promise<HealResult>;
  refresh?: (sport: BoardSport) => Promise<HealResult>;
}

export async function performHeal(
  action: HealAction,
  db: D1Like | null,
  now = new Date(),
  deps: HealDeps = {},
): Promise<HealResult> {
  if (action === "settle") return (deps.settle ?? (() => defaultSettle(db, now)))();
  if (action === "learn") return (deps.learn ?? (() => defaultLearn(db, now)))();
  if (action === "clear-quota") return (deps.clearQuota ?? (() => defaultClearQuota(db, now)))();
  if (action === "apply-budget-migration") return defaultApplyBudgetMigration(db);
  if (action.startsWith("sport:")) {
    const sport = action.slice(6) as SwitchableSport;
    return (deps.setAuto ?? ((s) => defaultSetAuto(s, db, now)))(sport);
  }
  if (action.startsWith("refresh:")) {
    const sport = action.slice(8) as BoardSport;
    return (deps.refresh ?? ((s) => defaultRefresh(s, db, now)))(sport);
  }
  return { ok: false, action, title: "Unknown repair", detail: `No repair is defined for "${String(action)}".` };
}

async function defaultSettle(db: D1Like | null, now: Date): Promise<HealResult> {
  if (!db) {
    return { ok: false, action: "settle", title: "Settlement skipped", detail: "No shared database is bound in this environment; settlement runs in production." };
  }
  const main = await settleDuePredictions(db, now);
  const live = await settleLivePredictions(db, now);
  const overview = await settleOverviewPicks(db, now);
  const remaining = main.remaining + live.remaining + overview.remaining;
  const settled = main.settled + live.settled + overview.settled;
  const closedOut = main.voided + main.expired;
  const detail =
    `Settled ${main.settled} prediction${main.settled === 1 ? "" : "s"} (${main.matchesResolved} match${main.matchesResolved === 1 ? "" : "es"}), ` +
    `${live.settled} live snapshot${live.settled === 1 ? "" : "s"} and ${overview.settled} overview pick${overview.settled === 1 ? "" : "s"}.` +
    (main.voided > 0 ? ` Voided ${main.voided} ungradeable prediction${main.voided === 1 ? "" : "s"} (player missing from final box score).` : "") +
    (main.expired > 0 ? ` Expired ${main.expired} stale prediction${main.expired === 1 ? "" : "s"} with no result.` : "") +
    (remaining > 0
      ? settled + closedOut > 0
        ? ` ${remaining} still pending — press again to continue.`
        : ` ${remaining} still pending, but nothing could be graded yet: the oldest matches have no final result or are inside the grace window. Press again later.`
      : " Nothing is left pending.");
  if (remaining > 0 && settled === 0 && closedOut === 0) {
    return { ok: false, action: "settle", title: "Settlement made no progress", detail, remaining };
  }
  return { ok: true, action: "settle", title: settled + closedOut > 0 ? "Settlement ran" : "Nothing left to settle", detail, remaining };
}

async function defaultLearn(db: D1Like | null, now: Date): Promise<HealResult> {
  if (!db) {
    return { ok: false, action: "learn", title: "Learning skipped", detail: "No shared database is bound in this environment; learning runs in production." };
  }
  const report = await runLearning(db, now);
  if (!report.ok) {
    return { ok: false, action: "learn", title: "Learning could not run", detail: report.skipped ?? "The learner skipped this run without a reason." };
  }
  const promoted = [...report.promoted, ...report.promotedSegments];
  const detail =
    `Evaluated ${report.settled} settled predictions across ${report.groups.length} group${report.groups.length === 1 ? "" : "s"} (version ${report.version}). ` +
    (promoted.length > 0 ? `Promoted: ${promoted.join(", ")}.` : "No threshold beat the champion, so nothing changed.");
  return { ok: true, action: "learn", title: "Learning ran", detail };
}

async function defaultApplyBudgetMigration(db: D1Like | null): Promise<HealResult> {
  const result = await applyD1BudgetMigration(db);
  return {
    ok: result.ok,
    action: "apply-budget-migration",
    title: result.ok ? "Daily budget migration applied" : "Budget migration could not run",
    detail: result.detail,
  };
}

async function defaultClearQuota(db: D1Like | null, now: Date): Promise<HealResult> {
  if (!db) {
    return { ok: false, action: "clear-quota", title: "Quota not reset", detail: "No shared database is bound in this environment." };
  }
  const today = now.toISOString().slice(0, 10);
  const before = await scalar(db, "SELECT used FROM provider_quota WHERE provider = 'propline' AND day = ?", today);
  await db.prepare("DELETE FROM provider_quota WHERE provider = 'propline' AND day = ?").bind(today).run();
  const after = await scalar(db, "SELECT used FROM provider_quota WHERE provider = 'propline' AND day = ?", today);
  return {
    ok: after === null || after === 0,
    action: "clear-quota",
    title: "Player-prop quota reset",
    detail: `Cleared today's PropLine counter (${today}) — it was at ${before ?? 0}/${DAILY_REQUEST_GUARD}. Requests can resume immediately.`,
  };
}

async function defaultSetAuto(sport: SwitchableSport, db: D1Like | null, now: Date): Promise<HealResult> {
  await saveSportSetting(sport, "auto", db);
  const settings = await getResolvedSportSettings({ db, now });
  const resolved = settings.find((s) => s.key === sport);
  return {
    ok: true,
    action: `sport:${sport}`,
    title: `${resolved?.league ?? sport.toUpperCase()} now follows its season`,
    detail: `${resolved?.label ?? sport} is ${resolved?.enabled ? "active" : "off"} — ${resolved?.scheduleNote ?? "season schedule applied"}.`,
  };
}

async function defaultRefresh(sport: BoardSport, db: D1Like | null, now: Date): Promise<HealResult> {
  if (sport === "live") {
    const { getLiveBoard } = await import("./live");
    const { recordLivePredictions, snapshotsFromBoard } = await import("./live-validation");
    const board = await getLiveBoard({ force: true });
    let recorded = 0;
    try {
      recorded = await recordLivePredictions(snapshotsFromBoard(board, now), db);
    } catch (e) {
      console.error("self-heal live record", e);
    }
    const failed = board.providers.filter((p) => !p.ok);
    const games = board.football.length + board.basketball.length + board.mlb.length + board.tennis.length;
    const names = board.providers.map((p) => p.name).join(", ");
    const detail =
      `Live feed refreshed: ${games} game${games === 1 ? "" : "s"} in play; providers ${names || "none"}${failed.length > 0 ? `; failed: ${failed.map((p) => p.name).join(", ")}` : "; all providers responded"}.` +
      (recorded > 0 ? ` Logged ${recorded} new live snapshot${recorded === 1 ? "" : "s"}.` : "");
    return { ok: failed.length < board.providers.length, action: "refresh:live", title: "Live feed refreshed", detail };
  }

  if (sport === "football") {
    const { getFootballBoard } = await import("./football");
    const { recordFootballBoard } = await import("./ledger-hook");
    const { loadSettings } = await import("./model-settings");
    const board = await getFootballBoard({ force: true, now, settings: await loadSettings(db) });
    let ledgerNote = "";
    try {
      await recordFootballBoard(board);
    } catch (e) {
      ledgerNote = ` Ledger write failed: ${e instanceof Error ? e.message : String(e)}.`;
    }
    const status = board.refresh?.status ?? "success";
    return {
      ok: status !== "failed",
      action: "refresh:football",
      title: status === "failed" ? "Football refresh failed" : `Football refreshed (${status})`,
      detail: `${board.fixtures.length} fixture${board.fixtures.length === 1 ? "" : "s"} loaded from ${board.source}.${ledgerNote}`,
    };
  }

  if (sport === "basketball") {
    const { isSportEnabled } = await import("./sport-settings");
    if (!(await isSportEnabled("nba", { db, now }))) {
      return { ok: true, action: "refresh:basketball", title: "Basketball skipped", detail: "Basketball is switched off in Sports settings, so nothing was fetched." };
    }
    const { getBasketballBoard } = await import("./basketball");
    const { recordBasketballBoard } = await import("./ledger-hook");
    const { loadSettings } = await import("./model-settings");
    const board = await getBasketballBoard({ force: true, now, settings: await loadSettings(db) });
    let ledgerNote = "";
    try {
      await recordBasketballBoard(board);
    } catch (e) {
      ledgerNote = ` Ledger write failed: ${e instanceof Error ? e.message : String(e)}.`;
    }
    const status = board.refresh?.status ?? "success";
    return {
      ok: status !== "failed",
      action: "refresh:basketball",
      title: status === "failed" ? "Basketball refresh failed" : `Basketball refreshed (${status})`,
      detail: `${board.games.length} game${board.games.length === 1 ? "" : "s"} and ${board.players.length} player${board.players.length === 1 ? "" : "s"} loaded from ${board.source}.${ledgerNote}`,
    };
  }

  const { getSportBoard } = await import("./sports/index");
  const { recordSportsBoard } = await import("./ledger-hook");
  const board = await getSportBoard(sport, { force: true, now, ignoreSwitch: true });
  let ledgerNote = "";
  try {
    await recordSportsBoard(board);
  } catch (e) {
    ledgerNote = ` Ledger write failed: ${e instanceof Error ? e.message : String(e)}.`;
  }
  const status = board.refresh?.status ?? "success";
  const label = sport === "mlb" ? "MLB" : "Tennis";
  return {
    ok: status !== "failed",
    action: `refresh:${sport}`,
    title: status === "failed" ? `${label} refresh failed` : `${label} refreshed (${status})`,
    detail: `${board.games.length} game${board.games.length === 1 ? "" : "s"} and ${board.topPicks.length} pick${board.topPicks.length === 1 ? "" : "s"} loaded.${ledgerNote}`,
  };
}
