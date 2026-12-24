"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import type { OverviewDashboard } from "@/lib/dashboard-window";
import type { Fixture, FootballBoard } from "@/lib/football";
import type { BasketballBoard, BballGame, PropPick } from "@/lib/basketball";
import type { SportsBoard } from "@/lib/sports/types";
import { formatKickoff, formatTimeIST, pct, plainPropReason } from "@/lib/format";
import { ProbBar, SectionHead, VerdictPill } from "@/components/ui";
import { DECISION_LABEL, type Decision, type Opportunity } from "@/lib/decision";
import { rankTopPicks } from "@/lib/opportunities";
import { fetchBoard } from "@/lib/fetch-board";
import BoardPending from "./BoardPending";
import { FinishedPanel } from "./DashboardTabs";
import { FixtureCard } from "./FootballBoard";
import { GameCard } from "./BasketballBoard";

type TabKey = "finished" | "today" | "upcoming";

const TABS: { key: TabKey; label: string; hint: string }[] = [
  { key: "finished", label: "Finished", hint: "Completed in the last 24 hours (IST)" },
  { key: "today", label: "Today / Live", hint: "Live first, then starting within 12 hours (IST)" },
  { key: "upcoming", label: "Upcoming", hint: "Starting in 12–24 hours (IST)" },
];

const DECISION_CLASS: Record<Decision, string> = {
  STRONG: "pill pill-green",
  POTENTIAL: "pill pill-lean",
  WATCHLIST: "pill pill-neutral",
  "NO BET": "pill pill-neutral",
};

function DecisionPill({ d }: { d: Decision }) {
  return <span className={DECISION_CLASS[d]}>{DECISION_LABEL[d]}</span>;
}

function OpportunityCard({ o }: { o: Opportunity }) {
  const when = o.kickoff ? formatKickoff(o.kickoff) : "Today";
  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="label">{o.sport === "football" ? "Football" : "Basketball"} · {o.league}</span>
          <span className="mono text-[11px] text-[var(--muted)]">{when}</span>
        </div>
        <DecisionPill d={o.decision} />
      </div>
      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="text-[14.5px] font-semibold text-[var(--heading)]">
          {o.player ? `${o.player} · ${o.match}` : o.match}
        </div>
        <div className="text-[12.5px] font-semibold text-[var(--ink)]">{o.market}: {o.selection}</div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 text-[12px] sm:grid-cols-4">
        <div>
          <div className="label !text-[10px]">Best odds</div>
          <div className="mono text-[var(--heading)]">{o.odds !== null ? o.odds.toFixed(2) : "No odds"}{o.provider ? <span className="ml-1 text-[10px] text-[var(--faint)]">{o.provider}</span> : null}</div>
        </div>
        <div>
          <div className="label !text-[10px]">GreenLight&apos;s estimated fair odds</div>
          <div className="mono text-[var(--heading)]">{o.fairOdds !== null ? o.fairOdds.toFixed(2) : "—"}</div>
        </div>
        <div>
          <div className="label !text-[10px]">Our chance</div>
          <div className="mono text-[var(--heading)]">{pct(o.fairProb)}</div>
        </div>
        <div>
          <div className="label !text-[10px]">Historical evidence</div>
          <div className="mono text-[var(--heading)]">{o.reliability.n !== null ? `${o.reliability.n} predictions tested` : "No tested record available"}</div>
          <div className="text-[11px] text-[var(--muted)]">{o.reliability.hitRate !== null ? `${(o.reliability.hitRate * 100).toFixed(1)}% were correct` : "Success rate unavailable"}. {o.reliability.level === "validated" ? "Tested on past results, not a guarantee." : o.reliability.level === "weak" ? "Limited evidence." : "Not yet tested on new data."}</div>
        </div>
      </div>
      {o.injuryStatus || o.gapLift ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--muted)]">
          {o.injuryStatus ? <span>Injury: {o.injuryStatus}</span> : null}
          {o.gapLift ? <span>Teammates-out boost ×{o.gapLift.toFixed(2)} (not counted in the pick)</span> : null}
        </div>
      ) : null}
      {o.reasons.length > 0 ? (
        <ul className="mt-2 grid gap-0.5 text-[12px] leading-relaxed text-[var(--ink)]">
          {o.reasons.slice(0, 3).map((r) => <li key={r}>· {r}</li>)}
        </ul>
      ) : null}
      {o.risks.length > 0 ? (
        <ul className="mt-1 grid gap-0.5 text-[12px] leading-relaxed text-[var(--amber)]">
          {o.risks.slice(0, 3).map((r) => <li key={r}>! {r}</li>)}
        </ul>
      ) : null}
      <details className="mt-3 border-t border-white/[0.07] pt-2 text-[11.5px] text-[var(--muted)]">
        <summary className="cursor-pointer font-medium text-[var(--muted)]">Advanced model details</summary>
        <div className="mt-2 grid gap-1">
          <div>Chance implied by the best odds: {Number.isFinite(o.implied) ? pct(o.implied!) : "Unavailable"}</div>
          <div>Our chance after adjustments: {pct(o.fairProb)} (before adjustments {Number.isFinite(o.rawProb) ? pct(o.rawProb) : "unavailable"})</div>
          <div>Difference between our chance and the odds: {Number.isFinite(o.edge) ? `${o.edge! >= 0 ? "+" : ""}${(o.edge! * 100).toFixed(1)} points` : "Unavailable"}</div>
          <div>Estimated return per 1 unit staked: {Number.isFinite(o.ev) ? `${o.ev! >= 0 ? "+" : ""}${(o.ev! * 100).toFixed(1)}%` : "Unavailable"}</div>
          <div>How uncertain our estimate is: {Number.isFinite(o.uncertainty) ? `±${(o.uncertainty * 100).toFixed(1)}%` : "Unavailable"}</div>
          <div>Data quality score: {Number.isFinite(o.dataQuality) ? `${Math.round(o.dataQuality * 100)}%` : "Unavailable"}</div>
        </div>
      </details>
    </div>
  );
}

function Dashboard({ opportunities, football, basketball, stale, models }: {
  opportunities: Opportunity[];
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  stale: boolean;
  models: { football: string; basketball: string };
}) {
  const topPicks = rankTopPicks(opportunities, 6);
  const [statusOpen, setStatusOpen] = useState(false);

  return (
    <>
      <section className="mt-2" aria-label="Best bets">
        <SectionHead
          eyebrow="Best bets right now"
          title="Best bets right now"
          sub="Ranked by cautious edge, evidence and data quality — strongest calls first, capped at two picks per match so one game cannot fill the list."
        />
        {opportunities.length === 0 ? (
          <p className="card-soft p-5 text-[13px] text-[var(--muted)]">No selections available yet. Live feeds may still be loading — refresh in a moment.</p>
        ) : topPicks.length === 0 ? (
          <p className="card-soft p-5 text-[13px] text-[var(--amber)]">No strong or potential opportunity meets GreenLight&apos;s requirements right now. The available prices do not give enough reward for the risk after accounting for uncertainty. That is a decision, not a failure.</p>
        ) : (
          <div className="grid gap-4">
            {topPicks.map((o, i) => (
              <div key={o.id}>
                <div className="label mb-1 !text-[10px] text-[var(--accent)]">Best bet #{i + 1}</div>
                <OpportunityCard o={o} />
              </div>
            ))}
          </div>
        )}
      </section>

      <details className="group mt-12 rounded-[4px] border border-white/[0.07] bg-white/[0.015]" aria-label="Data and model status">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:px-5">
          <span className="label !text-[10px]">Data and model status</span>
          <span className="mono text-[11px] text-[var(--faint)]">{stale ? "cached fallback" : "live"} · tap to view</span>
        </summary>
        <div className="hidden gap-5 border-t border-white/[0.07] px-4 py-5 text-[12.5px] sm:px-5 group-open:grid sm:group-open:grid-cols-2 lg:group-open:grid-cols-4">
          <div>
            <div className="label !text-[10px]">Football feed</div>
            <div className="mt-1 text-[var(--ink)]">{football ? `${football.fixtures.length} fixtures · ratings through ${football.ratingsThrough}` : "Unavailable — showing fallback or retry"}</div>
            <div className="mt-0.5 text-[11px] text-[var(--faint)]">{football ? `Fetched ${formatTimeIST(football.fetchedAt)}` : "No cached response"}</div>
          </div>
          <div>
            <div className="label !text-[10px]">Basketball feed</div>
            <div className="mt-1 text-[var(--ink)]">{basketball ? `${basketball.games.length} games · ${basketball.topPicks.length} player picks above the bar` : "Unavailable — showing fallback or retry"}</div>
            <div className="mt-0.5 text-[11px] text-[var(--faint)]">{basketball ? `Fetched ${formatTimeIST(basketball.fetchedAt)}` : "No cached response"}</div>
          </div>
          <div>
            <div className="label !text-[10px]">How the model is checked</div>
            <div className="mt-1 text-[var(--ink)]">{models.football} · {models.basketball}</div>
            <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--faint)]">Football match results and goals are checked against the odds; player picks are tuned on past games; basketball team picks are not yet tested</div>
          </div>
          <div>
            <div className="label !text-[10px]">Freshness</div>
            <div className="mt-1 text-[var(--ink)]">{stale ? "Showing the last saved data from ESPN" : "Live or recently updated ESPN data"}</div>
            <div className="mt-0.5 text-[11px] text-[var(--faint)]">Updates every 20 seconds · one retry · waits up to 8 seconds per request</div>
          </div>
        </div>
      </details>
    </>
  );
}

function LeagueRows({
  fixtures,
  openId,
  onToggle,
  updatedAt,
}: {
  fixtures: Fixture[];
  openId: string | null;
  onToggle: (id: string) => void;
  updatedAt?: string | null;
}) {
  const rows = fixtures.slice(0, 6);
  if (rows.length === 0) {
    return <p className="card-soft p-4 text-[13px] text-[var(--muted)]">No football fixtures in this window. Check back closer to kick-off.</p>;
  }
  const groups = new Map<string, Fixture[]>();
  for (const fx of rows) {
    const key = fx.leagueShort || fx.leagueName || "Other";
    const list = groups.get(key);
    if (list) list.push(fx);
    else groups.set(key, [fx]);
  }
  return (
    <div className="grid gap-5">
      {[...groups.entries()].map(([league, list]) => (
        <section key={league} aria-label={league}>
          <div className="label mb-2 text-[var(--faint)]">{league}</div>
          <div className="grid gap-3">
            {list.map((fx) => (
              <FixtureCard key={fx.id} fx={fx} open={openId === `f:${fx.id}`} onToggle={() => onToggle(`f:${fx.id}`)} updatedAt={updatedAt} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function GameRows({
  games,
  openId,
  onToggle,
  updatedAt,
}: {
  games: BballGame[];
  openId: string | null;
  onToggle: (id: string) => void;
  updatedAt?: string | null;
}) {
  const rows = games.slice(0, 6);
  if (rows.length === 0) {
    return <p className="card-soft p-4 text-[13px] text-[var(--muted)]">No basketball games in this window. Check back closer to tip-off.</p>;
  }
  return (
    <div className="grid gap-3">
      {rows.map((g) => (
        <GameCard key={g.id} game={g} open={openId === `b:${g.id}`} onToggle={() => onToggle(`b:${g.id}`)} updatedAt={updatedAt} />
      ))}
    </div>
  );
}

function PropRows({ picks }: { picks: PropPick[] }) {
  if (picks.length === 0) {
    return <p className="card-soft p-5 text-[13px] text-[var(--muted)]">No player picks clear the bar for the games in this window. That happens on quiet days — nothing is forced.</p>;
  }
  return (
    <div className="card divide-y divide-white/[0.06]">
      {picks.slice(0, 4).map((p, i) => (
        <div key={`${p.key}-${p.playerId ?? i}-${i}`} className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div className="text-[14.5px] font-semibold text-[var(--heading)]">
              {p.playerName ?? "Player"}{" "}
              <span className="text-[12px] font-normal text-[var(--muted)]">
                {p.team ?? ""}
                {p.opp ? ` vs ${p.opp}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="font-semibold text-[var(--ink)]">
                {p.side === "over" ? "Over" : "Under"} {p.line} {p.statLabel}
              </span>
              <span className="mono text-[var(--accent)]">{pct(p.prob)}</span>
              {p.marketVerified ? (
                <VerdictPill verdict={p.verdict} small />
              ) : (
                <span className="pill pill-neutral" style={{ fontSize: 10, padding: "2px 7px" }}>Projection only</span>
              )}
            </div>
          </div>
          <p className="mt-2.5 text-[12px] leading-relaxed text-[var(--ink)]">
            Went {p.side} this mark in{" "}
            <span className="mono text-[var(--heading)]">
              {p.hitSeason.hits}/{p.hitSeason.n} ({pct(p.hitSeason.rate)})
            </span>{" "}
            this season
            {p.hitPrev ? (
              <>
                {" "}
                and{" "}
                <span className="mono text-[var(--heading)]">
                  {p.hitPrev.hits}/{p.hitPrev.n} ({pct(p.hitPrev.rate)})
                </span>{" "}
                last season
              </>
            ) : null}
            {p.hitLast10?.n ? (
              <>
                {" "}
                · last 10:{" "}
                <span className="mono text-[var(--heading)]">
                  {p.hitLast10.hits}/{p.hitLast10.n} ({pct(p.hitLast10.rate)})
                </span>
              </>
            ) : null}
            .
          </p>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--muted)]">{plainPropReason(p)}</p>
        </div>
      ))}
    </div>
  );
}

function liveFirst<T extends { id: string; kickoff: string }>(items: T[], liveIds: Set<string>): T[] {
  return [...items].sort((a, b) => {
    const la = liveIds.has(a.id) ? 0 : 1;
    const lb = liveIds.has(b.id) ? 0 : 1;
    if (la !== lb) return la - lb;
    return Date.parse(a.kickoff) - Date.parse(b.kickoff);
  });
}

export default function OverviewTabs({ initial = null }: { initial?: OverviewDashboard | null }) {
  const baseId = useId().replace(/:/g, "");
  const [data, setData] = useState<OverviewDashboard | null>(initial);
  const [active, setActive] = useState<TabKey>("today");
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [openMatchId, setOpenMatchId] = useState<string | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ finished: null, today: null, upcoming: null });

  const refresh = useCallback(async (force = false) => {
    setRefreshing(true);
    setError(null);
    try {
      const next = await fetchBoard<OverviewDashboard>(`/api/overview${force ? "?force=1" : ""}`);
      setData(next);
      const status = next.refresh?.status ?? "success";
      if (force) {
        setFeedback(
          status === "success"
            ? { tone: "ok", text: "Updated successfully — showing the latest provider data." }
            : status === "partial"
              ? { tone: "warn", text: "Some providers refreshed. Showing the latest available data for the rest." }
              : { tone: "warn", text: "Refresh failed. Showing the previous data." },
        );
      }
      setAnnouncement(
        `Updated. ${next.counts.finished} finished, ${next.counts.today} live or within 12 hours, ${next.counts.upcoming} in 12 to 24 hours.`,
      );
    } catch {
      setFeedback({ tone: "warn", text: "Refresh failed. Showing the previous data." });
      setError("Could not reach the live feed. Showing the last successful snapshot — try again in a moment.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (initial) return;
    const start = setTimeout(() => void refresh(false), 0);
    return () => clearTimeout(start);
  }, [initial, refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh(false);
    }, 20_000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!data) {
    return <BoardPending loading={loading} error={error} onRetry={() => void refresh(false)} />;
  }

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = TABS[(idx + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
    setActive(next.key);
    tabRefs.current[next.key]?.focus();
  }

  const footballBoard = data.football?.board ?? null;
  const basketballBoard = data.basketball?.board ?? null;
  const fIds = data.football?.ids ?? { live: [], today: [], upcoming: [] };
  const bIds = data.basketball?.ids ?? { live: [], today: [], upcoming: [] };
  const fLive = new Set(fIds.live);
  const bLive = new Set(bIds.live);
  const fTodaySet = new Set([...fIds.live, ...fIds.today]);
  const bTodaySet = new Set([...bIds.live, ...bIds.today]);
  const fToday = liveFirst((footballBoard?.fixtures ?? []).filter((fx) => fTodaySet.has(fx.id)), fLive);
  const fUpcoming = [...(footballBoard?.fixtures ?? [])]
    .filter((fx) => fIds.upcoming.includes(fx.id))
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  const bTodayGames = liveFirst((basketballBoard?.games ?? []).filter((g) => bTodaySet.has(g.id)), bLive);
  const bUpcomingGames = [...(basketballBoard?.games ?? [])]
    .filter((g) => bIds.upcoming.includes(g.id))
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  const playerGame = new Map((basketballBoard?.players ?? []).map((p) => [p.id, p.gameId]));
  const todayProps = (basketballBoard?.topPicks ?? []).filter((p) => {
    const gid = p.playerId ? playerGame.get(p.playerId) : undefined;
    return gid ? bTodaySet.has(gid) : false;
  });

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label text-[var(--accent)]">Rolling 24-hour board · Football &amp; Basketball</p>
          <h1 className="mt-1 text-[24px] font-extrabold tracking-tight text-[var(--heading)] sm:text-[30px]">
            Finished, live and upcoming
          </h1>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
            Rolling 24-hour boards on IST for both sports. Finished shows every original prediction graded against the final result; Today / Live puts live matches first and then the next 12 hours; Upcoming covers 12–24 hours ahead. Status and placement update automatically.
          </p>
        </div>
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <button
            type="button"
            onClick={() => void refresh(true)}
            disabled={refreshing}
            className="btn !px-3 !py-1.5 text-[12px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
            {refreshing ? "Updating…" : "Refresh"}
          </button>
          <span className="label !text-[10px] !tracking-[0.06em]" role="status" aria-live="polite">
            {refreshing
              ? "Updating board…"
              : data.refresh?.status === "failed"
                ? `Provider unavailable · ${data.refresh?.lastSuccessAt ? `last update ${formatTimeIST(data.refresh.lastSuccessAt)}` : "no successful update yet"}`
                : data.refresh?.status === "partial"
                  ? `Some feeds delayed · ${data.refresh?.lastSuccessAt ? `last update ${formatTimeIST(data.refresh.lastSuccessAt)}` : "no successful update yet"}`
                  : `Last updated ${formatTimeIST(data.refresh?.lastSuccessAt ?? data.now)}`}
          </span>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="overview match windows"
        className="mb-6 flex flex-wrap gap-2 rounded-[4px] border border-white/[0.07] bg-white/[0.015] p-1.5"
      >
        {TABS.map((tab, idx) => {
          const selected = active === tab.key;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                tabRefs.current[tab.key] = el;
              }}
              id={`${baseId}-tab-${tab.key}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tab.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab.key)}
              onKeyDown={(e) => onTabKeyDown(e, idx)}
              title={tab.hint}
              className={`flex min-w-[112px] flex-1 flex-col items-start gap-0.5 rounded-[4px] px-3 py-2 text-left transition sm:flex-none sm:px-4 ${
                selected
                  ? "border border-[var(--accent)]/40 bg-[var(--accent)]/[0.1] text-[var(--heading)]"
                  : "border border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--ink)]"
              }`}
            >
              <span className="flex items-center gap-2 text-[13px] font-semibold">
                {tab.label}
                <span className="rounded-[4px] border border-white/10 bg-black/25 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--muted)]">
                  {data.counts[tab.key]}
                </span>
              </span>
              <span className="text-[10px] leading-tight text-[var(--faint)]">
                {tab.key === "finished" ? "Last 24h" : tab.key === "today" ? "Live + next 12h" : "12–24h"}
              </span>
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          role="status"
          className={`mb-5 rounded-[4px] border px-4 py-3 text-[13px] ${
            feedback.tone === "ok"
              ? "border-[var(--accent)]/30 bg-[var(--accent)]/[0.08] text-[var(--accent)]"
              : "border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] text-[var(--amber)]"
          }`}
        >
          {feedback.text}
        </div>
      )}
      {error && (
        <div className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">
          {error}
        </div>
      )}
      <div aria-live="polite" className="sr-only">{announcement}</div>

      <div
        id={`${baseId}-panel-${active}`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${active}`}
        className="min-w-0"
      >
        {active === "finished" && (
          <FinishedPanel sport="all" fixtures={data.finished} now={data.now} />
        )}
        {active === "today" && (
          <>
            <Dashboard
              opportunities={data.opportunities}
              football={footballBoard}
              basketball={basketballBoard}
              stale={data.stale}
              models={data.models}
            />

            <section className="mt-14">
              <SectionHead
                eyebrow="Football · live + next 12h"
                title="Today's fixtures and calls"
                sub="Live now first, then kicks-off within the next 12 hours (IST), grouped by league."
                right={
                  <Link href="/football" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[var(--accent)]">
                    All football picks
                  </Link>
                }
              />
              {footballBoard ? (
                <LeagueRows fixtures={fToday} openId={openMatchId} onToggle={(id) => setOpenMatchId(openMatchId === id ? null : id)} updatedAt={footballBoard.fetchedAt} />
              ) : (
                <p className="card-soft p-5 text-[13px] leading-relaxed text-[var(--amber)]">Live football data could not be loaded just now. Refresh this page to try again.</p>
              )}
            </section>

            <section className="mt-14">
              <SectionHead
                eyebrow="Basketball · live + next 12h"
                title="Player picks worth a look"
                sub="Player picks for games live now or tipping off within the next 12 hours (IST), checked against how often they have landed this season."
                right={
                  <Link href="/basketball" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[var(--accent)]">
                    All basketball picks
                  </Link>
                }
              />
              {basketballBoard ? (
                <PropRows picks={todayProps} />
              ) : (
                <p className="card-soft p-5 text-[13px] leading-relaxed text-[var(--amber)]">Live basketball data could not be loaded just now. Refresh this page to try again.</p>
              )}
              <div className="mt-6">
                <GameRows games={bTodayGames} openId={openMatchId} onToggle={(id) => setOpenMatchId(openMatchId === id ? null : id)} updatedAt={basketballBoard?.fetchedAt} />
              </div>
            </section>
          </>
        )}
        {active === "upcoming" && (
          <>
            <section>
              <SectionHead
                eyebrow="Football · 12–24h"
                title="Upcoming fixtures"
                sub="Kick-offs more than 12 hours from now, within the next 24 hours (IST)."
                right={
                  <Link href="/football" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[var(--accent)]">
                    All football picks
                  </Link>
                }
              />
              {footballBoard ? (
                <LeagueRows fixtures={fUpcoming} openId={openMatchId} onToggle={(id) => setOpenMatchId(openMatchId === id ? null : id)} updatedAt={footballBoard.fetchedAt} />
              ) : (
                <p className="card-soft p-5 text-[13px] leading-relaxed text-[var(--amber)]">Live football data could not be loaded just now. Refresh this page to try again.</p>
              )}
            </section>
            <section className="mt-14">
              <SectionHead
                eyebrow="Basketball · 12–24h"
                title="Upcoming games"
                sub="Tip-offs more than 12 hours from now, within the next 24 hours (IST)."
                right={
                  <Link href="/basketball" prefetch={false} className="btn btn-ghost text-[13px] font-semibold text-[var(--accent)]">
                    All basketball picks
                  </Link>
                }
              />
              {basketballBoard ? (
                <GameRows games={bUpcomingGames} openId={openMatchId} onToggle={(id) => setOpenMatchId(openMatchId === id ? null : id)} updatedAt={basketballBoard.fetchedAt} />
              ) : (
                <p className="card-soft p-5 text-[13px] leading-relaxed text-[var(--amber)]">Live basketball data could not be loaded just now. Refresh this page to try again.</p>
              )}
            </section>
          </>
        )}
        <OtherSports boards={data.sports ?? []} tab={active} now={data.now} />
      </div>
    </div>
  );
}

const SPORT_PATHS: Record<SportsBoard["sport"], string> = {
  mlb: "/baseball",
  nhl: "/hockey",
  nfl: "/nfl",
  tennis: "/tennis",
};

function OtherSports({ boards, tab, now }: { boards: SportsBoard[]; tab: TabKey; now: string }) {
  if (boards.length === 0) return null;
  const nowMs = Date.parse(now);
  return (
    <section className="mt-14">
      <SectionHead
        eyebrow="Other enabled sports"
        title={
          tab === "finished"
            ? "Finished elsewhere"
            : tab === "today"
              ? "Live and on today in other sports"
              : "Coming up in other sports"
        }
        sub="Each enabled sport is listed separately with its own model. Disabled sports are not fetched and never appear here."
      />
      <div className="grid gap-5">
        {boards.map((board) => {
          const games = board.games
            .filter((g) => {
              const t = Date.parse(g.date);
              if (tab === "finished") return g.status.state === "post" && nowMs - t <= 36 * 3600_000;
              if (tab === "today") return g.status.state === "in" || (g.status.state === "pre" && t <= nowMs + 12 * 3600_000);
              return g.status.state === "pre" && t > nowMs + 12 * 3600_000 && t <= nowMs + 24 * 3600_000;
            })
            .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
            .slice(0, 6);
          return (
            <div key={board.sport} className="card-soft p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="label text-[var(--faint)]">{board.league}</div>
                  <div className="mt-0.5 text-[13px] text-[var(--muted)]">
                    {board.refresh.status === "failed"
                      ? "Refresh failed — showing last saved data"
                      : `${board.topPicks.length} model picks above the bar`}
                  </div>
                </div>
                <Link
                  href={SPORT_PATHS[board.sport] ?? "/"}
                  prefetch={false}
                  className="btn btn-ghost text-[12px] font-semibold text-[var(--accent)]"
                >
                  All {board.league} picks
                </Link>
              </div>
              {games.length === 0 ? (
                <p className="text-[13px] text-[var(--muted)]">No {board.league} matches in this window.</p>
              ) : (
                <ul className="grid gap-2">
                  {games.map((g) => {
                    const home = g.home?.shortName || g.home?.name || "Home";
                    const away = g.away?.shortName || g.away?.name || "Away";
                    const top = g.picks[0];
                    return (
                      <li
                        key={g.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border)] px-3 py-2 text-[13px]"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--heading)]">
                            {away} at {home}
                          </div>
                          <div className="text-[11px] text-[var(--faint)]">
                            {g.status.state === "pre" ? formatKickoff(g.date) : g.status.detail} · {pct(g.model.homeWinProb)} home /{" "}
                            {pct(g.model.awayWinProb)} away
                          </div>
                        </div>
                        {top ? (
                          <span
                            className={`pill ${top.marketBacked ? "pill-green" : "pill-neutral"}`}
                            title={top.reason}
                          >
                            {top.selection} · {top.confidence}%
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
