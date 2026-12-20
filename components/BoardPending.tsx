"use client";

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
      <div className="mx-auto max-w-xl px-4 py-10 text-center" role="alert">
        <div className="label mb-2">Could not load the board</div>
        <h1 className="text-[20px] font-semibold text-[var(--heading)]">The feed is retrying in the background</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--muted)]">{error}</p>
        <button type="button" onClick={onRetry} className="btn btn-primary mt-5">
          Try again
        </button>
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">Loading board</span>
      <div className="grid gap-2" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[84px] animate-pulse rounded-[4px] border border-white/[0.06] bg-white/[0.03]" />
        ))}
      </div>
    </div>
  );
}
