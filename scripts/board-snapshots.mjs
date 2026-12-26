#!/usr/bin/env node
/**
 * Precompute the sport board responses and store them in D1 (feed_snapshots).
 * The free-plan Worker has a 10 ms CPU cap and cannot build these boards per
 * request, so the API routes serve these snapshots raw until the next run.
 * Keyed odds providers are fetched through /api/provider-raw (keys stay in Worker env).
 */
import fs from "node:fs";
import { createServer } from "vite";

const SITE = (process.env.SNAPSHOT_SITE_URL || "https://greenlight-sports.pages.dev").replace(/\/$/, "");
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "";
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || "";
const API_SECRET = process.env.API_SECRET || "";
if (!ACCOUNT_ID || !API_TOKEN || !API_SECRET) {
  console.error("CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and API_SECRET are required");
  process.exit(1);
}

const wrangler = JSON.parse(fs.readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
const DB_ID = wrangler?.d1_databases?.[0]?.database_id;
if (!DB_ID) {
  console.error("No D1 database_id in wrangler.jsonc");
  process.exit(1);
}
const D1_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/d1/database/${DB_ID}/query`;

function normalizeParam(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? "1" : "0";
  return typeof v === "string" ? v : String(v);
}

class RestStmt {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...values) {
    return new RestStmt(this.db, this.sql, values.map(normalizeParam));
  }
  async first() {
    const out = await this.db.request({ sql: this.sql, params: this.params });
    return (out[0]?.results ?? [])[0] ?? null;
  }
  async all() {
    const out = await this.db.request({ sql: this.sql, params: this.params });
    return { results: out[0]?.results ?? [], success: out[0]?.success !== false, meta: out[0]?.meta };
  }
  async run() {
    return this.all();
  }
}

class RestDb {
  prepare(sql) {
    return new RestStmt(this, sql);
  }
  async batch(stmts) {
    const results = [];
    for (let i = 0; i < stmts.length; i += 100) {
      const chunk = stmts.slice(i, i + 100);
      const out = await this.request({ batch: chunk.map((s) => ({ sql: s.sql, params: s.params })) });
      results.push(...out);
    }
    return results;
  }
  async request(payload) {
    let lastError;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(D1_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30_000),
        });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          const msg = (json?.errors ?? []).map((e) => e.message).join("; ") || `HTTP ${res.status}`;
          const retryable = res.status === 429 || res.status >= 500;
          if (retryable && attempt < 3) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
          throw new Error(`D1 ${msg}`);
        }
        return json.result;
      } catch (e) {
        lastError = e;
        if (attempt >= 3) break;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    throw lastError;
  }
}

const db = new RestDb();

// Expose the REST D1 adapter as the Worker binding so existing lib code persists to D1.
globalThis[Symbol.for("__cloudflare-context__")] = {
  env: { LEDGER: db },
  cf: {},
  ctx: { waitUntil() {}, passThroughOnException() {} },
};

// Provider keys stay in the Worker; rewrite keyed provider calls through /api/provider-raw.
const KEYED_HOSTS = new Set(["api.prop-line.com", "evqbet.com", "data.unabated.com"]);
process.env.PROPLINE_API_KEY ||= "via-worker";
process.env.EVQBET_API_KEY ||= "via-worker";
process.env.UNABATED_API_KEY ||= "via-worker";
const realFetch = globalThis.fetch.bind(globalThis);
const boundedInit = (init) => (init?.signal ? init : { ...(init ?? {}), signal: AbortSignal.timeout(20_000) });
globalThis.fetch = async (input, init) => {
  const safeInit = boundedInit(init);
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return realFetch(input, safeInit);
  }
  const host = parsed.hostname;
  const keyed = [...KEYED_HOSTS].some((h) => host === h || host.endsWith(`.${h}`));
  if (!keyed) return realFetch(input, safeInit);
  const res = await realFetch(`${SITE}/api/provider-raw`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-secret": API_SECRET },
    body: JSON.stringify({ url: parsed.toString() }),
    signal: safeInit?.signal,
  });
  if (!res.ok && res.headers.get("content-type")?.includes("json")) {
    const text = await res.text();
    let message = `provider-raw HTTP ${res.status}`;
    try { message += `: ${JSON.parse(text).error ?? ""}`; } catch {}
    throw new Error(message);
  }
  return res;
};

const server = await createServer({
  root: new URL("..", import.meta.url).pathname,
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "error",
});
const load = (p) => server.ssrLoadModule(p);
const { getOverviewWithBoards, getSportDashboard } = await load("/lib/dashboard-window.ts");
const { getFootballBoard } = await load("/lib/football.ts");
const { getSportBoard } = await load("/lib/sports/index.ts");
const { getLiveBoard } = await load("/lib/live.ts");
const { recordLivePredictions, snapshotsFromBoard } = await load("/lib/live-validation.ts");
const { slimOverview, slimFootballBoard, slimBasketballBoard } = await load("/lib/client-board.ts");
const { recordFootballBoard, recordBasketballBoard, recordSportsBoard } = await load("/lib/ledger-hook.ts");
const { syncOverviewPicks } = await load("/lib/overview-picks.ts");
const { boardSnapshotKey } = await load("/lib/board-snapshots.ts");
const { sliceOverviewTab, sliceSportDashboardTab, BOARD_TABS } = await load("/lib/board-slices.ts");
const { isSportEnabled } = await load("/lib/sport-settings.ts");
const { decideRefresh } = await import("./refresh-gate.mjs");
const { nextSnapshotSchedule, overdueAfterFailure, validateSnapshotCandidate } = await import("./snapshot-policy.mjs");

const pending = [];
const written = [];
const unchanged = [];
let overviewPayload = null;
let sawOverview = false;

async function stageSnapshot(path, payload) {
  const key = boardSnapshotKey(path);
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const existing = await db
    .prepare("SELECT payload, fetched_at FROM feed_snapshots WHERE url = ?")
    .bind(key)
    .first();
  const check = validateSnapshotCandidate({ path, body, previousBody: existing?.payload ?? null });
  if (!check.ok) throw new Error(`snapshot rejected (${check.reason}); previous snapshot kept`);
  const at = new Date().toISOString();
  if (check.unchanged) {
    pending.push({ kind: "touch", key, body, at, description: `${path} (${(body.length / 1024).toFixed(0)} KB, unchanged)` });
    unchanged.push(path);
  } else {
    pending.push({ kind: "replace", key, body, at, description: `${path} (${(body.length / 1024).toFixed(0)} KB)` });
    written.push(`${path} (${(body.length / 1024).toFixed(0)} KB)`);
  }
}

const log = (task, result) => console.log(`[snapshot] ${task}: ${result}`);
const now = new Date();
let failures = 0;

async function task(name, fn) {
  const started = Date.now();
  try {
    const result = await fn();
    log(name, `${result ?? "ok"} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (e) {
    failures += 1;
    console.error(`[snapshot] ${name} FAILED:`, e instanceof Error ? e.stack || e.message : e);
  }
}

await task("overview", async () => {
  const { overview, footballBoard, basketballBoard, sportsBoards } = await getOverviewWithBoards({ force: true, now });
  if (footballBoard) await recordFootballBoard(footballBoard).catch((e) => console.error("ledger football", e));
  if (basketballBoard) await recordBasketballBoard(basketballBoard).catch((e) => console.error("ledger basketball", e));
  for (const board of sportsBoards) await recordSportsBoard(board).catch((e) => console.error("ledger", board.sport, e));
  await syncOverviewPicks({ overview, football: footballBoard, basketball: basketballBoard, sports: sportsBoards, now }).catch((e) => console.error("overview picks", e));
  const slim = slimOverview(overview);
  overviewPayload = slim;
  sawOverview = true;
  for (const tab of BOARD_TABS) {
    await stageSnapshot(`/api/overview?tab=${tab}`, { ...sliceOverviewTab(slim, tab), ok: true });
  }
  return "staged";
});

await task("football dashboard", async () => {
  const dash = await getSportDashboard("football", { force: true, now });
  await recordFootballBoard(dash.board).catch((e) => console.error("ledger football", e));
  for (const tab of BOARD_TABS) {
    await stageSnapshot(`/api/dashboard?sport=football&tab=${tab}`, { ...sliceSportDashboardTab(dash, tab), ok: true });
  }
  return "staged";
});

await task("basketball dashboard", async () => {
  if (!(await isSportEnabled("nba"))) {
    const disabled = { disabled: true, sport: "nba", league: "NBA", message: "Basketball collection is turned off in Sports settings.", ok: true };
    await stageSnapshot("/api/basketball", disabled);
    for (const tab of BOARD_TABS) {
      await stageSnapshot(`/api/dashboard?sport=basketball&tab=${tab}`, disabled);
    }
    return "skipped (disabled)";
  }
  const dash = await getSportDashboard("basketball", { force: true, now });
  await recordBasketballBoard(dash.board).catch((e) => console.error("ledger basketball", e));
  for (const tab of BOARD_TABS) {
    await stageSnapshot(`/api/dashboard?sport=basketball&tab=${tab}`, { ...sliceSportDashboardTab(dash, tab), ok: true });
  }
  await stageSnapshot("/api/basketball", slimBasketballBoard(dash.board));
  return "staged";
});

await task("football board (days=3)", async () => {
  const board = await getFootballBoard({ league: "all", days: 3, force: true, now });
  await recordFootballBoard(board).catch((e) => console.error("ledger football", e));
  await stageSnapshot("/api/football?league=all&days=3", slimFootballBoard(board));
  return "staged";
});

for (const sport of ["tennis", "mlb"]) {
  await task(`${sport} board`, async () => {
    const board = await getSportBoard(sport, { force: true, now });
    if (!board.disabled) await recordSportsBoard(board).catch((e) => console.error("ledger", sport, e));
    await stageSnapshot(`/api/sports/${sport}`, board);
    return board.disabled ? "staged (disabled)" : "staged";
  });
}

await task("live board", async () => {
  const board = await getLiveBoard({ force: true, now });
  try {
    const snapshots = snapshotsFromBoard(board);
    if (snapshots.length) await recordLivePredictions(snapshots, db);
  } catch (e) {
    console.error("live validation record", e);
  }
  await stageSnapshot("/api/live", board);
  return board.ok ? "staged" : "staged (degraded provider report)";
});

const completedAt = new Date();
const schedule = failures
  ? overdueAfterFailure(completedAt.getTime())
  : nextSnapshotSchedule(sawOverview ? decideRefresh(overviewPayload, completedAt.getTime()) : null, completedAt.getTime());
const metaKey = "gl-schedule:board-snapshots";
const meta = {
  generatedAt: completedAt.toISOString(),
  snapshotAt: completedAt.toISOString(),
  mode: schedule.mode,
  intervalMs: schedule.intervalMs,
  nextDueAt: schedule.nextDueAt,
  overdueAt: schedule.overdueAt,
  live: schedule.live ?? 0,
  near: schedule.near ?? 0,
  recent: schedule.recent ?? 0,
  failures,
  written: written.length,
  unchanged: unchanged.length,
};

const batch = [];
const replaceStmt = "INSERT INTO feed_snapshots (url, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at";
for (const item of pending) {
  if (item.kind === "touch") {
    batch.push({ sql: "UPDATE feed_snapshots SET fetched_at = ? WHERE url = ?", params: [item.at, item.key] });
  } else {
    batch.push({ sql: replaceStmt, params: [item.key, item.body, item.at] });
  }
}
batch.push({ sql: replaceStmt, params: [metaKey, JSON.stringify(meta), completedAt.toISOString()] });

const D1_PLAN_LIMIT = 100_000;
const SNAPSHOT_WRITE_ESTIMATE = 4;
async function reserveSnapshotWrites(cost) {
  const nowIso = new Date().toISOString();
  const day = nowIso.slice(0, 10);
  const out = await db.request({
    sql: `INSERT INTO provider_quota (provider, day, used, regular_used, live_used, live_until, updated_at)
          VALUES ('d1_writes', ?, ?, 0, 0, 0, ?)
          ON CONFLICT(provider, day) DO UPDATE SET
            used = provider_quota.used + excluded.used,
            updated_at = excluded.updated_at
          WHERE provider_quota.used + excluded.used <= ?
          RETURNING used`,
    params: [day, cost, nowIso, D1_PLAN_LIMIT],
  });
  return (out[0]?.results ?? []).length > 0;
}
async function reconcileSnapshotWrites(reserved, actual) {
  const delta = actual - reserved;
  if (!delta) return;
  const nowIso = new Date().toISOString();
  const day = nowIso.slice(0, 10);
  await db.request({
    sql: `UPDATE provider_quota SET used = MAX(0, used + ?), updated_at = ?
           WHERE provider = 'd1_writes' AND day = ?`,
    params: [delta, nowIso, day],
  });
}

if (pending.length) {
  const estimated = batch.length * SNAPSHOT_WRITE_ESTIMATE;
  try {
    const allowed = await reserveSnapshotWrites(estimated);
    if (!allowed) {
      failures += 1;
      console.error("[snapshot] daily D1 write budget reached; previous snapshots kept");
    } else {
      const results = await db.batch(batch.map((entry) => new RestStmt(db, entry.sql, entry.params)));
      const actual = (results ?? []).reduce((acc, r) => {
        const meta = r?.meta ?? {};
        const w = typeof meta.rows_written === "number" ? meta.rows_written : (typeof meta.changes === "number" ? meta.changes : 0);
        return acc + Math.max(0, w);
      }, 0);
      await reconcileSnapshotWrites(estimated, actual);
    }
  } catch (e) {
    failures += 1;
    console.error("[snapshot] atomic batch failed; previous snapshots kept:", e instanceof Error ? e.message : e);
  }
} else {
  failures += 1;
  console.error("[snapshot] no usable snapshots; previous snapshots kept");
}

await server.close();
console.log(
  `[snapshot] ${written.length} replaced, ${unchanged.length} unchanged, ${failures} failures; schedule=${meta.mode} next=${meta.nextDueAt} overdue=${meta.overdueAt}`,
);
if (written.length) console.log(`[snapshot] replaced: ${written.join(", ")}`);
process.exit(!(written.length + unchanged.length) || failures ? 1 : 0);
