"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import type { LeagueKey, PickRecommendation, SportsBoard, SportsGame } from "@/lib/sports/types";
import SportDisabled from "@/components/SportDisabled";

const SPORT_COPY: Record<LeagueKey, { league: string; label: string; path: string; blurb: string }> = {
  mlb: {
    league: "MLB",
    label: "Baseball",
    path: "/baseball",
    blurb: "Runscoring, starter quality and home park edge via Poisson run simulation, compared only with verified market prices.",
  },
  nhl: {
    league: "NHL",
    label: "Ice hockey",
    path: "/hockey",
    blurb: "Regulation goals, overtime resolution, puck line and totals from 1,600 simulated games.",
  },
  nfl: {
    league: "NFL",
    label: "American football",
    path: "/nfl",
    blurb: "Offence-versus-defence blending with a 2-point home edge, simulated spreads and totals.",
  },
  tennis: {
    league: "Tennis",
    label: "Tennis",
    path: "/tennis",
    blurb: "ATP and WTA matches priced from ranking strength through service holds, set scorelines and match simulation.",
  },
};

type Tab = "upcoming" | "live" | "finished" | "all";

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
        <div className="mt-3 grid gap-1.5">
          {game.picks.slice(0, 3).map((p) => (
            <PickRow key={p.id} pick={p} />
          ))}
        </div>
      ) : (
        <p className="mt-3 text-[11.5px] text-[var(--faint)]">No priced edge or strong enough model lean on this fixture.</p>
      )}

      {open ? <SimDetails game={game} /> : null}
    </div>
  );
}

export default function SportBoardView({ sport, initial }: { sport: LeagueKey; initial?: SportsBoard | null }) {
  const copy = SPORT_COPY[sport];
  const [board, setBoard] = useState<SportsBoard | null>(initial ?? null);
  const [tab, setTab] = useState<Tab>("upcoming");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/sports/${sport}${force ? "?force=1" : ""}`, { cache: "no-store" });
        const json = await res.json();
        if (Array.isArray(json?.games)) {
          setBoard(json as SportsBoard);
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

  const counts = useMemo(() => {
    const games = board?.games ?? [];
    return {
      upcoming: games.filter((g) => g.status.state === "pre").length,
      live: games.filter((g) => g.status.state === "in").length,
      finished: games.filter((g) => g.status.state === "post").length,
      all: games.length,
    };
  }, [board]);

  const games = useMemo(() => {
    const all = board?.games ?? [];
    if (tab === "all") return [...all].reverse();
    const state = tab === "upcoming" ? "pre" : tab === "live" ? "in" : "post";
    return all.filter((g) => g.status.state === state);
  }, [board, tab]);

  if (board?.disabled) {
    return <SportDisabled league={copy.league} label={copy.label} boardPath={copy.path} />;
  }

  const failed = board?.refresh.status === "failed";

  return (
    <div>
      <p className="label">{copy.league}</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">{copy.label}</h1>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">{copy.blurb}</p>
        </div>
        <button type="button" className="btn btn-ghost text-[12px]" onClick={() => void load(true)} disabled={loading} aria-label={`Refresh ${copy.league}`}>
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <p className="mt-2 text-[11.5px] text-[var(--faint)]">
        {board?.seasonPhase ? `${board.seasonPhase.replace(/-/g, " ")}${board.season ? ` ${board.season}` : ""} · ` : ""}
        {board ? `${new Date(board.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST · ` : ""}
        Free verified feed: {failed ? "refresh failed" : board?.refresh.status === "partial" ? "partial data" : "live"}
      </p>

      {error ? (
        <div className="mt-4 rounded-[4px] border border-[var(--amber)]/40 bg-[var(--amber)]/10 px-4 py-3 text-[12.5px] text-[var(--amber)]" role="alert">
          {error}{" "}
          <button type="button" className="underline" onClick={() => void load(true)}>
            Try again
          </button>
        </div>
      ) : null}

      {board && board.topPicks.length > 0 ? (
        <section className="mt-5" aria-label="Best bets">
          <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Best bets right now</h2>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {board.topPicks.slice(0, 6).map((p) => (
              <div key={p.id} className="card-soft p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--heading)]">{p.selection}</span>
                  <span className="pill pill-green">{p.confidence}% confidence</span>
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
        </section>
      ) : board ? (
        <p className="mt-5 card-soft p-4 text-[12.5px] text-[var(--muted)]">
          No actionable picks right now: a pick needs a verified bookmaker price and a model edge over the no-vig market. Model projections are still
          shown on each fixture below.
        </p>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-1.5" role="tablist" aria-label={`${copy.league} fixtures`}>
        {(
          [
            ["upcoming", "Upcoming"],
            ["live", "Live"],
            ["finished", "Finished"],
            ["all", "All"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`pill ${tab === key ? "pill-green" : "pill-neutral"} cursor-pointer !px-3 !py-1.5 text-[12px]`}
          >
            {label} {counts[key]}
          </button>
        ))}
      </div>

      {!board && !error ? <div className="card mt-4 p-6 text-[13px] text-[var(--muted)]">Loading {copy.league} fixtures…</div> : null}

      {board && games.length === 0 ? (
        <div className="card mt-4 p-6">
          <p className="text-[14px] font-semibold text-[var(--heading)]">No {copy.league} games in this view right now</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">
            {board.games.length === 0
              ? "The free verified feed has no fixtures on its current slate (this is normal around an off day, an off-season or between tournament rounds). Nothing is invented to fill the space."
              : "Try another tab, or check the All tab for the full feed."}
          </p>
        </div>
      ) : null}

      <div className="mt-4 grid gap-2.5">
        {games.map((g) => (
          <GameCard key={g.id} game={g} />
        ))}
      </div>

      {board ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          <div className="card-soft p-4">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">How this model works</h2>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[12px] leading-relaxed text-[var(--muted)]">
              {board.methods.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
          <div className="card-soft p-4">
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Data notes</h2>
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
