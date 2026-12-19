import { Suspense } from "react";
import Link from "next/link";
import { getFootballBoard } from "@/lib/football";
import type { Fixture, FootballBoard } from "@/lib/football";
import { getBasketballBoard } from "@/lib/basketball";
import type { BasketballBoard } from "@/lib/basketball";
import { formatKickoff, formatTimeIST, pct } from "@/lib/format";
import { ProbBar, SectionHead, VerdictPill } from "@/components/ui";
import { buildOpportunities } from "@/lib/opportunities";
import type { Decision, Opportunity } from "@/lib/decision";
import { anyEspnStale } from "@/lib/espn";
import { FOOTBALL_MODEL_VERSION, BASKETBALL_MODEL_VERSION } from "@/lib/ledger";
import { loadThreeDayBoards } from "@/lib/day-service";
import DayTabs from "@/components/DayTabs";

export const dynamic = "force-dynamic";

const PILLARS = [
  { n: "01", title: "Ranked picks, not a pick flood", body: "Every selection gets a rule-based decision — best value or high confidence only — with the price, fair odds and the reason written out." },
  { n: "02", title: "No price means no value claim", body: "Player props and unvalidated markets stay projections. A bet is only suggested when the best available price beats the fair probability." },
  { n: "03", title: "Every result is logged and scored", body: "Predictions settle in a durable ledger, so the track record page shows how each market has actually performed." },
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

async function loadFootball(): Promise<FootballBoard | null> {
  try {
    return await getFootballBoard({ days: 4 });
  } catch {
    return null;
  }
}

async function loadBasketball(): Promise<BasketballBoard | null> {
  try {
    return await getBasketballBoard({ days: 4 });
  } catch {
    return null;
  }
}

const DECISION_CLASS: Record<Decision, string> = {
  BET: "pill pill-green",
  LEAN: "pill pill-lean",
  "NO BET": "pill pill-neutral",
};

function DecisionPill({ d }: { d: Decision }) {
  return <span className={DECISION_CLASS[d]}>{d}</span>;
}

function OpportunityCard({ o }: { o: Opportunity }) {
  const when = o.kickoff ? formatKickoff(o.kickoff) : "Today";
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="label">{o.sport === "football" ? "Football" : "Basketball"} · {o.league}</span>
          <span className="mono text-[11px] text-[#8b96a1]">{when}</span>
        </div>
        <DecisionPill d={o.decision} />
      </div>
      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="text-[14.5px] font-semibold text-white">
          {o.player ? `${o.player} · ${o.match}` : o.match}
        </div>
        <div className="text-[12.5px] font-semibold text-[#e8edf2]">{o.market}: {o.selection}</div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-4">
        <div>
          <div className="label !text-[10px]">Price (best)</div>
          <div className="mono text-[#f4f7fa]">{o.odds !== null ? o.odds.toFixed(2) : "No price"}{o.provider ? <span className="ml-1 text-[10px] text-[#7e8993]">{o.provider}</span> : null}</div>
        </div>
        <div>
          <div className="label !text-[10px]">Fair odds</div>
          <div className="mono text-[#f4f7fa]">{o.fairOdds !== null ? o.fairOdds.toFixed(2) : "—"}</div>
        </div>
        <div>
          <div className="label !text-[10px]">Fair probability</div>
          <div className="mono text-[#f4f7fa]">{pct(o.fairProb)}</div>
        </div>
        <div>
          <div className="label !text-[10px]">Reliability</div>
          <div className="mono text-[#f4f7fa]">{o.reliability.level}{o.reliability.n ? ` (n=${o.reliability.n})` : ""}</div>
        </div>
      </div>
      {o.injuryStatus || o.gapLift ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#9aa5b1]">
          {o.injuryStatus ? <span>Injury: {o.injuryStatus}</span> : null}
          {o.gapLift ? <span>Gap lift ×{o.gapLift.toFixed(2)} (not priced)</span> : null}
        </div>
      ) : null}
      {o.reasons.length > 0 ? (
        <ul className="mt-2 grid gap-0.5 text-[12px] leading-relaxed text-[#b6c0cb]">
          {o.reasons.slice(0, 3).map((r) => <li key={r}>· {r}</li>)}
        </ul>
      ) : null}
      {o.risks.length > 0 ? (
        <ul className="mt-1 grid gap-0.5 text-[12px] leading-relaxed text-[#ffd489]">
          {o.risks.slice(0, 3).map((r) => <li key={r}>! {r}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

function Dashboard({ opportunities, football, basketball }: {
  opportunities: Opportunity[];
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
}) {
  const bettable = opportunities.filter((o) => o.decision === "BET");
  const leans = opportunities.filter((o) => o.decision === "LEAN");
  const stale = anyEspnStale();

  return (
    <>
      <section className="mt-2" aria-label="Top picks">
        <SectionHead
          eyebrow="Betting desk"
          title="Top picks"
          sub="The best value and highest-confidence selections, ranked by probability calibration, historical reliability and data quality."
        />
        {opportunities.length === 0 ? (
          <p className="card-soft p-5 text-[13px] text-[#9aa5b1]">No selections available yet. Live feeds may still be loading — refresh in a moment.</p>
        ) : bettable.length + leans.length === 0 ? (
          <p className="card-soft p-5 text-[13px] text-[#ffd489]">No bet qualifies right now. The best price on every selection does not beat the fair probability by enough. That is a decision, not a failure.</p>
        ) : (
          <div className="grid gap-4">
            {[...bettable, ...leans].slice(0, 6).map((o) => <OpportunityCard key={o.id} o={o} />)}
          </div>
        )}
      </section>

      <details className="mt-12 rounded-[4px] border border-white/[0.07] bg-white/[0.015]" aria-label="Data and model status">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4ade80] sm:px-5">
          <span className="label !text-[10px]">Data and model status</span>
          <span className="mono text-[11px] text-[#7e8993]">{stale ? "cached fallback" : "live"} · tap to view</span>
        </summary>
        <div className="grid gap-5 border-t border-white/[0.07] px-4 py-5 text-[12.5px] sm:grid-cols-2 sm:px-5 lg:grid-cols-4">
          <div>
            <div className="label !text-[10px]">Football feed</div>
            <div className="mt-1 text-[#e8edf2]">{football ? `${football.fixtures.length} fixtures · ratings through ${football.ratingsThrough}` : "Unavailable — showing fallback or retry"}</div>
            <div className="mt-0.5 text-[11px] text-[#7e8993]">{football ? `Fetched ${formatTimeIST(football.fetchedAt)}` : "No cached response"}</div>
          </div>
          <div>
            <div className="label !text-[10px]">Basketball feed</div>
            <div className="mt-1 text-[#e8edf2]">{basketball ? `${basketball.games.length} games · ${basketball.topPicks.length} props over threshold` : "Unavailable — showing fallback or retry"}</div>
            <div className="mt-0.5 text-[11px] text-[#7e8993]">{basketball ? `Fetched ${formatTimeIST(basketball.fetchedAt)}` : "No cached response"}</div>
          </div>
          <div>
            <div className="label !text-[10px]">Models and calibration</div>
            <div className="mt-1 text-[#e8edf2]">{FOOTBALL_MODEL_VERSION} · {BASKETBALL_MODEL_VERSION}</div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-[#7e8993]">Football 1X2 and goals anchored to no-vig market fair odds; props Platt-calibrated; team basketball markets untested</div>
          </div>
          <div>
            <div className="label !text-[10px]">Freshness</div>
            <div className="mt-1 text-[#e8edf2]">{stale ? "Serving last-good cached ESPN response" : "Live / recently cached ESPN data"}</div>
            <div className="mt-0.5 text-[11px] text-[#7e8993]">Cache 180 s · retry once · 8 s timeout per request</div>
          </div>
        </div>
      </details>
    </>
  );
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
    return <p className="card-soft p-4 text-[13px] text-[#9aa5b1]">No upcoming football fixtures in the next two days. Check back closer to kick-off.</p>;
  }
  return (
    <div className="card divide-y divide-white/[0.06]">
      {rows.map((fx) => {
        const pick = fx.topPicks[0] ?? null;
        const h = pick?.hist ?? null;
        return (
          <div key={fx.id} className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="label">{fx.leagueShort}</span>
              <span className="mono text-[11.5px] text-[#8b96a1]">{formatKickoff(fx.kickoff)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <div className="text-[14.5px] font-semibold text-[#f4f7fa]">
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
            <div className="mt-3">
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
              <p className="mt-3 text-[12px] leading-relaxed text-[#b6c0cb]">
                <span className="mono text-[#f4f7fa]">
                  {h.hit}/{h.n} ({pct(h.rate)})
                </span>{" "}
                in this strength band across {h.seasons.length} season{h.seasons.length === 1 ? "" : "s"}.
              </p>
            ) : null}
            {fx.dots[0] ? <p className="mt-1.5 text-[12px] leading-relaxed text-[#9aa5b1]">{fx.dots[0]}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

function PropRows({ board }: { board: BasketballBoard }) {
  if (board.topPicks.length === 0) {
    return <p className="card-soft p-5 text-[13px] text-[#9aa5b1]">No player props clear the threshold for today&apos;s games. That happens on light slates — nothing is forced.</p>;
  }
  return (
    <div className="card divide-y divide-white/[0.06]">
      {board.topPicks.slice(0, 4).map((p, i) => (
        <div key={`${p.key}-${p.playerId ?? i}-${i}`} className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="text-[14.5px] font-semibold text-[#f4f7fa]">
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
          <p className="mt-2.5 text-[12px] leading-relaxed text-[#b6c0cb]">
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
          {p.gapNote ? <p className="mt-1.5 text-[12px] leading-relaxed text-[#9aa5b1]">{p.gapNote}</p> : null}
        </div>
      ))}
    </div>
  );
}

async function LiveSections() {
  const [football, basketball] = await Promise.all([loadFootball(), loadBasketball()]);
  const nowIso = new Date().toISOString();
  const opportunities = buildOpportunities({ football, basketball, now: new Date(nowIso), horizonDays: 2 });
  const initial = await loadThreeDayBoards({ football, basketball });
  const today = (
    <>
      <Dashboard opportunities={opportunities} football={football} basketball={basketball} />

      <section className="mt-14">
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
        {football ? (
          <LeagueRows fixtures={football.fixtures} />
        ) : (
          <p className="card-soft p-5 text-[13px] leading-relaxed text-[#ffd489]">Live football data could not be loaded just now. Refresh this page to try again.</p>
        )}
      </section>

      <section className="mt-14">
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
        {basketball ? (
          <PropRows board={basketball} />
        ) : (
          <p className="card-soft p-5 text-[13px] leading-relaxed text-[#ffd489]">Live basketball data could not be loaded just now. Refresh this page to try again.</p>
        )}
      </section>
    </>
  );
  return <DayTabs initial={initial} today={today} />;
}

export default function Home() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-14">
      <section className="relative overflow-hidden rounded-[4px] border border-white/[0.08] bg-[#161b22]/60 px-6 py-8 sm:px-10 sm:py-12">
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#4ade80]/70 to-transparent" aria-hidden="true" />
        <div className="label mb-4">Consistency-first picks</div>
        <h1 className="text-[30px] font-extrabold leading-[1.1] tracking-tight text-[#f4f7fa] sm:text-[46px]">
          <span className="block">Reads the data.</span>
          <span className="block text-[#4ade80]">Shows its work.</span>
        </h1>
        <p className="mt-5 max-w-2xl text-[14px] leading-relaxed text-[#c2ced6] sm:text-[15px]">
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
            <div className="label mb-2.5">{p.n}</div>
            <h2 className="text-[14.5px] font-semibold leading-snug text-[#f4f7fa]">{p.title}</h2>
            <p className="mt-2 text-[12.5px] leading-relaxed text-[#9aa5b1]">{p.body}</p>
          </div>
        ))}
      </section>

      <Suspense fallback={<SectionSkeleton />}>
        <LiveSections />
      </Suspense>
    </div>
  );
}
