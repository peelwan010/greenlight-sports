"use client";

import { Loader2, RefreshCw } from "lucide-react";

export default function BoardPending({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (!loading && error) {
    return (
      <div className="card mx-auto max-w-xl p-8 text-center" role="alert">
        <div className="label mb-2 flex items-center justify-center gap-2 text-[var(--amber)]">
          <span className="gold-rule !bg-[var(--amber)]" aria-hidden="true" />
          Feed unavailable
          <span className="gold-rule rotate-180 !bg-[var(--amber)]" aria-hidden="true" />
        </div>
        <h1 className="font-display text-[30px] font-semibold leading-tight tracking-[-0.03em] text-[var(--heading)]">This board is temporarily unavailable</h1>
        <p className="mx-auto mt-2 max-w-md text-[13.5px] leading-relaxed text-[var(--muted)]">
          The server did not answer this request. Saved data will be shown the moment the server responds again.
        </p>
        <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-[var(--muted)]">{error}</p>
        <button type="button" onClick={onRetry} className="btn btn-primary mt-5">
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Try again
        </button>
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading the board from the latest feed</span>
      <div className="flex items-center justify-between gap-3" aria-hidden="true">
        <h1 className="label !text-[11.5px]">Reading feeds</h1>
        <Loader2 size={14} className="text-[var(--gold)] motion-safe:animate-spin" />
      </div>
      <div className="mt-3 grid gap-2.5" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[88px] animate-pulse rounded-[var(--radius-md)] border border-white/[0.06] bg-white/[0.025] motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
