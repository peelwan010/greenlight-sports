"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/settings/sports", label: "Switches" },
  { href: "/settings/health", label: "Health & repair" },
] as const;

export default function SettingsTabs() {
  const pathname = usePathname();
  return (
    <div role="tablist" aria-label="Settings sections" className="inline-flex rounded-[var(--radius-sm)] border border-white/[0.1] bg-white/[0.03] p-1">
      {TABS.map((tab) => {
        const active = pathname === tab.href || (tab.href === "/settings/sports" && pathname === "/settings");
        return (
          <Link
            key={tab.href}
            href={tab.href}
            prefetch={false}
            role="tab"
            aria-selected={active}
            className={`inline-flex min-h-8 items-center rounded-[3px] px-3 text-[12.5px] font-semibold transition-colors ${
              active
                ? "bg-[var(--accent)] text-[#04120c]"
                : "text-[var(--muted)] hover:bg-white/[0.05] hover:text-[var(--heading)]"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
