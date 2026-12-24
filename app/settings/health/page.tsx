import SelfHealPanel from "@/components/SelfHealPanel";
import SettingsTabs from "@/components/SettingsTabs";

export const dynamic = "force-dynamic";

export default function HealthSettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">Health &amp; repair</h1>
      <div className="mt-4">
        <SettingsTabs />
      </div>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
        Every known failure that can happen without code changes is checked here: stuck predictions, ungraded live snapshots, learning that is behind
        new results, exhausted data quota, sport switches contradicting their season, and stale feeds. Each problem has a repair button that runs the
        real operation on the live system and reports back what it changed.
      </p>
      <div className="mt-6">
        <SelfHealPanel />
      </div>
    </div>
  );
}
