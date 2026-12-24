"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, SlidersHorizontal, Wrench, X } from "lucide-react";

const SPORTS: { href: string; label: string; note: string; shortLabel?: string }[] = [
  { href: "/football", label: "Football", note: "EPL, UCL & more" },
  { href: "/basketball", label: "Basketball", note: "NBA" },
  { href: "/baseball", label: "Baseball", note: "MLB", shortLabel: "MLB" },
  { href: "/tennis", label: "Tennis", note: "ATP & WTA" },
];

const PRIMARY: { href: string; label: string; liveDot?: boolean }[] = [
  { href: "/", label: "Overview" },
  { href: "/live", label: "Live", liveDot: true },
];

function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true" className="shrink-0">
      <defs>
        <linearGradient id="gl-tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#16241d" />
          <stop offset="100%" stopColor="#0a100d" />
        </linearGradient>
        <linearGradient id="gl-mark" x1="6" y1="6" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#d1fae5" />
          <stop offset="48%" stopColor="#4ade80" />
          <stop offset="100%" stopColor="#22c55e" />
        </linearGradient>
      </defs>
      <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="6" fill="url(#gl-tile)" stroke="url(#gl-mark)" strokeOpacity="0.55" strokeWidth="1.2" />
      <path d="M11 7.6H25" stroke="var(--gold)" strokeOpacity="0.45" strokeWidth="0.9" strokeDasharray="1.4 2.4" />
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
    <Link href="/" prefetch={false} aria-label="GreenLight home" className="group flex shrink-0 items-center gap-2.5">
      <span className="relative flex items-center justify-center drop-shadow-[0_0_16px_rgba(74,222,128,0.26)] transition-transform duration-200 group-hover:-translate-y-px">
        <LogoMark />
      </span>
      <span className="flex flex-col gap-1 leading-none">
        <span className="font-display bg-[linear-gradient(90deg,#ffffff_0%,#f0f7f2_50%,#86efac_76%,#4ade80_100%)] bg-clip-text text-[22px] font-semibold leading-5 tracking-[-0.04em] text-transparent">
          GreenLight
        </span>
        <span className="block text-[9px] font-bold uppercase tracking-[0.28em] text-[var(--gold)]">Connect the dots</span>
      </span>
    </Link>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMobileOpen(false);
  }

  useEffect(() => {
    if (!mobileOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const navLink = (active: boolean) =>
    `relative inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-sm)] border px-3.5 py-2 text-[13px] font-semibold transition-colors md:min-h-10 ${
      active
        ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--heading)]"
        : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
    }`;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="relative z-30 border-b border-white/[0.08] bg-[#070b09]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Logo />

          <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
            {PRIMARY.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              return (
                <Link key={item.href} href={item.href} prefetch={false} className={navLink(active)} aria-current={active ? "page" : undefined}>
                  {item.liveDot && (
                    <span className={`live-dot inline-block h-1.5 w-1.5 rounded-full ${active ? "bg-[var(--accent)]" : "bg-[var(--live)]"}`} aria-hidden="true" />
                  )}
                  {item.label}
                </Link>
              );
            })}

            {SPORTS.map((s) => {
              const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
              return (
                <Link key={s.href} href={s.href} prefetch={false} className={navLink(active)} aria-current={active ? "page" : undefined} title={s.note}>
                  {s.shortLabel ?? s.label}
                </Link>
              );
            })}

            <Link
              href="/settings/sports" prefetch={false}
              aria-label="Sports settings"
              className={`${navLink(pathname.startsWith("/settings"))} ml-1`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Sports settings
            </Link>
            <Link
              href="/settings/health" prefetch={false}
              aria-label="Health and repair"
              className={`${navLink(pathname.startsWith("/settings/health"))} ml-1`}
            >
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              Health
            </Link>
          </nav>

          <button
            type="button"
            className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--line-strong)] bg-white/[0.03] text-[var(--heading)] lg:hidden"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            aria-controls="mobile-nav"
            onClick={() => setMobileOpen((v) => !v)}
          >
            {mobileOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
            <span className="sr-only">{mobileOpen ? "Close menu" : "Open menu"}</span>
          </button>
        </div>

        {mobileOpen && (
          <nav id="mobile-nav" aria-label="Mobile" className="border-t border-white/[0.08] bg-[#070b09] px-4 pb-5 pt-3 lg:hidden">
            <div className="grid grid-cols-2 gap-1.5">
              {PRIMARY.map((item) => {
                const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={false}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] border px-3.5 text-[14px] font-semibold transition-colors ${
                      active
                        ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--heading)]"
                        : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
                    }`}
                  >
                    {item.liveDot && <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-hidden="true" />}
                    {item.label}
                  </Link>
                );
              })}
            </div>
            <div className="label mt-4 mb-2">Sports</div>
            <div className="grid grid-cols-2 gap-1.5">
              {SPORTS.map((s) => {
                const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
                return (
                  <Link
                    key={s.href}
                    href={s.href} prefetch={false}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-11 items-center justify-between rounded-[var(--radius-sm)] border px-3.5 text-[14px] font-semibold transition-colors ${
                      active
                        ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--accent)]"
                        : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
                    }`}
                  >
                    {s.label}
                    <span className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-[var(--faint)]">{s.shortLabel ?? ""}</span>
                  </Link>
                );
              })}
            </div>
            <div className="mt-4 border-t border-white/[0.08] pt-3">
              <Link
                href="/settings/sports" prefetch={false}
                aria-current={pathname === "/settings/sports" || pathname === "/settings" ? "page" : undefined}
                className={`flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] border px-3.5 text-[14px] font-semibold transition-colors ${
                  pathname === "/settings/sports" || pathname === "/settings"
                    ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--heading)]"
                    : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
                }`}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                Sports settings
              </Link>
              <Link
                href="/settings/health" prefetch={false}
                aria-current={pathname.startsWith("/settings/health") ? "page" : undefined}
                className={`mt-1.5 flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] border px-3.5 text-[14px] font-semibold transition-colors ${
                  pathname.startsWith("/settings/health")
                    ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--heading)]"
                    : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
                }`}
              >
                <Wrench className="h-4 w-4" aria-hidden="true" />
                Health &amp; repair
              </Link>
            </div>
          </nav>
        )}
      </header>

      <nav aria-label="Sports" className="border-b border-white/[0.08] bg-[#070b09] lg:hidden">
        <div className="mx-auto flex max-w-6xl items-center gap-1.5 overflow-x-auto px-4 py-2 sm:px-6">
          {SPORTS.map((s) => {
            const active = pathname === s.href || pathname.startsWith(`${s.href}/`);
            return (
              <Link
                key={s.href}
                href={s.href} prefetch={false}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-10 shrink-0 items-center rounded-[var(--radius-sm)] border px-3.5 text-[12.5px] font-semibold transition-colors ${
                  active
                    ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--accent)]"
                    : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--heading)]"
                }`}
              >
                {s.label}
              </Link>
            );
          })}
        </div>
      </nav>

      {pathname === "/live" ? (
        <div className="flex-1">{children}</div>
      ) : (
        <main className="flex-1">{children}</main>
      )}

      <footer className="relative mt-20 border-t border-white/[0.08] bg-[#050806]/80">
        <div className="pointer-events-none absolute inset-x-0 top-0 mx-auto h-px w-2/3 bg-gradient-to-r from-transparent via-[var(--gold-line)] to-transparent" aria-hidden="true" />
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
          <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
            <div className="max-w-xl">
              <p className="font-display text-[20px] font-medium leading-[1.3] tracking-[-0.025em] text-[var(--heading)]">
                GreenLight is a sports analytics tool, not a betting site or a tipster.
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-[var(--muted)]">
                &ldquo;Likely&rdquo; means the model gives it a higher probability based on data — it is never a guarantee. Odds move, lineups change, and variance is
                real. Only stake what you can afford to lose. 18+.
              </p>
            </div>
            <div className="text-[12px] leading-relaxed text-[var(--faint)] md:max-w-xs md:text-right">
              <div className="label mb-2 md:!text-right">Sources</div>
              <p>Live fixtures &amp; odds: ESPN public feed (DraftKings prices)</p>
              <p>History: openfootball · EPL closing-odds archive · FanDuel logs</p>
              <p>Team news: ESPN injury reports, roster flags &amp; confirmed lineups</p>
              <p className="mt-1.5 text-[var(--muted)]">Model outputs are probabilistic estimates, refreshed on demand.</p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
