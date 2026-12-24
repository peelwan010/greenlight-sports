import SportSettings from "@/components/SportSettings";
import SettingsTabs from "@/components/SettingsTabs";

export const dynamic = "force-dynamic";

export default function SportSettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">Switches</h1>
      <div className="mt-4">
        <SettingsTabs />
      </div>
      <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
        Choose which leagues GreenLight collects and predicts. A switch that is off stops all provider requests for that sport — no fixtures, scores,
        odds or model updates — while its historical records stay where they are. By default each league follows its season calendar; a manual switch
        overrides the calendar until you set it back.
      </p>
      <div className="mt-6">
        <SportSettings />
      </div>
    </div>
  );
}
