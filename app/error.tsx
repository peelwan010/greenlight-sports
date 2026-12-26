"use client";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-16 text-center" role="alert">
      <div className="label mb-2 text-[var(--amber)]">Something went wrong</div>
      <h1 className="text-[24px] font-bold tracking-tight text-[var(--heading)]">This page hit an unexpected error</h1>
      <p className="mt-2 text-[13px] leading-relaxed text-[var(--muted)]">
        The live feed or bundled data failed while rendering. Nothing was changed — try loading it again.
      </p>
      <button type="button" onClick={() => reset()} className="btn btn-primary mt-5">
        Try again
      </button>
    </div>
  );
}
