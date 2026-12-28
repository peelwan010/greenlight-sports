"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { RefreshCw } from "lucide-react";
import type { DayFixture, DayTip } from "@/lib/day-archive";
import type { SportDashboard } from "@/lib/dashboard-window";
import { formatKickoff, formatTimeIST, pct } from "@/lib/format";
import { isStrongTip } from "@/lib/tip-stats";
import { fetchBoard, isStaleBoard } from "@/lib/fetch-board";
import { visibleDashboardCounts } from "@/lib/board-slices";
import BoardPending from "./BoardPending";
import StaleBanner from "./StaleBanner";
import FootballBoardClient from "./FootballBoard";
import BasketballMatchBoard from "./BasketballMatchBoard";
import { OpenAllButton } from "./PicksColumns";
import { FOOTBALL_PICKS_SCOPE } from "./FootballPicksView";
import { BASKETBALL_PICKS_SCOPE } from "./BasketballPicksView";

type TabKey = "finished" | "today" | "upcoming";

const TABS: { key: TabKey; label: string; hint: string }[] = [
  { key: "finished", label: "Finished", hint: "Completed in the last 24 hours (IST)" },
  { key: "today", label: "Today / Live", hint: "Live first, then starting within 12 hours (IST)" },
  { key: "upcoming", label: "Upcoming", hint: "Starting in 12–24 hours (IST)" },
];

const TIER: Record<DayTip["verdict"], string> = {
  green: "Strong",
  lean: "Medium",
  neutral: "Neutral",
  trap: "Trap",
  avoid: "Avoid",
};

function outcomeText(tip: DayTip): "Won" | "Lost" | "Push" | "Void" | "—" {
  const label = (tip.outcomeLabel ?? "").toLowerCase();
  if (label.includes("void")) return "Void";
  if (tip.outcome === null && !label) return "—";
  if (label.includes("push")) return "Push";
  if (label.includes("win")) return "Won";
  if (label.includes("loss")) return "Lost";
  if (tip.outcome !== null) {
    if (tip.outcome >= 0.75) return "Won";
    if (tip.outcome <= 0.25) return "Lost";
    if (tip.outcome > 0.25 && tip.outcome < 0.75) return "Push";
  }
  return "—";
}

function outcomeClass(outcome: ReturnType<typeof outcomeText>): string {
  if (outcome === "Won") return "text-[var(--accent)]";
  if (outcome === "Lost") return "text-[var(--red)]";
  if (outcome === "Push") return "text-[var(--amber)]";
  if (outcome === "Void") return "text-[var(--faint)]";
  return "text-[var(--faint)]";
}

function actualResultText(tip: DayTip): string {
  if (tip.detail) return tip.detail;
  if (tip.actualValue !== null) return String(tip.actualValue);
  return "—";
}

function formatCompletedAt(iso: string | null, nowIso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const nowMs = Date.parse(nowIso);
  if (Number.isFinite(nowMs) && nowMs - d.getTime() < 60 * 60 * 1000) {
    const mins = Math.max(0, Math.round((nowMs - d.getTime()) / 60000));
    return mins <= 1 ? "just now" : `${mins}m ago`;
  }
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata",
    }).format(d) + " IST";
  } catch {
    return iso.slice(0, 16).replace("T", " ") + " IST";
  }
}

function topConfidence(fx: DayFixture): number {
  return fx.tips.reduce((max, tip) => Math.max(max, tip.prob), -1);
}

type FinishedSport = "football" | "basketball";

const FINISHED_SPORTS: { key: FinishedSport; label: string }[] = [
  { key: "football", label: "Football" },
  { key: "basketball", label: "Basketball" },
];

export function FinishedPanel({ sport, fixtures, now }: { sport: SportDashboard["sport"] | "all"; fixtures: DayFixture[]; now: string }) {
  const combined = sport === "all";
  const baseId = useId().replace(/:/g, "");
  const [activeSport, setActiveSport] = useState<FinishedSport>("football");
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const sportRefs = useRef<Record<FinishedSport, HTMLButtonElement | null>>({ football: null, basketball: null });
  const visibleSport = combined ? activeSport : sport;
  const noun = visibleSport === "football" ? "match" : "game";
  const plural = visibleSport === "football" ? "matches" : "games";
  const sportCounts: Record<FinishedSport, number> = {
    football: fixtures.filter((fx) => fx.sport === "football").length,
    basketball: fixtures.filter((fx) => fx.sport === "basketball").length,
  };
  const visibleFixtures = combined ? fixtures.filter((fx) => fx.sport === activeSport) : fixtures;
  const sortedFixtures = [...visibleFixtures].sort((a, b) => {
    const conf = topConfidence(b) - topConfidence(a);
    if (conf !== 0) return conf;
    return Date.parse(b.completedAt ?? b.kickoff) - Date.parse(a.completedAt ?? a.kickoff);
  });
  const allTips = sortedFixtures.flatMap((fx) => fx.tips);
  const graded = sortedFixtures.reduce(
    (acc, fx) => {
      for (const tip of fx.tips) {
        if (!isStrongTip(tip)) continue;
        const outcome = outcomeText(tip);
        if (outcome === "Won") acc.won++;
        else if (outcome === "Lost") acc.lost++;
        else if (outcome === "Push") acc.push++;
        else if (outcome === "Void") acc.void++;
        else acc.pending++;
      }
      return acc;
    },
    { won: 0, lost: 0, push: 0, void: 0, pending: 0 },
  );
  const tipsArchived = graded.won + graded.lost + graded.push + graded.void + graded.pending;
  const mediumOrLow = allTips.length - tipsArchived;
  const decided = graded.won + graded.lost;
  const hitRate = decided ? Math.round((graded.won / decided) * 100) : null;

  function toggle(id: string) {
    setOpenIds((cur) => ({ ...cur, [id]: !cur[id] }));
  }

  function onSportKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next =
      e.key === "Home"
        ? FINISHED_SPORTS[0]
        : e.key === "End"
          ? FINISHED_SPORTS[FINISHED_SPORTS.length - 1]
          : FINISHED_SPORTS[(idx + (e.key === "ArrowRight" ? 1 : FINISHED_SPORTS.length - 1)) % FINISHED_SPORTS.length];
    setActiveSport(next.key);
    sportRefs.current[next.key]?.focus();
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="label text-[var(--accent)]/70">Finished · last 24h · IST</p>
        <h2 className="mt-2 text-[26px] leading-[1.08] text-[var(--heading)] sm:text-[32px]">
          {sortedFixtures.length} completed {sortedFixtures.length === 1 ? noun : plural}
        </h2>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">
          Every prediction is compared against the official final score and marked Won, Lost, Tie or Cancelled. Win totals and win rate count only strong (high-confidence) picks — medium, low and avoid calls stay in the table but are not counted. Open a {noun} to see its pick type, prediction, confidence and result rows, sorted by confidence.
        </p>
      </div>

      {combined && (
        <div
          role="tablist"
          aria-label="Finished sport"
          className="grid grid-cols-2 gap-2 rounded-[4px] border border-white/[0.07] bg-white/[0.015] p-1.5 sm:flex sm:w-fit"
        >
          {FINISHED_SPORTS.map((item, idx) => {
            const selected = activeSport === item.key;
            const count = sportCounts[item.key];
            return (
              <button
                key={item.key}
                ref={(el) => {
                  sportRefs.current[item.key] = el;
                }}
                id={`${baseId}-sport-tab-${item.key}`}
                role="tab"
                type="button"
                aria-selected={selected}
                aria-controls={`${baseId}-sport-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveSport(item.key)}
                onKeyDown={(e) => onSportKeyDown(e, idx)}
                className={`flex min-h-11 items-center justify-between gap-4 rounded-[4px] border px-3.5 py-2 text-left transition sm:min-w-[196px] ${
                  selected
                    ? "border-[var(--accent)]/40 bg-[var(--accent)]/[0.1] text-[var(--heading)]"
                    : "border-transparent text-[var(--muted)] hover:bg-white/[0.04] hover:text-[var(--ink)]"
                }`}
              >
                <span className="flex flex-col">
                  <span className="text-[13px] font-semibold leading-tight">{item.label}</span>
                  <span className="mt-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--faint)]">Finished · last 24h</span>
                </span>
                <span
                  aria-label={`${count} finished ${item.key === "football" ? "matches" : "games"}`}
                  className={`rounded-[4px] border px-2 py-1 text-[12px] font-semibold tabular-nums ${
                    selected ? "border-[var(--accent)]/35 bg-black/25 text-[var(--accent)]" : "border-white/10 bg-black/20 text-[var(--muted)]"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div
        id={combined ? `${baseId}-sport-panel` : undefined}
        role={combined ? "tabpanel" : undefined}
        aria-labelledby={combined ? `${baseId}-sport-tab-${activeSport}` : undefined}
        className="min-w-0 space-y-5"
      >
        {!sortedFixtures.length && (
          <div className="rounded-[4px] border border-dashed border-white/[0.1] bg-white/[0.015] px-5 py-10 text-center">
            <p className="text-[14px] font-semibold text-[var(--heading)]">No finished {plural} in the last 24 hours</p>
            <p className="mx-auto mt-1.5 max-w-md text-[12.5px] leading-relaxed text-[var(--muted)]">
              {visibleSport === "football" ? "Football matches" : "Basketball games"} move here automatically as soon as full time and the final score are recorded. Try the other sport or check Today / Live.
            </p>
          </div>
        )}

        {sortedFixtures.length > 0 && (
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[4px] border border-white/[0.07] bg-white/[0.07] sm:grid-cols-4" aria-label={`${noun} grading readout`}>
            <div className="bg-[var(--panel)] px-4 py-3">
              <p className="label">Strong picks</p>
              <p className="mono mt-1.5 text-[20px] font-semibold leading-none text-[var(--heading)]">{tipsArchived}</p>
              <p className="mt-1.5 text-[11px] text-[var(--faint)]">
                {graded.pending ? `${graded.pending} waiting for a result` : "All checked"}
                {mediumOrLow ? ` · ${mediumOrLow} weaker picks not counted` : ""}
              </p>
            </div>
            <div className="bg-[var(--panel)] px-4 py-3">
              <p className="label">Won / Lost</p>
              <p className="mono mt-1.5 text-[20px] font-semibold leading-none tabular-nums">
                <span className="text-[var(--accent)]">{graded.won}</span>
                <span className="mx-1.5 text-[var(--faint)]">/</span>
                <span className="text-[var(--red)]">{graded.lost}</span>
              </p>
              <p className="mt-1.5 text-[11px] text-[var(--faint)]">Strong picks only</p>
            </div>
            <div className="bg-[var(--panel)] px-4 py-3">
              <p className="label">Win rate</p>
              <p className="mono mt-1.5 text-[20px] font-semibold leading-none tabular-nums text-[var(--accent)]">{hitRate === null ? "—" : `${hitRate}%`}</p>
              <p className="mt-1.5 text-[11px] text-[var(--faint)]">Strong picks · won ÷ settled</p>
            </div>
            <div className="bg-[var(--panel)] px-4 py-3">
              <p className="label">Tie / Cancelled</p>
              <p className="mono mt-1.5 text-[20px] font-semibold leading-none tabular-nums text-[var(--amber)]">
                {graded.push}
                <span className="mx-1.5 text-[var(--faint)]">/</span>
                <span className="text-[var(--muted)]">{graded.void}</span>
              </p>
              <p className="mt-1.5 text-[11px] text-[var(--faint)]">Not counted in win rate</p>
            </div>
          </div>
        )}

        {sortedFixtures.map((fx) => {
          const id = `${fx.sport}:${fx.id}`;
          const open = Boolean(openIds[id]);
          const panelId = `${baseId}-fx-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
          const tips = [...fx.tips].sort((a, b) => b.prob - a.prob);
          const strong = tips.filter(isStrongTip);
          const counts = strong.reduce(
            (acc, tip) => {
              const o = outcomeText(tip);
              if (o === "Won") acc.won++;
              else if (o === "Lost") acc.lost++;
              else if (o === "Push") acc.push++;
              else if (o === "Void") acc.void++;
              else acc.pending++;
              return acc;
            },
            { won: 0, lost: 0, push: 0, void: 0, pending: 0 },
          );
          return (
            <article key={id} className="min-w-0 rounded-[4px] border border-white/[0.08] bg-white/[0.02]">
              <button
                type="button"
                onClick={() => toggle(id)}
                aria-expanded={open}
                aria-controls={panelId}
                className="flex min-h-11 w-full flex-wrap items-start justify-between gap-3 rounded-[4px] p-4 text-left transition hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:p-5"
              >
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--faint)]">
                    {fx.leagueShort ?? fx.league}
                  </p>
                  <h3 className="mt-1 text-base font-semibold text-[var(--heading)]">
                    {fx.homeTeam} <span className="text-[var(--faint)]">vs</span> {fx.awayTeam}
                  </h3>
                  <p className="mt-1 text-[12px] text-[var(--faint)]">
                    Kickoff {formatKickoff(fx.kickoff)}
                    {fx.completedAt ? ` · Finished ${formatCompletedAt(fx.completedAt, now)}` : ""}
                    {fx.homeHtScore !== null && fx.awayHtScore !== null ? ` · HT ${fx.homeHtScore}–${fx.awayHtScore}` : ""}
                  </p>
                  <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px]">
                    {strong.length ? (
                      <>
                        <span className="text-[var(--accent)]">Won {counts.won}</span>
                        <span className="text-[var(--red)]">Lost {counts.lost}</span>
                        <span className="text-[var(--amber)]">Tie {counts.push}</span>
                        {counts.void ? <span className="text-[var(--faint)]">Cancelled {counts.void}</span> : null}
                        {counts.pending ? <span className="text-[var(--faint)]">Awaiting result {counts.pending}</span> : null}
                        {tips.length > strong.length ? (
                          <span className="text-[var(--faint)]">· {tips.length - strong.length} weaker picks not counted</span>
                        ) : null}
                      </>
                    ) : tips.length ? (
                      <span className="text-[var(--faint)]">No strong picks · weaker picks not counted</span>
                    ) : (
                      <span className="text-[var(--faint)]">No predictions saved</span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <div className="rounded-[4px] border border-white/10 bg-black/30 px-3 py-2 text-center">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[var(--faint)]">Final score</p>
                    <p className="text-lg font-semibold tabular-nums text-[var(--heading)]">
                      {fx.homeScore ?? "–"} <span className="text-[var(--faint)]">–</span> {fx.awayScore ?? "–"}
                    </p>
                  </div>
                  <span className="mono flex flex-col items-center text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    <span aria-hidden="true" className={`text-[14px] transition ${open ? "rotate-180" : ""}`}>▾</span>
                    {open ? "Hide" : "View"}
                  </span>
                </div>
              </button>

              {open && (
                <div id={panelId} className="border-t border-white/[0.07] p-4 sm:p-5">
                  {tips.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
                        <thead>
                          <tr className="border-b border-white/10 text-[11px] uppercase tracking-[0.12em] text-[var(--faint)]">
                            <th className="py-2 pr-3 font-medium">Pick type</th>
                            <th className="py-2 pr-3 font-medium">Prediction</th>
                            <th className="py-2 pr-3 font-medium">Confidence</th>
                            <th className="py-2 pr-3 font-medium">Final result</th>
                            <th className="py-2 font-medium">Result</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tips.map((tip, i) => {
                            const outcome = outcomeText(tip);
                            return (
                              <tr key={`${tip.key}-${i}`} className="border-b border-white/[0.06] align-top last:border-b-0">
                                <td className="py-2 pr-3 text-[var(--muted)]">{tip.group}</td>
                                <td className="py-2 pr-3 text-[var(--ink)]">{tip.label}</td>
                                <td className="py-2 pr-3 whitespace-nowrap text-[var(--ink)]">
                                  <span className="text-[var(--muted)]">{TIER[tip.verdict]} · </span>
                                  <span className="tabular-nums">{pct(tip.prob)}</span>
                                </td>
                                <td className="py-2 pr-3 text-[var(--muted)]">{actualResultText(tip)}</td>
                                <td className={`py-2 font-semibold ${outcomeClass(outcome)}`}>{outcome}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="text-[13px] text-[var(--faint)]">No predictions were saved for this {noun}.</p>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

export default function DashboardTabs({
  sport,
  initial = null,
}: {
  sport: "football" | "basketball";
  initial?: SportDashboard | null;
}) {
  const baseId = useId().replace(/:/g, "");
  const [data, setData] = useState<SportDashboard | null>(initial);
  const [active, setActive] = useState<TabKey>("today");
  const [loadedTab, setLoadedTab] = useState<TabKey | null>(initial ? "today" : null);
  const [refreshing, setRefreshing] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [clockMs, setClockMs] = useState<number | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ finished: null, today: null, upcoming: null });

  const refresh = useCallback(
    async (force: boolean, tab: TabKey) => {
      setRefreshing(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ sport, tab });
        if (force) qs.set("force", "1");
        const next = await fetchBoard<SportDashboard>(`/api/dashboard?${qs.toString()}`);
        setData(next);
        setLoadedTab(tab);
        setStaleAt(isStaleBoard(next) ? (next as { __staleSnapshotAt?: string }).__staleSnapshotAt ?? null : null);
        const status = next.board?.refresh?.status ?? "success";
        if (force) {
          setFeedback(
            status === "success"
              ? { tone: "ok", text: "Updated successfully — showing the latest provider data." }
              : status === "partial"
                ? { tone: "warn", text: "Some providers refreshed. Showing the latest available data for the rest." }
                : { tone: "warn", text: "Refresh failed. Showing the previous data." },
          );
        }
        const announced = visibleDashboardCounts(next, tab, Date.now());
        setAnnouncement(
          `Updated. ${announced.finished} finished, ${announced.today} live or within 12 hours, ${announced.upcoming} in 12 to 24 hours.`,
        );
      } catch {
        if (force) setFeedback({ tone: "warn", text: "Refresh failed. Showing the previous data." });
        setError("Could not reach the live feed. Showing the last successful snapshot — try again in a moment.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [sport],
  );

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

  useEffect(() => {
    const update = () => setClockMs(Date.now());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, []);

  if (!data) {
    return <BoardPending loading={loading} error={error} onRetry={() => void refresh(false, active)} />;
  }

  const counts = visibleDashboardCounts(data, active, clockMs ?? Date.parse(data.now) ?? 0);

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const offset = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : TABS[(idx + offset + TABS.length) % TABS.length];
    setActive(next.key);
    tabRefs.current[next.key]?.focus();
  }

  return (
    <div>
      {loadedTab === active && staleAt ? (
        <div className="mb-4">
          <StaleBanner snapshotAt={staleAt} />
        </div>
      ) : null}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label flex items-center gap-2.5 text-[var(--gold)]">
            <span className="gold-rule" aria-hidden="true" />
            {sport === "football" ? "Football" : "Basketball"} dashboard
          </p>
          <h1 className="mt-2 text-[30px] leading-[1.05] text-[var(--heading)] sm:text-[40px]">
            Finished, live and upcoming
          </h1>
          <p className="mt-2.5 max-w-2xl text-[13.5px] leading-relaxed text-[var(--muted)]">
            Rolling 24-hour boards on IST. Finished shows every original prediction graded against the final result; Today / Live puts live matches first and then the next 12 hours; Upcoming covers 12–24 hours ahead. Status and placement update automatically.
          </p>
        </div>
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <div className="flex flex-wrap items-center gap-2">
            {active !== "finished" ? (
              <OpenAllButton scope={sport === "football" ? FOOTBALL_PICKS_SCOPE : BASKETBALL_PICKS_SCOPE} />
            ) : null}
            <button
              type="button"
              onClick={() => void refresh(true, active)}
              disabled={refreshing}
              aria-busy={refreshing}
              className="btn !px-3 !py-1.5 text-[12px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden />
              {refreshing ? "Updating…" : "Refresh"}
            </button>
          </div>
          <span className="label !text-[10px] !tracking-[0.06em]" role="status" aria-live="polite">
            {refreshing
              ? "Updating board…"
              : data.board?.refresh?.status === "failed"
                ? `Provider unavailable · ${data.board?.refresh?.lastSuccessAt ? `last update ${formatTimeIST(data.board.refresh.lastSuccessAt)}` : "no successful update yet"}`
                : data.board?.refresh?.status === "partial"
                  ? `Some feeds delayed · ${data.board?.refresh?.lastSuccessAt ? `last update ${formatTimeIST(data.board.refresh.lastSuccessAt)}` : "no successful update yet"}`
                  : `Last updated ${formatTimeIST(data.board?.refresh?.lastSuccessAt ?? data.now)}`}
          </span>
        </div>
      </div>

      <div role="group" aria-label={`${sport} match windows`} className="mb-7 flex flex-wrap gap-2">
        {TABS.map((tab, idx) => {
          const selected = active === tab.key;
          return (
            <button
              key={tab.key}
              ref={(el) => {
                tabRefs.current[tab.key] = el;
              }}
              id={`${baseId}-tab-${tab.key}`}
              type="button"
              aria-pressed={selected}
              aria-controls={selected ? `${baseId}-panel-${tab.key}` : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(tab.key)}
              onKeyDown={(e) => onTabKeyDown(e, idx)}
              title={tab.hint}
              className={`flex min-h-11 min-w-[124px] flex-1 items-center justify-between gap-3 rounded-full border px-4 py-2 text-left transition sm:flex-none ${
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
                className={`mono rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  selected ? "bg-black/30 text-[var(--gold)]" : "bg-white/[0.055] text-[var(--muted)]"
                }`}
              >
                {counts[tab.key]}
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
      {error && (
        <div className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">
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
          <FinishedPanel sport={sport} fixtures={data.finished} now={data.now} />
        )}
        {active === "today" &&
          (data.sport === "football" ? (
            <FootballBoardClient
              initial={data.board}
              tabMode="today"
              now={Date.parse(data.now)}
              embedded
            />
          ) : (
            <BasketballMatchBoard
              initial={data.board}
              tabMode="today"
              now={Date.parse(data.now)}
              embedded
            />
          ))}
        {active === "upcoming" &&
          (data.sport === "football" ? (
            <FootballBoardClient
              initial={data.board}
              tabMode="upcoming"
              now={Date.parse(data.now)}
              embedded
            />
          ) : (
            <BasketballMatchBoard
              initial={data.board}
              tabMode="upcoming"
              now={Date.parse(data.now)}
              embedded
            />
          ))}
      </div>
    </div>
  );
}
