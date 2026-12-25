import AccuracyReportPanel from "@/components/AccuracyReport";
import OperationsPanel from "@/components/OperationsPanel";
import SettingsTabs from "@/components/SettingsTabs";

export const dynamic = "force-dynamic";

export default function OperationsSettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">Operations</h1>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
        The six things that keep refresh, settlement and budgets alive. Live checks refresh on load; key expiry dates stay in this browser.
      </p>
      <div className="mt-4">
        <SettingsTabs />
      </div>
      <div className="mt-6">
        <OperationsPanel />
      </div>
      <div className="mt-6">
        <AccuracyReportPanel />
      </div>
      <p className="mt-4 text-[11.5px] leading-relaxed text-[var(--muted)]">
        A red row links to the fix in Health. Amber rows are watches, not failures. GitHub links open in a new tab.
      </p>
    </div>
  );
}
