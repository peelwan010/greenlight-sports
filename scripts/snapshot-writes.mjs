export const SNAPSHOT_WRITE_ESTIMATE = 4;
export const SNAPSHOT_BUDGET_OPTS = { live: false, essential: true };

const REPLACE_SQL =
  "INSERT INTO feed_snapshots (url, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at";

/**
 * Build the D1 batch for one snapshot run. Only changed snapshots and the
 * schedule row are written; snapshots the run verified as unchanged are never
 * touched, so a quiet run costs no snapshot writes at all.
 */
export function buildSnapshotBatch({ pending, meta, metaKey, completedAt }) {
  const batch = [];
  for (const item of pending) {
    if (item.kind && item.kind !== "replace") continue;
    batch.push({ sql: REPLACE_SQL, params: [item.key, item.body, item.at] });
  }
  batch.push({ sql: REPLACE_SQL, params: [metaKey, JSON.stringify(meta), completedAt.toISOString()] });
  return batch;
}
