import { Suspense } from "react";
import Link from "next/link";
import { getOverviewDashboard } from "@/lib/dashboard-window";
import OverviewTabs from "@/components/OverviewTabs";

export const dynamic = "force-dynamic";

const PILLARS = [
  { n: "01", title: "League-grouped fixture rows with probability strips", body: "Every match is listed under its competition with a live probability strip, so you can read the shape of the model at a glance instead of hunting through a feed." },
  { n: "02", title: "Per-pick hit rate and three-season history", body: "Each selection carries the sample behind it — hit rate, sample size and prior seasons — so a confident call can be told apart from a lucky one." },
  { n: "03", title: "Plain-English reason for every selection", body: "Every pick explains itself in one line: price versus fair probability, form, injuries, tempo or line movement. No black box." },
];

function SectionSkeleton() {
  return (
    <div className="grid gap-2" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-[84px] animate-pulse rounded-[4px] border border-white/[0.06] bg-white/[0.03]" />
      ))}
    </div>
  );
}

async function LiveSections() {
  const overview = await getOverviewDashboard();
  return <OverviewTabs initial={overview} />;
}

export default function Home() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-14">
      <section className="relative overflow-hidden rounded-[4px] border border-white/[0.08] bg-[var(--panel)]/60 px-6 py-8 sm:px-10 sm:py-12">
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[var(--accent)]/70 to-transparent" aria-hidden="true" />
        <div className="label mb-4 text-[var(--accent)]">Consistency-first picks</div>
        <h1 className="text-[30px] font-extrabold leading-[1.1] tracking-tight text-[var(--heading)] sm:text-[46px]">
          <span className="block">Reads the data.</span>
          <span className="block text-[var(--accent)]">Shows its work.</span>
        </h1>
        <p className="mt-5 max-w-2xl text-[14px] leading-relaxed text-[var(--ink)] sm:text-[15px]">
          Every tip comes with the hit rate behind it and a plain-English reason, so you never have to trust the bot blindly.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-2.5">
          <Link href="/football" prefetch={false} className="btn btn-primary">
            See today&apos;s tips
          </Link>
          <Link href="/record" prefetch={false} className="btn">
            How it&apos;s scored
          </Link>
        </div>
      </section>

      <section className="mt-4 overflow-hidden rounded-[4px] border border-white/[0.08] bg-white/[0.015] sm:grid sm:grid-cols-3" aria-label="What every pick includes">
        {PILLARS.map((p) => (
          <div key={p.n} className="border-b border-white/[0.07] p-5 last:border-b-0 sm:border-b-0 sm:border-r sm:p-6 sm:last:border-r-0">
            <div className="label mb-2.5 text-[var(--accent)]">{p.n}</div>
            <h2 className="text-[14.5px] font-semibold leading-snug text-[var(--heading)]">{p.title}</h2>
            <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">{p.body}</p>
          </div>
        ))}
      </section>

      <Suspense fallback={<SectionSkeleton />}>
        <LiveSections />
      </Suspense>
    </div>
  );
}
