import crypto from "node:crypto";

export const SNAPSHOT_STALE_MS = 60 * 60 * 1000;
export const LIVE_INTERVAL_MS = 5 * 60 * 1000;
export const NEAR_INTERVAL_MS = 10 * 60 * 1000;
export const QUIET_INTERVAL_MS = 45 * 60 * 1000;
export const OVERDUE_GRACE_MS = 15 * 60 * 1000;

const CONTENT_ARRAYS = ["games", "fixtures", "finished", "opportunities", "watchlist", "sports", "matches", "predictions"];
const VOLATILE_KEYS = new Set(["generatedAt", "now", "archivedAt", "fetchedAt", "updatedAt", "checkedAt"]);

function parse(body) {
  if (typeof body !== "string" || !body.trim()) return null;
  try {
    const value = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function stripVolatile(value) {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (VOLATILE_KEYS.has(key)) continue;
    out[key] = stripVolatile(value[key]);
  }
  return out;
}

export function snapshotContentSignature(body) {
  const obj = parse(body);
  if (!obj) return null;
  return crypto.createHash("sha256").update(JSON.stringify(stripVolatile(obj))).digest("hex");
}

function meaningfulCount(value, depth = 0): number {
  if (depth > 6 || value == null) return 0;
  if (Array.isArray(value)) return value.length;
  if (typeof value !== "object") return 0;
  let count = 0;
  for (const key of CONTENT_ARRAYS) {
    if (Array.isArray(value[key])) count += value[key].length;
  }
  for (const [key, child] of Object.entries(value)) {
    if (CONTENT_ARRAYS.includes(key) || VOLATILE_KEYS.has(key)) continue;
    if (child && typeof child === "object") count += meaningfulCount(child, depth + 1);
  }
  return count;
}

/**
 * A candidate snapshot may replace an existing row only if it is valid JSON,
 * has no error marker, and carries real content (or is an explicitly disabled
 * sport / a healthy live board with genuinely no games). Empty or failed builds
 * are rejected so the previous good snapshot is never overwritten.
 */
export function validateSnapshotCandidate({ path, body, previousBody = null }) {
  const candidate = parse(body);
  if (!candidate) return { ok: false, reason: "not valid JSON object", unchanged: false };
  if (typeof candidate.error === "string" && candidate.error) {
    return { ok: false, reason: `error payload: ${candidate.error}`, unchanged: false };
  }
  if (candidate.disabled === true) {
    const previous = previousBody ? parse(previousBody) : null;
    return {
      ok: true,
      reason: "disabled sport state",
      unchanged: Boolean(previous && snapshotContentSignature(previousBody) === snapshotContentSignature(body)),
    };
  }
  if (path === "/api/live") {
    const healthy = candidate.ok === true || candidate.ok === undefined;
    if (!healthy) return { ok: false, reason: "live board reported a failed build", unchanged: false };
    if (!Array.isArray(candidate.football) || !Array.isArray(candidate.basketball)) {
      return { ok: false, reason: "live board shape is incomplete", unchanged: false };
    }
    const matches = meaningfulCount(candidate);
    if (matches === 0 && candidate.ok !== true) {
      return { ok: false, reason: "empty live board without a healthy build marker", unchanged: false };
    }
  } else if (meaningfulCount(candidate) === 0 && candidate.ok !== true) {
    return { ok: false, reason: "empty board payload", unchanged: false };
  }
  const signature = snapshotContentSignature(body);
  const previousSignature = previousBody ? snapshotContentSignature(previousBody) : null;
  return { ok: true, reason: "ok", unchanged: signature !== null && signature === previousSignature };
}

/**
 * Turn a refresh-gate decision into the next due/overdue times used by the
 * Cloudflare cron scheduler. Live games refresh every 5 min, near/recent
 * fixtures every 10 min and quiet days every 45 min.
 */
export function nextSnapshotSchedule(decision, nowMs = Date.now()) {
  const live = Number(decision?.live ?? 0);
  const near = Number(decision?.near ?? 0);
  const recent = Number(decision?.recent ?? 0);
  const mode = live > 0 ? "live" : near + recent > 0 ? "near" : "quiet";
  const intervalMs =
    mode === "live" ? LIVE_INTERVAL_MS : mode === "near" ? NEAR_INTERVAL_MS : QUIET_INTERVAL_MS;
  const nextDueAt = new Date(nowMs + intervalMs).toISOString();
  const overdueAt = new Date(Math.min(nowMs + intervalMs + OVERDUE_GRACE_MS, nowMs + SNAPSHOT_STALE_MS + 5 * 60 * 1000)).toISOString();
  return { mode, intervalMs, nextDueAt, overdueAt, live, near, recent };
}

export function overdueAfterFailure(nowMs = Date.now()) {
  return {
    mode: "retry",
    intervalMs: LIVE_INTERVAL_MS,
    nextDueAt: new Date(nowMs + LIVE_INTERVAL_MS).toISOString(),
    overdueAt: new Date(nowMs + 20 * 60 * 1000).toISOString(),
  };
}
