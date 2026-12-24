"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/settings/sports", label: "Switches" },
  { href: "/settings/health", label: "Health & repair" },
  { href: "/settings/operations", label: "Operations" },
] as const;

export default function SettingsTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings sections" className="no-scrollbar max-w-full overflow-x-auto">
      <div className="inline-flex rounded-[var(--radius-sm)] border border-white/[0.1] bg-white/[0.03] p-1">
        {TABS.map((tab) => {
          const active = pathname === tab.href || (tab.href === "/settings/sports" && pathname === "/settings");
          return (
            <Link
              key={tab.href}
              href={tab.href}
              prefetch={false}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-[4px] px-3 text-[12.5px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                active
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "text-[var(--muted)] hover:bg-white/[0.05] hover:text-[var(--heading)]"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
