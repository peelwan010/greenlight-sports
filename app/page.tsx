import Link from "next/link";
import { ArrowDown, ArrowUpRight, Check, ShieldCheck } from "lucide-react";
import OverviewTabs from "@/components/OverviewTabs";

const MODEL_SHEET = [
  {
    n: "01",
    label: "Chance column",
    body: "Confidence tiers colour the chance column, not the whole card.",
  },
  {
    n: "02",
    label: "Monte Carlo detail",
    body: "Monte Carlo detail expands in place under each selection.",
  },
  {
    n: "03",
    label: "Bookmaker quotes",
    body: "Bookmaker quotes listed small under every verified line.",
  },
];

const READ_KEYS = ["Best market price", "Simulation win chance", "Three-season record"];

export default function Home() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
      <section className="hero-observatory relative isolate overflow-hidden rounded-[var(--radius-md)] border border-[var(--line)] p-6 shadow-[var(--shadow-float)] sm:p-10 lg:p-12">
        <span className="pointer-events-none absolute left-3 top-3 h-4 w-4 border-l border-t border-[var(--gold)]/55" aria-hidden="true" />
        <span className="pointer-events-none absolute right-3 top-3 h-4 w-4 border-r border-t border-[var(--gold)]/55" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 border-b border-l border-[var(--gold)]/55" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-3 right-3 h-4 w-4 border-b border-r border-[var(--gold)]/55" aria-hidden="true" />

        <div className="relative grid gap-10 lg:grid-cols-[1.12fr_0.88fr] lg:items-end lg:gap-14">
          <div>
            <p className="flex flex-wrap items-center gap-2.5 text-[11px] font-bold uppercase tracking-[0.22em] text-[var(--gold)]">
              <span className="inline-block h-1 w-1 rounded-full bg-[var(--gold)]" aria-hidden="true" />
              Football · Basketball · MLB · Tennis
            </p>

            <h1 className="mt-5 max-w-[13ch] text-[40px] font-semibold leading-[0.98] tracking-[-0.045em] text-[var(--heading)] sm:text-[56px] lg:text-[64px]">
              Every pick, measured{" "}
              <span className="bg-gradient-to-r from-[#e6ecf5] via-[#7dd3fc] to-[#38bdf8] bg-clip-text text-transparent">against the model.</span>
            </h1>

            <p className="mt-5 max-w-xl text-[14.5px] leading-relaxed text-[var(--muted)] sm:text-[15.5px]">
              Match odds, simulation win chance and the last three seasons of results sit on one line, so you can judge a bet without reading a paragraph.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-3">
              <a href="#today-board" className="btn btn-primary">
                Open today&apos;s board
                <ArrowDown className="h-4 w-4" aria-hidden="true" />
              </a>
              <Link href="/live" className="btn">
                Live board
                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>

            <div className="mt-9 grid grid-cols-3 gap-px overflow-hidden rounded-[var(--radius-sm)] border border-[var(--line)] bg-[var(--line)]">
              {READ_KEYS.map((key, index) => (
                <div key={key} className="bg-[var(--panel)]/90 px-3 py-3.5 sm:px-4">
                  <span className="mono block text-[10px] text-[var(--gold)]">0{index + 1}</span>
                  <span className="mt-1.5 block text-[11px] font-semibold leading-snug text-[var(--ink)] sm:text-[12px]">{key}</span>
                </div>
              ))}
            </div>
          </div>

          <aside className="relative overflow-hidden rounded-[var(--radius-sm)] border border-[var(--line-strong)] bg-[#0a110d]/90 p-5 shadow-[var(--shadow-card)] sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="label !text-[10px] !tracking-[0.18em] text-[var(--gold)]">Model sheet</p>
                <h2 className="mt-2 text-[23px] font-semibold leading-[1.1] tracking-[-0.03em] text-[var(--heading)]">
                  Read any pick in three passes.
                </h2>
              </div>
              <span className="mono shrink-0 rounded-[var(--radius-sm)] border border-[var(--line)] bg-white/[0.03] px-2 py-1 text-[10px] uppercase tracking-[0.12em] text-[var(--faint)]">
                3 checks
              </span>
            </div>

            <ol className="mt-5 border-t border-[var(--line)]">
              {MODEL_SHEET.map((item) => (
                <li key={item.n} className="grid grid-cols-[32px_1fr] gap-3 border-b border-[var(--line)] py-4">
                  <span className="mono pt-0.5 text-[11px] font-semibold text-[var(--gold)]">{item.n}</span>
                  <div>
                    <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--heading)]">
                      <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                      {item.label}
                    </div>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">{item.body}</p>
                  </div>
                </li>
              ))}
            </ol>

            <p className="mt-5 flex items-start gap-2.5 text-[11.5px] leading-relaxed text-[var(--faint)]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--gold)]" aria-hidden="true" />
              Every number is a probabilistic estimate, not a guarantee. The model shows its work so you can decide whether the price is worth taking.
            </p>
          </aside>
        </div>
      </section>

      <div id="today-board" className="scroll-mt-24 pt-10 sm:pt-12">
        <OverviewTabs />
      </div>
    </div>
  );
}
