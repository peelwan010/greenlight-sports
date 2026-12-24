import Link from "next/link";
import { ClipboardCheck, SlidersHorizontal, Wrench } from "lucide-react";
import SettingsTabs from "@/components/SettingsTabs";

export const dynamic = "force-dynamic";

const OPTIONS = [
  {
    href: "/settings/sports",
    label: "Switches",
    icon: SlidersHorizontal,
    description: "Turn NBA, MLB and tennis collection and predictions on or off, or let each follow its season calendar.",
  },
  {
    href: "/settings/health",
    label: "Health & repair",
    icon: Wrench,
    description: "Check settlement, learning, quota, sport switches and feeds, and fix each problem with one tap.",
  },
  {
    href: "/settings/operations",
    label: "Operations",
    icon: ClipboardCheck,
    description: "Six live checks for budgets, settlement, PropLine, Actions minutes and key expiry reminders.",
  },
] as const;

export default function SettingsPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p className="label">Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">Settings</h1>
      <div className="mt-4">
        <SettingsTabs />
      </div>
      <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
        Choose a settings section below.
      </p>
      <div className="mt-6 grid gap-3">
        {OPTIONS.map((opt) => {
          const Icon = opt.icon;
          return (
            <Link
              key={opt.href}
              href={opt.href}
              prefetch={false}
              className="card-soft flex items-center justify-between gap-4 p-4 transition-colors hover:border-[var(--gold-line)]"
            >
              <span className="flex min-w-0 items-start gap-3">
                <Icon size={17} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span>
                  <span className="block text-[14px] font-semibold text-[var(--heading)]">{opt.label}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-relaxed text-[var(--muted)]">{opt.description}</span>
                </span>
              </span>
              <span className="shrink-0 text-[13px] font-semibold text-[var(--accent)]">Open →</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
