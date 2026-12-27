import { resolveLedgerDb, type D1Like } from "./ledger-store";

/** Prefix for precomputed board responses stored in the existing feed_snapshots table. */
export const BOARD_SNAPSHOT_PREFIX = "gl-board:";
/** Schedule row the snapshot job rewrites every run; lists keys it verified unchanged. */
export const BOARD_SNAPSHOT_SCHEDULE_KEY = "gl-schedule:board-snapshots";
/** Snapshots older than this are still served, but clients hide expired live data and odds. */
export const BOARD_SNAPSHOT_MAX_AGE_MS = 60 * 60 * 1000;

/** Canonical snapshot key for an API path: drops cache-busting params and sorts the rest. */
export function boardSnapshotKey(input: string): string {
  const url = new URL(input, "http://snapshot.local");
  const params = [...url.searchParams.entries()]
    .filter(([k]) => k !== "force" && k !== "_cb")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const qs = params.map(([k, v]) => `${k}=${v}`).join("&");
  return `${BOARD_SNAPSHOT_PREFIX}${url.pathname}${qs ? `?${qs}` : ""}`;
}

export interface BoardSnapshot {
  payload: string;
  fetchedAt: string;
  ageMs: number;
}

export async function readBoardSnapshot(key: string, dbOverride?: D1Like | null): Promise<BoardSnapshot | null> {
  const db = dbOverride === undefined ? await resolveLedgerDb() : dbOverride;
  if (!db) return null;
  try {
    const row = await db
      .prepare("SELECT payload, fetched_at FROM feed_snapshots WHERE url = ?")
      .bind(key)
      .first<{ payload?: string; fetched_at?: string }>();
    if (!row || typeof row.payload !== "string" || !row.payload) return null;
    let fetchedAt = String(row.fetched_at ?? "");
    const at = Date.parse(fetchedAt);
    let ageMs = Number.isFinite(at) ? Math.max(0, Date.now() - at) : Infinity;
    if (ageMs > BOARD_SNAPSHOT_MAX_AGE_MS) {
      const verifiedAt = await readVerificationAt(db, key);
      const verifiedMs = Date.parse(verifiedAt ?? "");
      if (Number.isFinite(verifiedMs)) {
        const verifiedAge = Math.max(0, Date.now() - verifiedMs);
        if (verifiedAge < ageMs) {
          fetchedAt = verifiedAt as string;
          ageMs = verifiedAge;
        }
      }
    }
    return { payload: row.payload, fetchedAt, ageMs };
  } catch {
    return null;
  }
}

/** Time of the latest snapshot run that confirmed `key` was unchanged, if any. */
async function readVerificationAt(db: D1Like, key: string): Promise<string | null> {
  try {
    const row = await db
      .prepare("SELECT payload FROM feed_snapshots WHERE url = ?")
      .bind(BOARD_SNAPSHOT_SCHEDULE_KEY)
      .first<{ payload?: string }>();
    if (!row || typeof row.payload !== "string") return null;
    const meta = JSON.parse(row.payload) as { snapshotAt?: unknown; generatedAt?: unknown; verified?: unknown };
    if (!Array.isArray(meta.verified) || !meta.verified.includes(key)) return null;
    const at = String(meta.snapshotAt ?? meta.generatedAt ?? "");
    return Number.isFinite(Date.parse(at)) ? at : null;
  } catch {
    return null;
  }
}

/**
 * Pass the stored JSON through untouched. Parsing and re-serialising a large board
 * exceeds the free Worker's 10 ms CPU budget, so the snapshot string is returned as
 * the response body without touching its contents.
 */
export function boardSnapshotResponse(snapshot: BoardSnapshot, opts: { stale?: boolean } = {}): Response {
  const at = Number.isFinite(Date.parse(snapshot.fetchedAt))
    ? snapshot.fetchedAt
    : new Date(0).toISOString();
  const stale = opts.stale ?? (!Number.isFinite(snapshot.ageMs) || snapshot.ageMs > BOARD_SNAPSHOT_MAX_AGE_MS);
  return new Response(snapshot.payload, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, s-maxage=20, stale-while-revalidate=60",
      "x-gl-snapshot-at": at,
      "x-gl-age-ms": Number.isFinite(snapshot.ageMs) ? String(Math.round(snapshot.ageMs)) : "unknown",
      "x-gl-stale": stale ? "1" : "0",
      "x-gl-mode": "snapshot",
    },
  });
}

/** Static, low-CPU response when no snapshot has been built yet. Never triggers a build. */
export function snapshotUnavailableResponse(input: string): Response {
  return new Response(
    JSON.stringify({
      error: "Board snapshot is still being prepared. Try again shortly.",
      path: new URL(input, "http://snapshot.local").pathname,
      retryAfterSeconds: 20,
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "20",
        "x-gl-mode": "snapshot",
      },
    },
  );
}

/**
 * Serve the last saved board snapshot whenever one exists, at any age. A fresh
 * snapshot is passed through as-is; an old one is served with x-gl-stale: 1 so
 * clients label it ("Last updated X ago") and hide expired live data and odds.
 * Missing snapshots return 503 without ever building a board or calling a provider.
 */
export async function serveBoardSnapshot(
  input: string,
  opts: { maxAgeMs?: number; db?: D1Like | null; fallbacks?: string[] } = {},
): Promise<Response | null> {
  let snapshot = await readBoardSnapshot(boardSnapshotKey(input), opts.db);
  if (!snapshot) {
    for (const fallback of opts.fallbacks ?? []) {
      snapshot = await readBoardSnapshot(boardSnapshotKey(fallback), opts.db);
      if (snapshot) break;
    }
  }
  if (!snapshot) return null;
  const maxAge = opts.maxAgeMs ?? BOARD_SNAPSHOT_MAX_AGE_MS;
  const stale = !Number.isFinite(snapshot.ageMs) || snapshot.ageMs > maxAge;
  return boardSnapshotResponse(snapshot, { stale });
}

export async function serveBoardSnapshotOr503(
  input: string,
  opts: { maxAgeMs?: number; db?: D1Like | null; fallbacks?: string[] } = {},
): Promise<Response> {
  return (await serveBoardSnapshot(input, opts)) ?? snapshotUnavailableResponse(input);
}
