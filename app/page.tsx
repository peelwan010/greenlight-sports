import { Suspense } from "react";
import Link from "next/link";
import { getFootballBoard } from "@/lib/football";
import type { Fixture } from "@/lib/football";
import { getBasketballBoard } from "@/lib/basketball";
import type { BasketballBoard } from "@/lib/basketball";
import { formatKickoff, pct } from "@/lib/format";
import { ProbBar, SectionHead, VerdictPill } from "@/components/ui";

export const dynamic = "force-dynamic";

const PILLARS = [
  { n: "01", title: "League-grouped fixture rows with probability strips", body: "Each match carries the model's home/draw/away split as one readable strip." },
  { n: "02", title: "Per-pick hit rate and three-season history", body: "Every market shows how often the same call landed in earlier seasons, not just this one." },
  { n: "03", title: "Plain-English reason for every selection", body: "The model writes out what drove the number — form, injuries, rest or price." },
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

async function loadFootball(): Promise<Fixture[] | null> {
  try {
    return (await getFootballBoard({ days: 5 })).fixtures;
  } catch {
    return null;
  }
}

async function loadBasketball(): Promise<BasketballBoard | null> {
  try {
    return await getBasketballBoard({});
  } catch {
    return null;
  }
}

async function FootballSection() {
  const fixtures = await loadFootball();
  if (!fixtures) {
    return (
      <p className="card-soft p-4 text-[13px] leading-relaxed text-[#ffd489]">
        Live football data could not be loaded just now. Refresh this page to try again.
      </p>
    );
  }
  return <LeagueRows fixtures={fixtures} />;
}

async function BasketballSection() {
  const board = await loadBasketball();
  if (!board) {
    return (
      <p className="card-soft p-4 text-[13px] leading-relaxed text-[#ffd489]">
        Live basketball data could not be loaded just now. Refresh this page to try again.
      </p>
    );
  }
  return <PropRows board={board} />;
}

function LeagueRows({ fixtures }: { fixtures: Fixture[] }) {
  const grouped = new Map<string, Fixture[]>();
  for (const fx of fixtures) {
    const list = grouped.get(fx.leagueShort) ?? [];
    if (list.length < 2) list.push(fx);
    grouped.set(fx.leagueShort, list);
  }
  const rows = [...grouped.values()].flat().slice(0, 6);
  if (rows.length === 0) {
    return <p className="card-soft p-4 text-[13px] text-[#9aa5b1]">No upcoming football fixtures in the next five days. Check back closer to kick-off.</p>;
  }
  return (
    <div className="card divide-y divide-white/[0.06]">
      {rows.map((fx) => {
        const pick = fx.topPicks[0] ?? null;
        const h = pick?.hist ?? null;
        return (
          <div key={fx.id} className="p-3.5 sm:p-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="label">{fx.leagueShort}</span>
              <span className="mono text-[11.5px] text-[#8b96a1]">{formatKickoff(fx.kickoff)}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="text-[14px] font-semibold text-[#f4f7fa]">
                {fx.home.short} <span className="text-[#7e8993]">vs</span> {fx.away.short}
              </div>
              {pick ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                  <span className="font-semibold text-[#e8edf2]">{pick.label}</span>
                  <span className="mono text-[#4ade80]">{pct(pick.prob)}</span>
                  <VerdictPill verdict={pick.verdict} small />
                </div>
              ) : null}
            </div>
            <div className="mt-2.5">
              <ProbBar
                height={6}
                parts={[
                  { label: "Home", value: fx.headline.home, color: "#4ade80" },
                  { label: "Draw", value: fx.headline.draw, color: "#9fb0c4" },
                  { label: "Away", value: fx.headline.away, color: "#6bb8ff" },
                ]}
              />
            </div>
            {pick && h ? (
              <p className="mt-2 text-[12px] leading-relaxed text-[#b6c0cb]">
                <span className="mono text-[#f4f7fa]">
                  {h.hit}/{h.n} ({pct(h.rate)})
                </span>{" "}
                in this strength band across {h.seasons.length} season{h.seasons.length === 1 ? "" : "s"}.
              </p>
            ) : null}
            {fx.dots[0] ? <p className="mt-1 text-[12px] leading-relaxed text-[#9aa5b1]">{fx.dots[0]}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

function PropRows({ board }: { board: BasketballBoard }) {
  if (board.topPicks.length === 0) {
    return <p className="card-soft p-4 text-[13px] text-[#9aa5b1]">No player props clear the threshold for today&apos;s games. That happens on light slates — nothing is forced.</p>;
  }
  return (
    <div className="card divide-y divide-white/[0.06]">
      {board.topPicks.slice(0, 4).map((p, i) => (
        <div key={`${p.key}-${p.playerId ?? i}-${i}`} className="p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="text-[14px] font-semibold text-[#f4f7fa]">
              {p.playerName ?? "Player"}{" "}
              <span className="text-[12px] font-normal text-[#8b96a1]">
                {p.team ?? ""}
                {p.opp ? ` vs ${p.opp}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="font-semibold text-[#e8edf2]">
                {p.side === "over" ? "Over" : "Under"} {p.line} {p.statLabel}
              </span>
              <span className="mono text-[#4ade80]">{pct(p.prob)}</span>
              <VerdictPill verdict={p.verdict} small />
            </div>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-[#b6c0cb]">
            Cleared the line in{" "}
            <span className="mono text-[#f4f7fa]">
              {p.hitSeason.hits}/{p.hitSeason.n} ({pct(p.hitSeason.rate)})
            </span>{" "}
            this season
            {p.hitPrev ? (
              <>
                {" "}
                and{" "}
                <span className="mono text-[#f4f7fa]">
                  {p.hitPrev.hits}/{p.hitPrev.n} ({pct(p.hitPrev.rate)})
                </span>{" "}
                last season
              </>
            ) : null}
            .
          </p>
          {p.gapNote ? <p className="mt-1 text-[12px] leading-relaxed text-[#9aa5b1]">{p.gapNote}</p> : null}
        </div>
      ))}
    </div>
  );
}

export default function Home() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <section className="relative overflow-hidden rounded-[4px] border border-white/[0.08] bg-[#161b22]/60 p-5 sm:p-8">
        <div className="relative">
          <div className="label mb-3">Consistency-first picks</div>
          <h1 className="max-w-3xl text-[30px] font-extrabold leading-[1.08] tracking-tight text-[#f4f7fa] sm:text-[52px]">
            Read the data. <span className="text-[#4ade80]">Shows its work.</span>
          </h1>
          <p className="mt-4 max-w-2xl text-[14px] leading-relaxed text-[#c2ced6] sm:text-[15px]">
            Every tip comes with the hit rate behind it and a plain-English reason, so you never have to trust the bot blindly.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Link href="/football" prefetch={false} className="btn btn-primary">
              See today&apos;s tips
            </Link>
            <Link href="/record" prefetch={false} className="btn">
              How it&apos;s scored
            </Link>
          </div>
        </div>
      </section>

      <section className="mt-5 grid gap-3 sm:grid-cols-3" aria-label="What every pick includes">
        {PILLARS.map((p) => (
          <div key={p.n} className="card-soft p-4">
            <div className="label mb-2">{p.n}</div>
            <h2 className="text-[14px] font-semibold leading-snug text-[#f4f7fa]">{p.title}</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#9aa5b1]">{p.body}</p>
          </div>
        ))}
      </section>

      <section className="mt-10">
        <SectionHead
          eyebrow="Football"
          title="Today's fixtures and calls"
          sub="Grouped by league, with the model's match probabilities and the history behind each pick."
          right={
            <Link href="/football" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[#4ade80]">
              All football tips
            </Link>
          }
        />
        <Suspense fallback={<SectionSkeleton />}>
          <FootballSection />
        </Suspense>
      </section>

      <section className="mt-10">
        <SectionHead
          eyebrow="Basketball"
          title="Player props worth a look"
          sub="Each line is checked against how often the player actually cleared it this season and last."
          right={
            <Link href="/basketball" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[#4ade80]">
              All basketball tips
            </Link>
          }
        />
        <Suspense fallback={<SectionSkeleton />}>
          <BasketballSection />
        </Suspense>
      </section>
    </div>
  );
}
