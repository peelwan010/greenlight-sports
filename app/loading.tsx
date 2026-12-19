export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6" role="status" aria-live="polite">
      <span className="sr-only">Loading GreenLight data</span>
      <div className="h-[190px] animate-pulse rounded-[4px] border border-white/[0.08] bg-white/[0.04]" />
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[104px] animate-pulse rounded-[4px] border border-white/[0.06] bg-white/[0.03]" />
        ))}
      </div>
      <div className="mt-8 grid gap-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[64px] animate-pulse rounded-[4px] border border-white/[0.06] bg-white/[0.03]" />
        ))}
      </div>
    </div>
  );
}
