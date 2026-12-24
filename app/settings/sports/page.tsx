import Link from "next/link";
import SportSettings from "@/components/SportSettings";

export const dynamic = "force-dynamic";

export default function SportSettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">Sports</h1>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
        Choose which leagues GreenLight collects and predicts. A switch that is off stops all provider requests for that sport — no fixtures, scores,
        odds or model updates — while its historical records stay where they are. By default each league follows its season calendar; a manual switch
        overrides the calendar until you set it back.
      </p>
      <div className="mt-6">
        <SportSettings />
      </div>
      <div className="mt-8 border-t border-white/[0.08] pt-5">
        <Link
          href="/settings/health"
          prefetch={false}
          className="card-soft flex items-center justify-between gap-3 p-4 text-[13px] text-[var(--heading)] underline-offset-2 hover:border-[var(--gold-line)]"
        >
          <span>
            <span className="font-semibold">Health &amp; repair</span>
            <span className="mt-0.5 block text-[12px] text-[var(--muted)]">
              Run checks on settlement, learning, quota and feeds, and fix each problem with one tap.
            </span>
          </span>
          <span className="text-[var(--accent)]">Open →</span>
        </Link>
      </div>
    </div>
  );
}
