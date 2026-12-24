export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-10" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading GreenLight data</span>

      <div className="hero-observatory relative overflow-hidden rounded-[var(--radius-md)] border border-[var(--line)] px-6 py-10 sm:px-10 sm:py-14 lg:px-14 lg:py-16">
        <div className="relative grid items-center gap-10 lg:grid-cols-[1.1fr_0.9fr] lg:gap-14">
          <div>
            <div className="label text-[var(--accent)]">Football · Basketball · MLB · Tennis</div>
            <div className="mt-5 h-12 w-80 max-w-full animate-pulse rounded-[var(--radius-sm)] bg-white/[0.06] motion-reduce:animate-none sm:h-16 sm:w-[26rem]" aria-hidden="true" />
            <div className="mt-2 h-12 w-64 max-w-full animate-pulse rounded-[var(--radius-sm)] bg-white/[0.05] motion-reduce:animate-none sm:h-16 sm:w-[20rem]" aria-hidden="true" />
            <div className="mt-6 h-4 w-full max-w-lg animate-pulse rounded-[var(--radius-sm)] bg-white/[0.04] motion-reduce:animate-none" aria-hidden="true" />
            <div className="mt-2 h-4 w-3/4 max-w-md animate-pulse rounded-[var(--radius-sm)] bg-white/[0.04] motion-reduce:animate-none" aria-hidden="true" />
            <div className="mt-8 h-11 w-44 animate-pulse rounded-[var(--radius-sm)] bg-white/[0.07] motion-reduce:animate-none" aria-hidden="true" />
          </div>
          <div className="mx-auto w-full max-w-[420px] animate-pulse rounded-[var(--radius-sm)] border border-[var(--line)] bg-white/[0.025] p-7 motion-reduce:animate-none" aria-hidden="true">
            <div className="h-3 w-24 rounded-[var(--radius-sm)] bg-white/[0.06]" />
            <div className="mt-5 h-8 w-3/4 rounded-[var(--radius-sm)] bg-white/[0.06]" />
            <div className="my-5 h-px bg-white/[0.08]" />
            {[0, 1, 2].map((i) => (
              <div key={i} className="mb-4 flex gap-3">
                <div className="h-7 w-7 shrink-0 rounded-[var(--radius-sm)] bg-white/[0.06]" />
                <div className="flex-1">
                  <div className="h-3.5 w-1/2 rounded-[var(--radius-sm)] bg-white/[0.06]" />
                  <div className="mt-2 h-3 w-4/5 rounded-[var(--radius-sm)] bg-white/[0.04]" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-10 grid gap-3" aria-hidden="true">
        <div className="h-9 w-56 animate-pulse rounded-[var(--radius-sm)] bg-white/[0.05] motion-reduce:animate-none" />
        <div className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[68px] w-[132px] animate-pulse rounded-[var(--radius-sm)] border border-[var(--line)] bg-white/[0.025] motion-reduce:animate-none" />
          ))}
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="h-[150px] animate-pulse rounded-[var(--radius-md)] border border-[var(--line)] bg-white/[0.025] motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  );
}
