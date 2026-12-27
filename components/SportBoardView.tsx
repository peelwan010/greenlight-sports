"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import type { LeagueKey, PickRecommendation, SportsBoard, SportsGame } from "@/lib/sports/types";
import BoardPending from "@/components/BoardPending";
import SportDisabled from "@/components/SportDisabled";
import StaleBanner from "@/components/StaleBanner";
import { MorePicks, TierBadge } from "@/components/ui";
import { sortByEdgeDesc, tierForEdge } from "@/lib/pick-tiers";
import { SportsPicksView, picksScopeFor } from "@/components/SportsPicksView";
import { OpenAllButton } from "@/components/PicksColumns";
import { isStaleBoard } from "@/lib/fetch-board";
import { splitDashboardWindow } from "@/lib/tab-window";

const SPORT_COPY: Record<LeagueKey, { league: string; label: string; path: string; blurb: string }> = {
  mlb: {
    league: "MLB",
    label: "Baseball",
    path: "/baseball",
    blurb: "Runscoring, starter quality and home park edge via Poisson run simulation, compared only with verified market prices.",
  },
  tennis: {
    league: "Tennis",
    label: "Tennis",
    path: "/tennis",
    blurb: "ATP and WTA matches priced from ranking strength through service holds, set scorelines and match simulation.",
  },
};

type Tab = "upcoming" | "live" | "finished" | "today" | "all";

function pctLabel(p: number): string {
  return `${(p * 100).toFixed(1)}%`;
}

function oddsLabel(odds: number | null): string {
  if (odds === null) return "No price";
  return odds > 0 ? `+${odds}` : `${odds}`;
}

function SimDetails({ game }: { game: SportsGame }) {
  const m = game.model;
  const sim = m.simulation;
  const probRows = Object.entries(sim.probabilities);
  return (
    <div className="mt-3 grid gap-3 rounded-[4px] border border-white/10 bg-white/[0.02] p-3 text-[12px] leading-relaxed text-[var(--muted)]">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[var(--faint)]">Model</p>
        <p className="mt-1 text-[var(--heading)]/90">{m.method}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">Expected score</p>
          <p className="text-[var(--heading)]">
            {game.home?.shortName} {m.expectedHome.toFixed(2)} — {m.expectedAway.toFixed(2)} {game.away?.shortName}
          </p>
          <p className="mt-1">
            Fair total <span className="text-[var(--heading)]">{m.fairTotal.toFixed(1)}</span> · fair handicap{" "}
            <span className="text-[var(--heading)]">
              {game.home?.shortName} {m.fairSpreadHome > 0 ? "+" : ""}
              {m.fairSpreadHome.toFixed(1)}
            </span>
          </p>
        </div>
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">Uncertainty</p>
          <p>{m.uncertainty}.</p>
          <p className="mt-1">
            {sim.runs.toLocaleString("en-GB")} simulations · 10–90% total {sim.p10Total.toFixed(1)}–{sim.p90Total.toFixed(1)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {probRows.map(([k, v]) => (
          <span key={k} className="pill pill-neutral">
            {k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase())}: {(v * 100).toFixed(1)}%
          </span>
        ))}
      </div>
      <div>
        <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">Inputs</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {m.inputs.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {game.market ? (
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">Verified market — {game.market.provider}</p>
          <p className="mt-1">
            Moneyline {oddsLabel(game.market.moneyline.home)} / {oddsLabel(game.market.moneyline.away)}
            {game.market.moneyline.draw !== null ? ` / ${oddsLabel(game.market.moneyline.draw)}` : ""} · total {game.market.total.line ?? "—"}{" "}
            ({oddsLabel(game.market.total.over)} / {oddsLabel(game.market.total.under)}) · spread {game.market.spread.homeLine ?? "—"}
          </p>
          {game.market.noVig.home !== null ? (
            <p className="mt-1">
              No-vig probability: {game.home?.shortName} {pctLabel(game.market.noVig.home)} / {game.away?.shortName} {pctLabel(game.market.noVig.away ?? 0)}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-[var(--faint)]">No verified bookmaker price is attached to this fixture, so nothing here is marked as an actionable pick.</p>
      )}
      {game.players.length > 0 ? (
        <div>
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">Player projections</p>
          <ul className="mt-1 space-y-0.5">
            {game.players.map((p) => (
              <li key={`${p.player}:${p.stat}`}>
                {p.player} — {p.stat}: <span className="text-[var(--heading)]">{p.projection.toFixed(1)} {p.unit}</span> ({p.confidence}% confidence)
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className="list-disc space-y-0.5 pl-4">
        {game.explanation.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function PickRow({ pick }: { pick: PickRecommendation }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[4px] border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[12px]">
      <span className="font-medium text-[var(--heading)]">{pick.selection}</span>
      {pick.marketBacked ? <TierBadge tier={tierForEdge((pick.edgePct ?? 0) / 100)} small /> : null}
      <span className={`pill ${pick.marketBacked ? "pill-green" : "pill-neutral"}`}>{pick.confidence}% confidence</span>
      {pick.marketBacked ? (
        <span className="text-[var(--muted)]">
          model {pctLabel(pick.modelProb)} vs market {pick.marketProb !== null ? pctLabel(pick.marketProb) : "—"}
          {pick.edgePct !== null ? ` · edge ${pick.edgePct > 0 ? "+" : ""}${pick.edgePct.toFixed(1)}%` : ""} · {oddsLabel(pick.odds)}
        </span>
      ) : (
        <span className="text-[var(--faint)]">Model lean · no verified price</span>
      )}
    </div>
  );
}

function GameCard({ game }: { game: SportsGame }) {
  const [open, setOpen] = useState(false);
  const homeScore = game.status.state !== "pre" ? game.home?.score ?? "" : "";
  const awayScore = game.status.state !== "pre" ? game.away?.score ?? "" : "";
  return (
    <div className="card-soft p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">
            {game.round ? `${game.round} · ` : ""}
            {new Date(game.date).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] font-semibold text-[var(--heading)]">
            <span>
              {game.away?.shortName ?? game.away?.name}
              {awayScore !== "" ? ` ${awayScore}` : ""}
            </span>
            <span className="text-[var(--faint)]">@</span>
            <span>
              {game.home?.shortName ?? game.home?.name}
              {homeScore !== "" ? ` ${homeScore}` : ""}
            </span>
            <span className={`pill ${game.status.completed ? "pill-neutral" : game.status.state === "in" ? "pill-green" : "pill-lean"}`}>{game.status.detail || (game.status.state === "pre" ? "Scheduled" : game.status.state)}</span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost !min-h-8 shrink-0 !px-2 !py-1 text-[11px]"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Hide details" : "Details"} {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
        <div>
          <p className="text-[10.5px] uppercase tracking-[0.08em] text-[var(--faint)]">Win prob</p>
          <p className="text-[var(--heading)]">
            {game.home?.abbreviation || game.home?.shortName} {pctLabel(game.model.homeWinProb)} · {game.away?.abbreviation || game.away?.shortName} {pctLabel(game.model.awayWinProb)}
          </p>
        </div>
        <div>
          <p className="text-[10.5px] uppercase tracking-[0.08em] text-[var(--faint)]">Fair total</p>
          <p className="text-[var(--heading)]">{game.model.fairTotal.toFixed(1)}</p>
        </div>
        <div>
          <p className="text-[10.5px] uppercase tracking-[0.08em] text-[var(--faint)]">Fair handicap ({game.home?.abbreviation})</p>
          <p className="text-[var(--heading)]">
            {game.model.fairSpreadHome > 0 ? "+" : ""}
            {game.model.fairSpreadHome.toFixed(1)}
          </p>
        </div>
        <div>
          <p className="text-[10.5px] uppercase tracking-[0.08em] text-[var(--faint)]">Market</p>
          <p className="text-[var(--heading)]">{game.market ? game.market.provider : "Not offered"}</p>
        </div>
      </div>

      {game.picks.length > 0 ? (
        <>
          {(() => {
            const backed = sortByEdgeDesc(game.picks.filter((p) => p.marketBacked), (p) => (p.edgePct ?? 0) / 100).slice(0, 3);
            const others = game.picks.filter((p) => !p.marketBacked);
            return (
              <>
                <div className="mt-3 grid gap-1.5">
                  {backed.map((p) => (
                    <PickRow key={p.id} pick={p} />
                  ))}
                </div>
                {!backed.length && <p className="mt-3 text-[11.5px] text-[var(--muted)]">No strong pick with a real price right now. Model leans are under More picks.</p>}
                <MorePicks count={others.length}>
                  {others.slice(0, 6).map((p) => (
                    <PickRow key={p.id} pick={p} />
                  ))}
                </MorePicks>
              </>
            );
          })()}
        </>
      ) : (
        <p className="mt-3 text-[11.5px] text-[var(--faint)]">No priced edge or strong enough model lean on this fixture.</p>
      )}

      {open ? <SimDetails game={game} /> : null}
    </div>
  );
}

export default function SportBoardView({ sport, initial }: { sport: LeagueKey; initial?: SportsBoard | null }) {
  const copy = SPORT_COPY[sport];
  const baseId = useId().replace(/:/g, "");
  const [board, setBoard] = useState<SportsBoard | null>(initial ?? null);
  const isWindowed = sport === "tennis";
  const [tab, setTab] = useState<Tab>(isWindowed ? "today" : "upcoming");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ upcoming: null, live: null, finished: null, today: null, all: null });

  useEffect(() => {
    if (!isWindowed) return;
    const id = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [isWindowed]);

  const load = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      if (force) setFeedback(null);
      try {
        const res = await fetch(`/api/sports/${sport}${force ? "?force=1" : ""}`, { cache: "no-store" });
        const json = await res.json();
        if (Array.isArray(json?.games)) {
          const next = json as SportsBoard;
          setBoard(next);
          setStaleAt(isStaleBoard(next) ? (next as unknown as { __staleSnapshotAt?: string }).__staleSnapshotAt ?? null : null);
          if (force) {
            setFeedback(
              next.refresh?.status === "success"
                ? { tone: "ok", text: "Updated successfully — showing the latest feed." }
                : next.refresh?.status === "partial"
                  ? { tone: "warn", text: "Some feeds refreshed. Showing the latest available data for the rest." }
                  : { tone: "warn", text: "Refresh failed. Showing the previous data." },
            );
          }
        } else {
          throw new Error(json?.error ?? `${copy.league} board unavailable`);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : `${copy.league} board unavailable`);
      } finally {
        setLoading(false);
      }
    },
    [sport, copy.league],
  );

  useEffect(() => {
    const start = setTimeout(() => {
      if (!initial) void load(false);
    }, 0);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 45_000);
    return () => {
      clearTimeout(start);
      clearInterval(id);
    };
  }, [initial, load]);

  const split = useMemo(() => {
    if (!isWindowed) return null;
    const items = (board?.games ?? []).map((g) => ({
      id: g.id,
      statusState: g.status.state,
      kickoff: g.date,
      sport: "tennis" as const,
      game: g,
    }));
    return splitDashboardWindow(items, clock);
  }, [board, clock, isWindowed]);

  const counts = useMemo<Record<Tab, number>>(() => {
    const all = board?.games ?? [];
    if (split) {
      return {
        finished: split.finished.length,
        today: split.live.length + split.today.length,
        upcoming: split.upcoming.length,
        live: split.live.length,
        all: all.length,
      };
    }
    return {
      upcoming: all.filter((g) => g.status.state === "pre").length,
      live: all.filter((g) => g.status.state === "in").length,
      finished: all.filter((g) => g.status.state === "post").length,
      today: 0,
      all: all.length,
    };
  }, [board, split]);

  const games = useMemo(() => {
    const all = board?.games ?? [];
    if (split) {
      if (tab === "finished") return split.finished.map((x) => x.game);
      if (tab === "today") return [...split.live, ...split.today].map((x) => x.game);
      return split.upcoming.map((x) => x.game);
    }
    if (tab === "all") return [...all].reverse();
    if (tab === "today") return all.filter((g) => g.status.state === "in");
    const state = tab === "upcoming" ? "pre" : tab === "live" ? "in" : "post";
    return all.filter((g) => g.status.state === state);
  }, [board, tab, split]);

  const visibleIds = useMemo(() => {
    if (!split) return null;
    return new Set([...split.finished, ...split.live, ...split.today, ...split.upcoming].map((x) => x.id));
  }, [split]);

  const topPicks = useMemo(() => {
    const picks = board?.topPicks ?? [];
    const visible = visibleIds ? picks.filter((p) => visibleIds.has(p.gameId)) : picks;
    return sortByEdgeDesc(visible.filter((p) => p.marketBacked), (p) => (p.edgePct ?? 0) / 100);
  }, [board, visibleIds]);

  if (board?.disabled) {
    return <SportDisabled league={copy.league} label={copy.label} boardPath={copy.path} />;
  }

  const failed = board?.refresh.status === "failed";
  const TABS: [Tab, string][] = isWindowed
    ? [
        ["finished", "Finished"],
        ["today", "Today / Live"],
        ["upcoming", "Upcoming"],
      ]
    : [
        ["upcoming", "Upcoming"],
        ["live", "Live"],
        ["finished", "Finished"],
        ["all", "All"],
      ];

  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const offset = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : TABS[(idx + offset + TABS.length) % TABS.length];
    setTab(next[0]);
    tabRefs.current[next[0]]?.focus();
  }

  const header = (
    <>
      <p className="label flex items-center gap-2.5 text-[var(--gold)]">
        <span className="gold-rule" aria-hidden="true" />
        {copy.league}
      </p>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] leading-[1.05] text-[var(--heading)] sm:text-[42px]">{copy.label}</h1>
          <p className="mt-2 max-w-2xl text-[13.5px] leading-relaxed text-[var(--muted)]">{copy.blurb}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OpenAllButton scope={picksScopeFor(sport)} />
          <button
            type="button"
            className="btn text-[12px]"
            onClick={() => void load(true)}
            disabled={loading}
            aria-busy={loading}
            aria-label={`Refresh ${copy.league}`}
          >
            <RefreshCw size={13} className={loading ? "motion-safe:animate-spin" : ""} aria-hidden="true" /> {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <p className="mt-2 text-[11.5px] text-[var(--faint)]" aria-live="polite">
        {board?.seasonPhase ? `${board.seasonPhase.replace(/-/g, " ")}${board.season ? ` ${board.season}` : ""} · ` : ""}
        {board ? `${new Date(board.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST · ` : ""}
        {board ? `Free verified feed: ${failed ? "refresh failed" : board.refresh.status === "partial" ? "partial data" : "live"}` : "Connecting to the verified feed"}
      </p>
      {isWindowed ? (
        <p className="mt-1 text-[11.5px] text-[var(--faint)]">
          Finished = last 24h · Today / Live = live + starts within 12h · Upcoming = 12–24h out
        </p>
      ) : null}
    </>
  );

  if (!board) {
    return (
      <div>
        {header}
        <div className="mt-5">
          <BoardPending loading={loading || !error} error={error} onRetry={() => void load(true)} />
        </div>
      </div>
    );
  }

  return (
    <div>
      {header}

      {staleAt ? (
        <div className="mt-4">
          <StaleBanner snapshotAt={staleAt} />
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className={`mt-4 rounded-[4px] border px-4 py-3 text-[12.5px] ${
            feedback.tone === "ok"
              ? "border-[var(--accent)]/30 bg-[var(--accent)]/[0.08] text-[var(--accent)]"
              : "border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] text-[var(--amber)]"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {error ? (
        <div className="mt-4 rounded-[4px] border border-[var(--amber)]/40 bg-[var(--amber)]/10 px-4 py-3 text-[12.5px] text-[var(--amber)]" role="alert">
          {error}{" "}
          <button type="button" className="underline" onClick={() => void load(true)}>
            Try again
          </button>
        </div>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2 rounded-[4px] border border-white/[0.07] bg-white/[0.015] p-1.5" role="tablist" aria-label={`${copy.league} fixtures`}>
        {TABS.map(([key, label], idx) => {
          const selected = tab === key;
          return (
            <button
              key={key}
              ref={(el) => {
                tabRefs.current[key] = el;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${key}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(key)}
              onKeyDown={(e) => onTabKeyDown(e, idx)}
              className={`chip ${selected ? "chip-active" : ""} !px-3 !py-1.5 text-[12px]`}
            >
              {label} <span className="mono text-[11px] opacity-70">{counts[key]}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 grid gap-2.5" role="tabpanel" id={`${baseId}-panel-${tab}`} aria-labelledby={`${baseId}-tab-${tab}`}>
        {games.length === 0 ? (
          <div className="card p-6">
            <p className="text-[14px] font-semibold text-[var(--heading)]">No {copy.league} games in this view right now</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">
              {board.games.length === 0
                ? "The free verified feed has no fixtures on its current slate (this is normal around an off day, an off-season or between tournament rounds). Nothing is invented to fill the space."
                : isWindowed
                  ? "Try another window — matches appear here when they are within 24 hours of starting."
                  : "Try another tab, or check the All tab for the full feed."}
            </p>
          </div>
        ) : (
          <SportsPicksView board={board} games={games} nowMs={clock} />
        )}
      </div>

      <details className="mt-8 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
        <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
          Best bets right now ({topPicks.length})
        </summary>
        {topPicks.length > 0 ? (
          <div className="mt-4 grid gap-2 md:grid-cols-2">
            {topPicks.slice(0, 6).map((p) => (
              <div key={p.id} className="card-soft p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--heading)]">{p.selection}</span>
                  <span className="inline-flex items-center gap-1.5">
                    <TierBadge tier={tierForEdge((p.edgePct ?? 0) / 100)} small />
                    <span className="pill pill-green">{p.confidence}% confidence</span>
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] text-[var(--muted)]">
                  {p.league} · {p.gameName}
                </p>
                <p className="mt-1 text-[11.5px] text-[var(--faint)]">
                  Model {pctLabel(p.modelProb)} vs market {p.marketProb !== null ? pctLabel(p.marketProb) : "—"} · edge {p.edgePct !== null ? `${p.edgePct > 0 ? "+" : ""}${p.edgePct.toFixed(1)}%` : "—"} · {oddsLabel(p.odds)}
                </p>
                <p className="mt-1 text-[11.5px] text-[var(--muted)]">{p.label}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-4 card-soft p-4 text-[12.5px] text-[var(--muted)]">
            No actionable picks right now: a pick needs a verified bookmaker price and a model edge over the no-vig market. Model projections are still
            shown on each fixture above.
          </p>
        )}
      </details>

      {games.length > 0 ? (
        <details className="mt-4 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
          <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
            Match cards ({games.length})
          </summary>
          <div className="mt-4 grid gap-2.5">
            {games.map((g) => (
              <GameCard key={g.id} game={g} />
            ))}
          </div>
        </details>
      ) : null}

      {board ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="card-soft p-5">
            <h2 className="font-sans text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">How this model works</h2>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-[var(--muted)]">
              {board.methods.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
          <div className="card-soft p-5">
            <h2 className="font-sans text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Data notes</h2>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-[var(--muted)]">
              {board.dataNotes.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
            <p className="mt-3 text-[11.5px] text-[var(--faint)]">
              Sources: {board.refresh.sources.map((s) => `${s.name} ${s.ok ? "✓" : "✕"}`).join(" · ")}
            </p>
          </div>
        </div>
      ) : null}

      <p className="mt-6 text-[11.5px] text-[var(--faint)]">
        Turn this sport on or off in{" "}
        <Link href="/settings/sports" className="text-[var(--accent)] underline-offset-2 hover:underline">
          Sports settings
        </Link>
        .
      </p>
    </div>
  );
}
