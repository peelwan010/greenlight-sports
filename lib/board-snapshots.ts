import { resolveLedgerDb, type D1Like } from "./ledger-store";

/** Prefix for precomputed board responses stored in the existing feed_snapshots table. */
export const BOARD_SNAPSHOT_PREFIX = "gl-board:";
/** Ignore snapshots older than this so a stalled refresher falls back to a live build. */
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
    const fetchedAt = String(row.fetched_at ?? "");
    const at = Date.parse(fetchedAt);
    return { payload: row.payload, fetchedAt, ageMs: Number.isFinite(at) ? Date.now() - at : Infinity };
  } catch {
    return null;
  }
}

/** Pass the stored JSON through untouched: parsing and re-serialising a large board is too much CPU for the free Worker plan. */
export function boardSnapshotResponse(snapshot: BoardSnapshot): Response {
  return new Response(snapshot.payload, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, s-maxage=20, stale-while-revalidate=60",
      "x-gl-snapshot-at": snapshot.fetchedAt,
    },
  });
}

export async function serveBoardSnapshot(
  input: string,
  opts: { maxAgeMs?: number; db?: D1Like | null } = {},
): Promise<Response | null> {
  const snapshot = await readBoardSnapshot(boardSnapshotKey(input), opts.db);
  if (!snapshot) return null;
  const maxAge = opts.maxAgeMs ?? BOARD_SNAPSHOT_MAX_AGE_MS;
  if (snapshot.ageMs > maxAge) return null;
  return boardSnapshotResponse(snapshot);
}
