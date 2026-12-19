"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "Today" },
  { href: "/football", label: "Football" },
  { href: "/basketball", label: "Basketball" },
  { href: "/record", label: "Track record" },
];

function Logo() {
  return (
    <Link href="/" prefetch={false} className="flex items-center gap-2.5 shrink-0 group">
      <span className="relative flex h-9 w-9 items-center justify-center rounded-md bg-[#4ade80] shadow-[0_0_28px_rgba(74,222,128,0.3)]">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="6" cy="17" r="2.6" fill="#0c1210" />
          <circle cx="17.5" cy="6.5" r="2.6" fill="#0c1210" />
          <path d="M8.2 15.2C10.5 11 13.2 9.2 15.5 8.2" stroke="#0c1210" strokeWidth="2.1" strokeLinecap="round" />
          <path d="M11.4 6.2h8.4v8.4" stroke="#0c1210" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" transform="rotate(0 12 12)" />
        </svg>
      </span>
      <span className="leading-none">
        <span className="block font-mono text-[17px] font-bold tracking-tight text-white">
          Green<span className="text-[#4ade80]">Light</span>
        </span>
        <span className="mt-1 block text-[9.5px] font-semibold uppercase tracking-[0.22em] text-[#7e8993]">
          Connect the dots
        </span>
      </span>
    </Link>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#0e1116]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-4 py-3 sm:px-6 md:flex-row md:items-center md:justify-between md:gap-4">
          <Logo />
          <nav aria-label="Main" className="hide-scroll-x -mx-1 flex items-center gap-1 px-1">
            {NAV.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={false}
                  className={`shrink-0 rounded-[4px] px-3.5 py-1.5 text-[13px] font-semibold transition-colors ${
                    active
                      ? "bg-[#4ade80] text-[#0c1210]"
                      : "text-[#9aa5b1] hover:bg-white/[0.06] hover:text-white"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1">{children}</main>

      <footer className="mt-16 border-t border-white/[0.07] bg-black/20">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div className="max-w-xl">
              <p className="text-sm font-semibold text-white">GreenLight is an analytics tool, not a bookmaker or a tipster.</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#9aa5b1]">
                &ldquo;Likely&rdquo; means the model gives it a higher probability based on data — it is never a guarantee. Odds move, lineups change, and variance is
                real. Only stake what you can afford to lose. 18+.
              </p>
            </div>
            <div className="text-[12px] leading-relaxed text-[#7e8993] md:text-right">
              <p>Live fixtures &amp; odds: ESPN public feed (DraftKings prices)</p>
              <p>History: openfootball · EPL closing-odds archive · FanDuel logs</p>
              <p>Team news: ESPN injury reports, roster flags &amp; confirmed lineups</p>
              <p className="mt-1 text-[#9aa5b1]">Model outputs are probabilistic estimates, refreshed on demand.</p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
