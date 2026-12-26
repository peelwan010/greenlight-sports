"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Clock3 } from "lucide-react";
import { formatAge } from "@/lib/fetch-board";
import { formatTimeIST } from "@/lib/format";

/**
 * Always-visible age of the saved snapshot behind a board. When the snapshot is
 * past its freshness window the server and client hide picks, odds and live
 * scores; fixtures and results stay visible.
 */
export default function StaleBanner({ snapshotAt, stale = false }: { snapshotAt: string | null; stale?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  if (!snapshotAt) return null;
  if (!stale) {
    return (
      <div
        className="card-soft flex items-center gap-2 px-3 py-2 text-[11.5px] text-[var(--muted)]"
        role="status"
        data-snapshot-age={snapshotAt}
      >
        <Clock3 size={13} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <span>
          Last updated <strong className="font-semibold text-[var(--ink)]">{formatAge(snapshotAt, now)}</strong> — saved
          board snapshot, refreshed automatically.
        </span>
      </div>
    );
  }
  return (
    <div
      className="card-soft flex items-start gap-2.5 p-3.5 text-[12.5px] leading-relaxed text-[var(--amber)]"
      role="status"
      data-snapshot-age={snapshotAt}
      data-snapshot-stale="true"
    >
      <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>
        Last updated <strong className="font-semibold">{formatAge(snapshotAt, now)}</strong> (
        {formatTimeIST(snapshotAt)} IST) — saved data is older than
        the freshness window, so live data, picks and odds are hidden because they may be out of date. Fixtures and
        results are still shown while the next snapshot is prepared.
      </span>
    </div>
  );
}
