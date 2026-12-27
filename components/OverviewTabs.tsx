"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { Award, ChevronRight, RefreshCw } from "lucide-react";
import type { OverviewDashboard } from "@/lib/dashboard-window";
import type { Fixture, FootballBoard } from "@/lib/football";
import type { BasketballBoard, BballGame, PropPick } from "@/lib/basketball";
import type { SportsBoard } from "@/lib/sports/types";
import { formatKickoff, formatTimeIST, pct, plainPropReason } from "@/lib/format";
import { MorePicks, ProbBar, SectionHead, TierBadge, VerdictPill } from "@/components/ui";
import { pickEdge, sortByEdgeDesc, tierForEdge } from "@/lib/pick-tiers";
import { DECISION_LABEL, type Decision, type Opportunity } from "@/lib/decision";
import { rankTopPicks } from "@/lib/opportunities";
import { fetchBoard, isStaleBoard } from "@/lib/fetch-board";
import BoardPending from "./BoardPending";
import StaleBanner from "./StaleBanner";
import { FinishedPanel } from "./DashboardTabs";
import { FixtureCard } from "./FootballBoard";
import { GameCard } from "./BasketballBoard";

type TabKey = "finished" | "today" | "upcoming";

const TABS: { key: TabKey; label: string; hint: string }[] = [
  { key: "finished", label: "Finished", hint: "Completed in the last 24 hours (IST)" },
  { key: "today", label: "Today / Live", hint: "Live first, then starting within 12 hours (IST)" },
  { key: "upcoming", label: "Upcoming", hint: "Starting in 12–24 hours (IST)" },
];

const SPORT_LABEL: Record<Opportunity["sport"], string> = {
  football: "Football",
  basketball: "Basketball",
  mlb: "MLB",
  tennis: "Tennis",
};

const DECISION_CLASS: Record<Decision, string> = {
  STRONG: "pill pill-green",
  POTENTIAL: "pill pill-lean",
  WATCHLIST: "pill pill-neutral",
  "NO BET": "pill pill-neutral",
};

function DecisionPill({ d }: { d: Decision }) {
  return <span className={DECISION_CLASS[d]}>{DECISION_LABEL[d]}</span>;
}

function OpportunityCard({ o, rank = 0 }: { o: Opportunity; rank?: number }) {
  const when = o.kickoff ? formatKickoff(o.kickoff) : "Today";
  return (
    <article className={`card p-5 sm:p-6 ${rank === 0 ? "card-lime" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--gold)]/90">
            {SPORT_LABEL[o.sport]} · {o.league}
          </span>
          <span className="h-1 w-1 rounded-full bg-white/25" aria-hidden="true" />
          <span className="text-[12px] font-medium text-[var(--muted)]">{when}</span>
        </div>
        <DecisionPill d={o.decision} />
      </div>

      <div className="mt-3">
        <h3 className="text-[17px] font-semibold leading-snug text-[var(--heading)] sm:text-[19px]">
          {o.player ? `${o.player} · ${o.match}` : o.match}
        </h3>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-[14.5px]">
          <span className="text-[var(--muted)]">{o.market}:</span>
          <span className="font-semibold text-[var(--accent)]">{o.selection}</span>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-sm)] border border-white/[0.075] bg-white/[0.065] sm:grid-cols-4">
        <div className="bg-[var(--panel)] px-4 py-3.5">
          <div className="label !text-[10px]">Best odds</div>
          <div className="mono mt-1.5 text-[22px] font-semibold leading-none text-[var(--heading)]">
            {o.odds !== null ? o.odds.toFixed(2) : "—"}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--faint)]">{o.odds !== null ? (o.provider ?? "Market price") : "No odds"}</div>
        </div>
        <div className="bg-[var(--panel)] px-4 py-3.5">
          <div className="label !text-[10px]">Our fair odds</div>
          <div className="mono mt-1.5 text-[22px] font-semibold leading-none text-[var(--heading)]">
            {o.fairOdds !== null ? o.fairOdds.toFixed(2) : "—"}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--faint)]">Model estimate</div>
        </div>
        <div className="bg-[var(--panel)] px-4 py-3.5">
          <div className="label !text-[10px]">Our chance</div>
          <div className="mono mt-1.5 text-[22px] font-semibold leading-none text-[var(--accent)]">{pct(o.fairProb)}</div>
          <div className="mt-1.5 text-[11px] text-[var(--faint)]">After adjustments</div>
        </div>
        <div className="bg-[var(--panel)] px-4 py-3.5">
          <div className="label !text-[10px]">Historical evidence</div>
          <div className="mt-1.5 text-[13px] font-semibold leading-tight text-[var(--heading)]">
            {o.reliability.n !== null ? `${o.reliability.n} predictions tested` : "No tested record"}
          </div>
          <div className="mt-1.5 text-[11px] leading-snug text-[var(--muted)]">
            {o.reliability.hitRate !== null ? `${(o.reliability.hitRate * 100).toFixed(1)}% were correct` : "Success rate unavailable"}.{" "}
            {o.reliability.level === "validated" ? "Tested on past results, not a guarantee." : o.reliability.level === "weak" ? "Limited evidence." : "Not yet tested on new data."}
          </div>
        </div>
      </div>

      {o.injuryStatus || o.gapLift ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--muted)]">
          {o.injuryStatus ? <span>Injury: {o.injuryStatus}</span> : null}
          {o.gapLift ? <span>Teammates-out boost ×{o.gapLift.toFixed(2)} (not counted in the pick)</span> : null}
        </div>
      ) : null}

      {o.reasons.length > 0 || o.risks.length > 0 ? (
        <div className="mt-4 grid gap-2">
          {o.reasons.length > 0 ? (
            <ul className="grid gap-1.5 text-[13px] leading-relaxed text-[var(--ink)]">
              {o.reasons.slice(0, 3).map((r) => (
                <li key={r} className="flex gap-2.5">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" aria-hidden="true" />
                  <span>{r}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {o.risks.length > 0 ? (
            <ul className="grid gap-1.5 text-[13px] leading-relaxed text-[var(--amber)]">
              {o.risks.slice(0, 3).map((r) => (
                <li key={r} className="flex gap-2.5">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--amber)]" aria-hidden="true" />
                  <span>{r}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <details className="group mt-4 rounded-[var(--radius-sm)] border border-white/[0.07] bg-white/[0.015] px-3.5 py-2.5 text-[12px] text-[var(--muted)]">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-[var(--muted)] transition-colors hover:text-[var(--ink)] [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-3.5 w-3.5 transition-transform duration-200 group-open:rotate-90" aria-hidden="true" />
          Advanced model details
        </summary>
        <div className="mt-2.5 grid gap-1.5 border-t border-white/[0.06] pt-2.5 leading-relaxed">
          <div>Chance implied by the best odds: {Number.isFinite(o.implied) ? pct(o.implied!) : "Unavailable"}</div>
          <div>Our chance after adjustments: {pct(o.fairProb)} (before adjustments {Number.isFinite(o.rawProb) ? pct(o.rawProb) : "unavailable"})</div>
          <div>Difference between our chance and the odds: {Number.isFinite(o.edge) ? `${o.edge! >= 0 ? "+" : ""}${(o.edge! * 100).toFixed(1)} points` : "Unavailable"}</div>
          <div>Estimated return per 1 unit staked: {Number.isFinite(o.ev) ? `${o.ev! >= 0 ? "+" : ""}${(o.ev! * 100).toFixed(1)}%` : "Unavailable"}</div>
          <div>How uncertain our estimate is: {Number.isFinite(o.uncertainty) ? `±${(o.uncertainty * 100).toFixed(1)}%` : "Unavailable"}</div>
          <div>Data quality score: {Number.isFinite(o.dataQuality) ? `${Math.round(o.dataQuality * 100)}%` : "Unavailable"}</div>
        </div>
      </details>
    </article>
  );
}

function Dashboard({ opportunities, football, basketball, stale, models }: {
  opportunities: Opportunity[];
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  stale: boolean;
  models: { football: string; basketball: string };
}) {
  const strongPicks = sortByEdgeDesc(opportunities.filter((o) => o.decision === "STRONG"), (o) => o.edge).slice(0, 6);
  const morePicks = opportunities.filter((o) => o.decision !== "STRONG");
  const [statusOpen, setStatusOpen] = useState(false);

  return (
    <>
      <section className="mt-2" aria-label="Best bets">
        <SectionHead
          eyebrow="The shortlist · strong picks ranked by edge"
          title="Best bets right now"
          sub="Strong picks first, ranked by edge over the market price (Best, Mid, Weak) — not by raw chance. Lean and other picks sit under More picks."
        />
        {opportunities.length === 0 ? (
          <p className="empty-note">No selections available yet. Live feeds may still be loading — refresh in a moment.</p>
        ) : (
          <>
            {strongPicks.length === 0 ? (
              <div className="card p-6 sm:p-8">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="max-w-2xl">
                    <p className="font-display text-[24px] font-semibold leading-tight tracking-[-0.03em] text-[var(--heading)]">No strong picks right now.</p>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--muted)]">
                      No pick passes the strong-pick checks with a fresh verified bookmaker price. That is a decision, not a failure.
                    </p>
                  </div>
                  <p className="shrink-0 border-l-2 border-[var(--gold-line)] pl-4 font-display text-[18px] font-medium leading-snug tracking-[-0.02em] text-[var(--gold)]">That is a decision, not a failure.</p>
                </div>
              </div>
            ) : (
              <div className="grid gap-5">
                {strongPicks.map((o, i) => (
                  <div key={o.id}>
                    <div
                      className={`mb-2.5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-[0.16em] ${
                        i === 0
                          ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--accent)] shadow-[0_10px_26px_-16px_rgba(74,222,128,0.8)]"
                          : "border-white/[0.09] bg-white/[0.02] text-[var(--faint)]"
                      }`}
                    >
                      {i === 0 ? <Award className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                      Strong pick #{i + 1}
                    </div>
                    <div className="mb-2 flex items-center gap-2">
                      <TierBadge tier={tierForEdge(o.edge)} small />
                      <span className="mono text-[11px] text-[var(--faint)]">
                        edge {o.edge !== null ? `${o.edge > 0 ? "+" : ""}${(o.edge * 100).toFixed(1)}%` : "—"}
                      </span>
                    </div>
                    <OpportunityCard o={o} rank={i} />
                  </div>
                ))}
              </div>
            )}
            <MorePicks count={morePicks.length}>
              {morePicks.slice(0, 8).map((o, i) => (
                <OpportunityCard key={o.id} o={o} rank={i} />
              ))}
            </MorePicks>
          </>
        )}
      </section>

      <details className="group mt-12 rounded-[var(--radius-md)] border border-white/[0.075] bg-white/[0.018]" aria-label="Data and model status">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-md)] px-5 py-4 sm:px-6 [&::-webkit-details-marker]:hidden">
          <span className="label !text-[10.5px] flex items-center gap-2.5 text-[var(--muted)]">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            Data and model status
          </span>
          <span className="mono text-[11px] text-[var(--faint)]">{stale ? "cached fallback" : "live"} · select to view</span>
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
    return <p className="empty-note">No football fixtures in this window. Check back closer to kick-off.</p>;
  }
  const groups = new Map<string, Fixture[]>();
  for (const fx of rows) {
    const key = fx.leagueShort || fx.leagueName || "Other";
    const list = groups.get(key);
    if (list) list.push(fx);
    else groups.set(key, [fx]);
  }
  return (
    <div className="grid gap-6">
      {[...groups.entries()].map(([league, list]) => (
        <section key={league} aria-label={league}>
          <div className="label mb-2.5 flex items-center gap-2 text-[var(--faint)]">
            <span className="gold-rule !w-4" aria-hidden="true" />
            {league}
          </div>
          <div className="grid gap-3.5">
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
    return <p className="empty-note">No basketball games in this window. Check back closer to tip-off.</p>;
  }
  return (
    <div className="grid gap-3.5">
      {rows.map((g) => (
        <GameCard key={g.id} game={g} open={openId === `b:${g.id}`} onToggle={() => onToggle(`b:${g.id}`)} updatedAt={updatedAt} />
      ))}
    </div>
  );
}

function PropRows({ picks }: { picks: PropPick[] }) {
  if (picks.length === 0) {
    return <p className="empty-note">No player picks clear the bar for the games in this window. That happens on quiet days — nothing is forced.</p>;
  }
  return (
    <div className="card overflow-hidden !rounded-[var(--radius-md)] divide-y divide-white/[0.075]">
      {picks.slice(0, 8).map((p, i) => (
        <div key={`${p.key}-${p.playerId ?? i}-${i}`} className="p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div>
              <div className="font-display text-[22px] font-semibold leading-none tracking-[-0.025em] text-[var(--heading)]">{p.playerName ?? "Player"}</div>
              <div className="mt-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--muted)]">
                {p.team ?? ""}
                {p.opp ? ` vs ${p.opp}` : ""}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="rounded-[var(--radius-sm)] border border-[var(--gold-line)] bg-[var(--gold-soft)] px-2.5 py-1 font-semibold text-[var(--blue)]">
                {p.side === "over" ? "Over" : "Under"} {p.line} {p.statLabel}
              </span>
              <span className="mono text-[16px] font-semibold text-[var(--accent)]">{pct(p.prob)}</span>
              {p.marketVerified ? (
                <>
                  {p.verdict === "green" ? (
                    <TierBadge tier={tierForEdge(pickEdge(p.calibratedProb ?? p.prob, p.decimalOdds))} small />
                  ) : null}
                  <VerdictPill verdict={p.verdict} small />
                </>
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
  const [loadedTab, setLoadedTab] = useState<TabKey | null>(initial ? "today" : null);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [openMatchId, setOpenMatchId] = useState<string | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ finished: null, today: null, upcoming: null });

  const refresh = useCallback(async (force: boolean, tab: TabKey) => {
    setRefreshing(true);
    setError(null);
    try {
      const next = await fetchBoard<OverviewDashboard>(`/api/overview?tab=${tab}${force ? "&force=1" : ""}`);
      setData(next);
      setLoadedTab(tab);
      setStaleAt(isStaleBoard(next) ? (next as { __staleSnapshotAt?: string }).__staleSnapshotAt ?? null : null);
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
    if (loadedTab === active) return;
    const start = setTimeout(() => void refresh(false, active), 0);
    return () => clearTimeout(start);
  }, [active, loadedTab, refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh(false, active);
    }, 60_000);
    return () => clearInterval(timer);
  }, [active, refresh]);

  if (!data) {
    return <BoardPending loading={loading} error={error} onRetry={() => void refresh(false, active)} />;
  }

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const offset = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : TABS[(idx + offset + TABS.length) % TABS.length];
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
  const greenProps = sortByEdgeDesc(
    todayProps.filter((p) => p.verdict === "green" && p.marketVerified === true),
    (p) => pickEdge(p.calibratedProb ?? p.prob, p.decimalOdds),
  );
  const otherProps = todayProps.filter((p) => !(p.verdict === "green" && p.marketVerified === true));

  return (
    <div id="best-bets" className="scroll-mt-24">
      {loadedTab === active && staleAt ? (
        <div className="mb-4">
          <StaleBanner snapshotAt={staleAt} />
        </div>
      ) : null}
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label flex items-center gap-2.5 text-[var(--gold)]">
            <span className="gold-rule" aria-hidden="true" />
            Rolling 24-hour board · Football · Basketball · Tennis
          </p>
          <h1 className="mt-2 text-[30px] leading-[1.05] text-[var(--heading)] sm:text-[40px]">
            Finished, live and upcoming
          </h1>
          <p className="mt-2.5 max-w-2xl text-[13.5px] leading-relaxed text-[var(--muted)]">
            Rolling 24-hour boards on IST across Football, Basketball and Tennis. Finished shows every original prediction graded against the final result; Today / Live puts live matches first and then the next 12 hours; Upcoming covers 12–24 hours ahead. Status and placement update automatically.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <button
            type="button"
            onClick={() => void refresh(true, active)}
            disabled={refreshing}
            aria-busy={refreshing}
            className="btn !min-h-10 !px-4 !py-2 text-[12.5px]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden />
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

      <div className="label mb-2.5">Three-day board</div>
      <div role="tablist" aria-label="overview match windows" className="mb-7 flex flex-wrap gap-2">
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
              className={`flex min-h-11 min-w-[124px] flex-1 items-center justify-between gap-3 rounded-[var(--radius-sm)] border px-4 py-2 text-left transition sm:flex-none ${
                selected
                  ? "border-[var(--gold-line)] bg-[var(--gold-soft)] text-[var(--heading)] shadow-[0_14px_34px_-22px_rgba(74,222,128,0.65)]"
                  : "border-white/[0.085] bg-white/[0.015] text-[var(--muted)] hover:border-white/20 hover:bg-white/[0.035] hover:text-[var(--ink)]"
              }`}
            >
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px] font-semibold leading-tight">{tab.label}</span>
                <span className="text-[10.5px] leading-tight text-[var(--faint)]">
                  {tab.key === "finished" ? "Last 24h" : tab.key === "today" ? "Live + next 12h" : "12–24h"}
                </span>
              </span>
              <span
                className={`mono rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] font-semibold ${
                  selected ? "bg-[var(--bg)]/45 text-[var(--accent)]" : "bg-white/[0.055] text-[var(--muted)]"
                }`}
              >
                {data.counts[tab.key]}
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
        <div role="alert" className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">
          {error}
        </div>
      )}
      <div aria-live="polite" className="sr-only">{announcement}</div>

      {loadedTab !== active && (
        <BoardPending loading={refreshing || loading} error={error} onRetry={() => void refresh(false, active)} />
      )}

      <div
        id={`${baseId}-panel-${active}`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${active}`}
        hidden={loadedTab !== active}
        className={loadedTab !== active ? "hidden" : "min-w-0"}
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
                <>
                  {greenProps.length > 0 ? (
                    <PropRows picks={greenProps} />
                  ) : (
                    <p className="empty-note">No strong player picks right now. Other picks are under More picks.</p>
                  )}
                  <MorePicks count={otherProps.length}>
                    <PropRows picks={otherProps} />
                  </MorePicks>
                </>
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
  mlb: "/",
  tennis: "/tennis",
};

function OtherSports({ boards, tab, now }: { boards: SportsBoard[]; tab: TabKey; now: string }) {
  const activeBoards = boards.filter((b) => b.sport !== "mlb");
  if (activeBoards.length === 0) return null;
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
        {activeBoards.map((board) => {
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
            <div key={board.sport} className="card p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="label flex items-center gap-2 text-[var(--gold)]/90">
                    <span className="gold-rule !w-4" aria-hidden="true" />
                    {board.league}
                  </div>
                  <div className="mt-1 text-[13px] text-[var(--muted)]">
                    {board.refresh.status === "failed"
                      ? "Refresh failed — showing last saved data"
                      : `${board.topPicks.length} model picks above the bar`}
                  </div>
                </div>
                <Link
                  href={SPORT_PATHS[board.sport] ?? "/"}
                  prefetch={false}
                  className="btn btn-ghost !min-h-9 !px-3 text-[12.5px] font-semibold text-[var(--gold)]"
                >
                  All {board.league} picks
                </Link>
              </div>
              {games.length === 0 ? (
                <p className="empty-note">No {board.league} matches in this window.</p>
              ) : (
                <ul className="grid gap-2">
                  {games.map((g) => {
                    const home = g.home?.shortName || g.home?.name || "Home";
                    const away = g.away?.shortName || g.away?.name || "Away";
                    const top = g.picks[0];
                    return (
                      <li
                        key={g.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[13px] transition-colors hover:border-white/[0.14]"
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
