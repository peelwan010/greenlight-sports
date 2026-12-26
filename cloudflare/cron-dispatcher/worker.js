const DEFAULT_REPO = "peelwan010/greenlight-sports";
const DEFAULT_REF = "main";
const DEFAULT_SNAPSHOT_WORKFLOW = "snapshots.yml";
const DEFAULT_HEALTH_WORKFLOW = "snapshot-health.yml";
const HEALTH_INTERVAL_MS = 15 * 60 * 1000;
const HEALTH_OVERDUE_INTERVAL_MS = 5 * 60 * 1000;
const ACTIVE_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

export function decideSchedule({ nowMs, meta, healthState }) {
  const nextDue = Date.parse(meta?.nextDueAt ?? "");
  const snapshotDue = !meta || !Number.isFinite(nextDue) || nowMs >= nextDue;
  const overdueAt = Date.parse(meta?.overdueAt ?? "");
  const overdue = Number.isFinite(overdueAt) && nowMs > overdueAt;
  const lastHealthAt = Date.parse(healthState?.dispatchedAt ?? "") || 0;
  const healthDue = nowMs - lastHealthAt >= (overdue ? HEALTH_OVERDUE_INTERVAL_MS : HEALTH_INTERVAL_MS);
  return { snapshotDue, healthDue, overdue };
}

async function readState(env, key) {
  if (!env.DB) return null;
  const row = await env.DB.prepare("SELECT payload FROM feed_snapshots WHERE url = ?").bind(key).first();
  if (!row?.payload) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

async function writeState(env, key, value) {
  if (!env.DB) return;
  await env.DB.prepare(
    "INSERT INTO feed_snapshots (url, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at",
  )
    .bind(key, JSON.stringify(value), new Date().toISOString())
    .run();
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "greenlight-cron-dispatcher",
  };
}

async function hasActiveRun(env, token, workflow) {
  const repo = env.REPO || DEFAULT_REPO;
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?per_page=10`, {
    headers: githubHeaders(token),
  });
  if (!res.ok) throw new Error(`GitHub runs lookup HTTP ${res.status}`);
  const body = await res.json();
  return (body.workflow_runs ?? []).some((run) => ACTIVE_STATUSES.has(run.status));
}

async function dispatchWorkflow(env, workflow) {
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) return { ok: false, reason: "GITHUB_DISPATCH_TOKEN secret is not configured" };
  const repo = env.REPO || DEFAULT_REPO;
  const ref = env.REF || DEFAULT_REF;
  try {
    if (await hasActiveRun(env, token, workflow)) return { ok: true, skipped: "already running" };
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      headers: { ...githubHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ ref }),
    });
    if (res.status !== 204) return { ok: false, reason: `GitHub dispatch HTTP ${res.status}` };
    return { ok: true, dispatched: workflow };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export async function runScheduled(env, nowMs = Date.now()) {
  const snapshotWorkflow = env.SNAPSHOT_WORKFLOW || DEFAULT_SNAPSHOT_WORKFLOW;
  const healthWorkflow = env.HEALTH_WORKFLOW || DEFAULT_HEALTH_WORKFLOW;
  const meta = await readState(env, "gl-schedule:board-snapshots");
  const healthState = await readState(env, "gl-schedule:health-check");
  const plan = decideSchedule({ nowMs, meta, healthState });
  const results = { snapshot: null, health: null };
  if (plan.snapshotDue) {
    results.snapshot = await dispatchWorkflow(env, snapshotWorkflow);
    console.log("[cron] snapshot", JSON.stringify(results.snapshot));
  }
  if (plan.healthDue) {
    results.health = await dispatchWorkflow(env, healthWorkflow);
    console.log("[cron] health", JSON.stringify(results.health));
    if (results.health.ok && results.health.dispatched) {
      await writeState(env, "gl-schedule:health-check", {
        dispatchedAt: new Date(nowMs).toISOString(),
        overdue: plan.overdue,
      });
    }
  }
  return { ...plan, ...results };
}

export default {
  async scheduled(_event, env, _ctx) {
    await runScheduled(env, Date.now());
  },
  async fetch() {
    return new Response(JSON.stringify({ ok: true, service: "greenlight-cron-dispatcher" }), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  },
};
