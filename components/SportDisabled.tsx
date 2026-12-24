import Link from "next/link";

export default function SportDisabled({
  league,
  label,
  boardPath,
}: {
  league: string;
  label: string;
  boardPath: string;
}) {
  return (
    <div className="card p-6 sm:p-8">
      <p className="label">Sports settings</p>
      <h1 className="mt-1 text-xl font-bold tracking-tight text-[var(--heading)] sm:text-2xl">{label} is switched off</h1>
      <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-[var(--muted)]">
        {league} is disabled in Sports settings, so GreenLight is not fetching fixtures, scores, odds or model updates for it right now. Existing
        historical records are kept. You can turn it back on or hand it back to the season schedule at any time.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Link href="/settings/sports" className="btn btn-primary">
          Open Sports settings
        </Link>
        <Link href={boardPath} className="btn btn-ghost">
          Check again
        </Link>
      </div>
    </div>
  );
}
