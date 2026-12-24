"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV: { href: string; label: string; shortLabel?: string; liveDot?: boolean }[] = [
  { href: "/", label: "Overview" },
  { href: "/live", label: "Live", liveDot: true },
  { href: "/football", label: "Football" },
  { href: "/basketball", label: "Basketball" },
  { href: "/baseball", label: "Baseball", shortLabel: "MLB" },
  { href: "/hockey", label: "Hockey", shortLabel: "NHL" },
  { href: "/nfl", label: "NFL" },
  { href: "/tennis", label: "Tennis" },
  { href: "/settings/sports", label: "Sports settings", shortLabel: "Settings" },
];

function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" className="shrink-0">
      <defs>
        <linearGradient id="gl-tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#15241c" />
          <stop offset="100%" stopColor="#0b120e" />
        </linearGradient>
        <linearGradient id="gl-mark" x1="6" y1="6" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d1fae5" />
          <stop offset="45%" stopColor="var(--accent)" />
          <stop offset="100%" stopColor="#22c55e" />
        </linearGradient>
      </defs>
      <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="4" fill="url(#gl-tile)" stroke="var(--accent)" strokeOpacity="0.45" strokeWidth="1.5" />
      <path d="M11.5 7.5H25" stroke="var(--accent)" strokeOpacity="0.22" strokeWidth="1" strokeDasharray="1.6 2.2" />
      <g transform="translate(6 6)">
        <path d="M17.7 7.55A7.25 7.25 0 1 0 17.7 16.45" stroke="url(#gl-mark)" strokeWidth="3.1" strokeLinecap="round" />
        <path d="M12.4 12H18.6" stroke="url(#gl-mark)" strokeWidth="3.1" strokeLinecap="round" />
        <circle cx="12" cy="12" r="1.35" fill="#0b120e" stroke="#d1fae5" strokeWidth="1.1" />
      </g>
    </svg>
  );
}

function Logo() {
  return (
    <Link href="/" aria-label="GreenLight home" className="flex items-center gap-2.5 shrink-0 group">
      <span className="relative flex items-center justify-center drop-shadow-[0_0_14px_rgba(74,222,128,0.28)] transition-transform duration-200 group-hover:-translate-y-px">
        <LogoMark />
      </span>
      <span className="flex flex-col gap-1.5 leading-none">
        <span className="block font-mono text-[18px] font-extrabold leading-5 tracking-[-0.02em] text-[var(--heading)]">
          Green<span className="text-[var(--accent)]">Light</span>
        </span>
        <span className="block text-[9px] font-bold uppercase tracking-[0.26em] text-[var(--muted)]">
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
      <header className="relative z-40 border-b border-white/[0.07] bg-[var(--bg)]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-col gap-2.5 px-4 py-3 sm:px-6 md:flex-row md:items-center md:justify-between md:gap-4">
          <Logo />
          <nav aria-label="Main" className="grid w-full grid-cols-5 gap-0.5 md:flex md:w-auto md:flex-wrap md:items-center md:justify-end md:gap-1">
            {NAV.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`inline-flex min-h-11 items-center justify-center rounded-[4px] px-0.5 py-2 text-center text-[11px] font-semibold leading-tight transition-colors sm:px-2 sm:text-[12px] md:min-h-9 md:px-3.5 md:text-[13px] ${
                    active
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "text-[var(--muted)] hover:bg-white/[0.06] hover:text-[var(--heading)]"
                  }`}
                >
                  {item.liveDot && (
                    <span className={`live-dot mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${active ? "bg-[var(--on-accent)]" : "bg-[var(--live)]"}`} aria-hidden="true" />
                  )}
                  {item.shortLabel ? (
                    <>
                      <span className="sm:hidden">{item.shortLabel}</span>
                      <span className="hidden sm:inline">{item.label}</span>
                    </>
                  ) : (
                    item.label
                  )}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      {pathname === "/live" ? (
        <div className="flex-1">{children}</div>
      ) : (
        <main className="flex-1">{children}</main>
      )}

      <footer className="mt-16 border-t border-white/[0.07] bg-black/20">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div className="max-w-xl">
              <p className="text-sm font-semibold text-[var(--heading)]">GreenLight is a sports analytics tool, not a betting site or a tipster.</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--muted)]">
                &ldquo;Likely&rdquo; means the model gives it a higher probability based on data — it is never a guarantee. Odds move, lineups change, and variance is
                real. Only stake what you can afford to lose. 18+.
              </p>
            </div>
            <div className="text-[12px] leading-relaxed text-[var(--faint)] md:text-right">
              <p>Live fixtures &amp; odds: ESPN public feed (DraftKings prices)</p>
              <p>History: openfootball · EPL closing-odds archive · FanDuel logs</p>
              <p>Team news: ESPN injury reports, roster flags &amp; confirmed lineups</p>
              <p className="mt-1 text-[var(--muted)]">Model outputs are probabilistic estimates, refreshed on demand.</p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
