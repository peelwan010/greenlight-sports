"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { RefreshCw, ChevronDown, ChevronUp, Radio, ShieldCheck, AlertTriangle } from "lucide-react";
import type { LiveBoard, LiveBasketballGame, LiveFootballMatch, LiveMlbGame, LiveTennisMatch } from "@/lib/live";
import type { PlayerProjection } from "@/lib/live-player-projections";
import { formatTimeIST } from "@/lib/format";
import { fetchBoard, isStaleBoard } from "@/lib/fetch-board";
import { pollEspnLive } from "@/lib/live-direct";
import type { LiveDiscovery } from "@/lib/live-discovery";
import { liveCheckFailed, liveStatusLabel, resolveLiveView } from "@/lib/live-view";
import StaleBanner from "@/components/StaleBanner";
import BoardPending from "./BoardPending";

const LIVE_POLL_MS = 60_000;
const DIRECT_POLL_MS = 12_000;
const DISCOVERY_POLL_MS = 15_000;
const LIVE_MEMO_MS = 0;

type SportFilter = "all" | "football" | "basketball" | "mlb" | "tennis";

function pctStr(x: number, d = 0): string {
  return `${(x * 100).toFixed(d)}%`;
}

function fair(x: number): string {
  return x > 1.01 ? x.toFixed(2) : "—";
}

function Pill({ tone, children }: { tone: "live" | "green" | "blue" | "amber" | "red" | "neutral"; children: React.ReactNode }) {
  const cls =
    tone === "live"
      ? "border-[var(--live)]/45 bg-[var(--live)]/12 text-[var(--red)]"
      : tone === "green"
        ? "border-[var(--accent)]/40 bg-[var(--accent)]/12 text-[var(--accent)]"
        : tone === "blue"
          ? "border-[var(--blue)]/35 bg-[var(--blue)]/10 text-[var(--blue)]"
          : tone === "amber"
            ? "border-[var(--amber)]/35 bg-[var(--amber)]/10 text-[var(--amber)]"
            : tone === "red"
              ? "border-[var(--red)]/35 bg-[var(--red)]/10 text-[var(--red)]"
              : "border-white/10 bg-white/[0.05] text-[var(--ink)]";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[10.5px] font-semibold tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

function ConfidencePill({ c }: { c: "high" | "medium" | "low" }) {
  return (
    <Pill tone={c === "high" ? "green" : c === "medium" ? "blue" : "neutral"}>
      {c === "high" ? "High confidence" : c === "medium" ? "Medium confidence" : "Low confidence"}
    </Pill>
  );
}

function MomentumBar({ home, away, label, score }: { home: number; away: number; label: string; score: number }) {
  const hp = Math.max(0, Math.min(1, home)) * 100;
  return (
    <div>
      <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
        <span>Momentum</span>
        <span className="mono text-[var(--ink)]">{label}</span>
      </div>
      <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-white/[0.06]" role="img" aria-label={`Momentum ${label}`}>
        <div style={{ width: `${hp}%` }} className="h-full bg-[var(--accent)] transition-[width] duration-500" />
        <div style={{ width: `${100 - hp}%` }} className="h-full bg-[var(--blue)] transition-[width] duration-500" />
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-[var(--faint)]">
        <span>Home {pctStr(home)}</span>
        <span className="mono">{score >= 0 ? "+" : ""}{score.toFixed(0)}</span>
        <span>Away {pctStr(away)}</span>
      </div>
    </div>
  );
}

function Sparkline({ points }: { points: { p: number }[] }) {
  if (points.length < 2) return <p className="text-[10.5px] text-[var(--faint)]">Trend builds as live odds refresh (every 12s while visible).</p>;
  const w = 160;
  const h = 34;
  const step = w / Math.max(1, points.length - 1);
  const d = points
    .map((pt, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(h - Math.max(0, Math.min(1, pt.p)) * h).toFixed(1)}`)
    .join(" ");
  const last = points[points.length - 1].p;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-9 w-full" role="img" aria-label={`Home win probability trend, now ${pctStr(last)}`}>
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function StatRow({
  label,
  home,
  away,
  fmt = (v: number) => String(v),
}: {
  label: string;
  home: number;
  away: number;
  fmt?: (v: number) => string;
}) {
  const total = Math.abs(home) + Math.abs(away);
  const hp = total > 0 ? (Math.abs(home) / total) * 100 : 50;
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 py-1 text-[11.5px]">
      <span className="mono text-right text-[var(--ink)]">{fmt(home)}</span>
      <span className="min-w-[86px] text-center text-[10.5px] uppercase tracking-wide text-[var(--faint)]">{label}</span>
      <span className="mono text-left text-[var(--ink)]">{fmt(away)}</span>
      <div className="col-span-3 flex h-1 overflow-hidden rounded-full bg-white/[0.05]" aria-hidden="true">
        <div style={{ width: `${hp}%` }} className="h-full bg-[var(--accent)]/80" />
        <div style={{ width: `${100 - hp}%` }} className="h-full bg-[var(--blue)]/80" />
      </div>
    </div>
  );
}

function EventIcon({ type }: { type: string }) {
  if (type === "goal" || type === "penalty") return <span aria-hidden="true">⚽</span>;
  if (type === "own_goal") return <span aria-hidden="true">🥅</span>;
  if (type === "red") return <span className="inline-block h-2.5 w-2 rounded-[1px] bg-[var(--live)]" aria-hidden="true" />;
  if (type === "yellow") return <span className="inline-block h-2.5 w-2 rounded-[1px] bg-[var(--amber)]" aria-hidden="true" />;
  if (type === "sub") return <span aria-hidden="true">⇄</span>;
  return <span aria-hidden="true">•</span>;
}

function ScoreHeader({
  home,
  away,
  clockLabel,
  progress,
  startLabel,
  endLabel,
  league,
  sources,
  updatedAt,
}: {
  home: { name: string; short: string; abbr: string; score: number };
  away: { name: string; short: string; abbr: string; score: number };
  clockLabel: string;
  progress: number;
  startLabel: string;
  endLabel: string;
  league: string;
  sources: string[];
  updatedAt: string;
}) {
  const total = home.score + away.score;
  const homeShare = total > 0 ? home.score / total : 0.5;
  const p = Math.max(0, Math.min(1, progress)) * 100;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Pill tone="live">
            <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-hidden="true" />
            LIVE
          </Pill>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">{league}</span>
        </div>
        <span className="mono text-[11px] text-[var(--faint)]">{clockLabel}</span>
      </div>
      <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4">
        <div className="min-w-0 text-right">
          <div className="truncate text-[14px] font-bold text-[var(--heading)] sm:text-[16px]">{home.short}</div>
          <div className="text-[10.5px] text-[var(--faint)]">{home.abbr}</div>
        </div>
        <div className="mono text-center text-[26px] font-extrabold leading-none tracking-tight text-[var(--heading)] sm:text-[32px]">
          {home.score}<span className="mx-1.5 text-[var(--faint)]">–</span>{away.score}
        </div>
        <div className="min-w-0 text-left">
          <div className="truncate text-[14px] font-bold text-[var(--heading)] sm:text-[16px]">{away.short}</div>
          <div className="text-[10.5px] text-[var(--faint)]">{away.abbr}</div>
        </div>
      </div>
      <div className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]" role="img" aria-label={`Score share: ${home.short} ${home.score}, ${away.short} ${away.score}`}>
        <div style={{ width: `${homeShare * 100}%` }} className="h-full bg-[var(--accent)] transition-[width] duration-500" />
        <div style={{ width: `${(1 - homeShare) * 100}%` }} className="h-full bg-[var(--blue)] transition-[width] duration-500" />
      </div>
      <div className="mt-2 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
        <div style={{ width: `${p}%` }} className="h-full bg-[var(--live)]/80 transition-[width] duration-500" />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] uppercase tracking-wider text-[var(--faint)]">
        <span>{startLabel}</span>
        <span className="mono normal-case text-[var(--faint)]">
          {sources.join(" + ")} · {formatTimeIST(updatedAt)}
        </span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}

function FootballCard({ m, history }: { m: LiveFootballMatch; history: { p: number }[] }) {
  const p = m.prediction;
  const [showAllEvents, setShowAllEvents] = useState(false);
  const events = showAllEvents ? m.events : m.events.slice(-6);
  const hs = m.homeStats;
  const as = m.awayStats;
  const hasStats = Object.keys(hs).length > 0 && Object.keys(as).length > 0;
  const delta = m.homeProb - m.preHome;
  return (
    <article className="card overflow-hidden p-4 sm:p-5">
      <ScoreHeader
        home={m.home}
        away={m.away}
        clockLabel={`${m.clock || `${Math.round(m.minute)}'`} · ${m.leagueName}`}
        progress={m.progress}
        startLabel="0'"
        endLabel="90'"
        league={m.leagueShort}
        sources={m.meta.sources}
        updatedAt={m.meta.updatedAt}
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.05fr_1fr]">
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            {[
              { k: "home", label: m.home.short, prob: m.homeProb, pre: m.preHome, odds: p.fairHome, tone: "text-[var(--accent)]" },
              { k: "draw", label: "Draw", prob: m.drawProb, pre: m.preDraw, odds: p.fairDraw, tone: "text-[var(--ink)]" },
              { k: "away", label: m.away.short, prob: m.awayProb, pre: m.preAway, odds: p.fairAway, tone: "text-[var(--blue)]" },
            ].map((x) => (
              <div key={x.k} className="card-soft p-2.5">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[var(--faint)]">{x.label}</div>
                <div className={`mono mt-1 text-[22px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--faint)]">
                  <span>our odds {fair(x.odds)}</span>
                  <span className={x.prob - x.pre >= 0 ? "text-[var(--accent)]" : "text-[var(--red)]"}>
                    {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Live win chance</span>
              <ConfidencePill c={p.confidence} />
            </div>
            <Sparkline points={history} />
            <div className="mt-1 text-[10.5px] text-[var(--faint)]">
              Pre-match home {pctStr(m.preHome)} → now {pctStr(m.homeProb)} ({delta >= 0 ? "+" : ""}{(delta * 100).toFixed(0)}pp)
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Next goal</div>
              <div className="mt-1 flex justify-between text-[11.5px]">
                <span className="text-[var(--accent)]">{m.home.abbr} {pctStr(p.nextGoal.home)}</span>
                <span className="text-[var(--blue)]">{m.away.abbr} {pctStr(p.nextGoal.away)}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--faint)]">No more goals {pctStr(p.nextGoal.none)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Another goal</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{pctStr(p.anotherGoal)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">BTTS {pctStr(p.btts)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Expected final</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">
                {p.expectedHome.toFixed(1)}–{p.expectedAway.toFixed(1)}
              </div>
              <div className="text-[10.5px] text-[var(--faint)]">Total {p.expectedTotal.toFixed(2)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Over 2.5</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{pctStr(p.over.find((o) => o.line === 2.5)?.prob ?? 0)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">Over 3.5 {pctStr(p.over.find((o) => o.line === 3.5)?.prob ?? 0)}</div>
            </div>
            <div className="card-soft col-span-2 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Most likely scorelines</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {p.scorelines.slice(0, 4).map((s) => (
                  <span key={`${s.home}-${s.away}`} className="rounded-[4px] border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-[var(--ink)]">
                    <span className="mono font-semibold">{s.home}–{s.away}</span> <span className="text-[var(--faint)]">{pctStr(s.prob)}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card-soft p-3">
            <MomentumBar home={p.momentum.home} away={p.momentum.away} label={p.momentum.label} score={p.momentum.score} />
            <div className="mt-3 grid grid-cols-2 gap-x-4">
              {hasStats ? (
                <>
                  <StatRow label="Possession" home={hs.possessionPct ?? 0} away={as.possessionPct ?? 0} fmt={(v) => `${v.toFixed(0)}%`} />
                  <StatRow label="Shots" home={hs.totalShots ?? 0} away={as.totalShots ?? 0} />
                  <StatRow label="On target" home={hs.shotsOnTarget ?? 0} away={as.shotsOnTarget ?? 0} />
                  <StatRow label="Corners" home={hs.wonCorners ?? 0} away={as.wonCorners ?? 0} />
                  <StatRow label="Yellow" home={hs.yellowCards ?? 0} away={as.yellowCards ?? 0} />
                  <StatRow label="Red" home={m.redHome} away={m.redAway} />
                </>
              ) : (
                <p className="col-span-2 text-[11px] text-[var(--faint)]">Team stats unavailable from current provider; model uses score, clock, events and pre-match strength.</p>
              )}
            </div>
            {p.xgProxy.available && (
              <div className="mt-2 rounded-[4px] border border-white/[0.07] bg-black/20 px-2 py-1.5 text-[10.5px] text-[var(--faint)]">
                Shot-quality proxy: <span className="mono text-[var(--ink)]">{p.xgProxy.home.toFixed(2)} – {p.xgProxy.away.toFixed(2)}</span> (from shots on target, off-target shots and corners; provider does not publish xG)
              </div>
            )}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Key events</span>
              {m.events.length > 6 && (
                <button type="button" onClick={() => setShowAllEvents((v) => !v)} className="inline-flex items-center gap-1 text-[10.5px] text-[var(--accent)] hover:text-[var(--heading)]">
                  {showAllEvents ? "Show recent" : `All ${m.events.length}`}
                  {showAllEvents ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
            {m.events.length === 0 ? (
              <p className="mt-2 text-[11px] text-[var(--faint)]">No key events yet.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {events.map((ev, i) => (
                  <li key={`${ev.minute}-${ev.type}-${i}`} className="flex items-start gap-2 text-[11px] leading-snug text-[var(--ink)]">
                    <span className="mono w-8 shrink-0 text-right text-[var(--faint)]">{Math.round(ev.minute)}{"'"}</span>
                    <span className="mt-0.5 shrink-0"><EventIcon type={ev.type} /></span>
                    <span className="line-clamp-2">{ev.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <details className="mt-3 rounded-[4px] border border-white/[0.07] bg-black/15 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          Why the model says this · data coverage {pctStr(m.meta.completeness)} · {m.meta.conflicts.length ? `${m.meta.conflicts.length} sources disagree` : "sources agree"}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
          {p.drivers.map((d, i) => (
            <li key={i}>• {d}</li>
          ))}
          {m.meta.conflicts.map((c, i) => (
            <li key={`c-${i}`} className="text-[var(--amber)]">• Conflict resolved: {c}</li>
          ))}
        </ul>
        <p className="mt-2 text-[10.5px] text-[var(--faint)]">{m.note}</p>
      </details>
    </article>
  );
}

function PropCell({ label, proj, line, over, interval, floor, ceiling, source, fairLine, buyTarget, quoteAgeSec, overOdds, underOdds }: {
  label: string; proj: number; line: number; over: number; interval: [number, number];
  floor: number; ceiling: number; source?: "bookmaker" | "model" | "live_book" | "buy_target" | "skip"; fairLine?: number;
  buyTarget?: string | null; quoteAgeSec?: number | null; overOdds?: number | null; underOdds?: number | null;
}) {
  const strong = over >= 0.65 || over <= 0.35;
  const isBook = source === "bookmaker" || source === "live_book";
  const isLiveBook = source === "live_book";
  const isBuyTarget = source === "buy_target";
  const isSkip = source === "skip";
  return (
    <div className="rounded-[4px] border border-white/[0.07] bg-black/20 p-2">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-[var(--faint)]">
        <span>{label}</span>
        <span className="text-[var(--faint)]">80%: {interval[0].toFixed(0)}–{interval[1].toFixed(0)}</span>
      </div>
      <div className="mono mt-1 text-[18px] font-extrabold leading-none text-[var(--heading)]">{proj.toFixed(1)}</div>
      <div className="mt-1 text-[10px] text-[var(--faint)]">
        Min <span className="mono text-[var(--ink)]">{floor.toFixed(0)}</span> · Max <span className="mono text-[var(--ink)]">{ceiling.toFixed(0)}</span>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-1 text-[10.5px]">
        <span className={isLiveBook || source === "bookmaker" ? "text-[var(--accent)]" : isBuyTarget ? "text-[var(--amber)]" : "text-[var(--muted)]"}>
          {isLiveBook
            ? `Live line ${line}`
            : isBuyTarget
              ? `Watch ${line}`
              : isSkip
                ? "No live line · skip"
                : `${source === "bookmaker" ? "Book" : "Fair"} line ${line}`}
          {isBook && fairLine !== undefined ? ` · fair ${fairLine}` : ""}
          {isLiveBook && quoteAgeSec != null ? ` · ${Math.max(0, Math.round(quoteAgeSec))}s old` : ""}
        </span>
        {!isSkip && (
          <span className={over >= 0.5 ? (strong ? "font-semibold text-[var(--accent)]" : "text-[var(--ink)]") : strong ? "font-semibold text-[var(--red)]" : "text-[var(--ink)]"}>
            O {pctStr(over)} · U {pctStr(1 - over)}
          </span>
        )}
      </div>
      {isBuyTarget && buyTarget && <div className="mt-1 text-[10px] leading-snug text-[var(--amber)]">{buyTarget}</div>}
      {isLiveBook && overOdds != null && underOdds != null && (
        <div className="mt-1 text-[10px] text-[var(--muted)]">Book odds: O {overOdds.toFixed(2)} · U {underOdds.toFixed(2)}</div>
      )}
      {isSkip && (
        <div className="mt-1 text-[10px] leading-snug text-[var(--faint)]">No live book line and the model edge is inside its uncertainty — no 50/50 invented line.</div>
      )}
    </div>
  );
}

function PlayerRow({ pl }: { pl: PlayerProjection }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] p-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-bold text-[var(--heading)]">{pl.name}</span>
            <span className="rounded-[4px] bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">{pl.teamAbbr}</span>
            {pl.starter ? <Pill tone="green">STARTER</Pill> : <Pill tone="neutral">BENCH</Pill>}
            {pl.position && <span className="text-[10px] text-[var(--faint)]">{pl.position}</span>}
            <ConfidencePill c={pl.confidence} />
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--faint)]">
            Current <span className="mono text-[var(--ink)]">{pl.current.pts}/{pl.current.reb}/{pl.current.ast}</span> · PRA <span className="mono text-[var(--ink)]">{pl.current.pra}</span> · Min <span className="mono text-[var(--ink)]">{pl.current.min.toFixed(0)} → {pl.projectedMinutes.final.toFixed(1)}</span>
            {pl.current.pf >= 4 && <span className="ml-1 text-[var(--amber)]">· {pl.current.pf} PF</span>}
          </div>
        </div>
        <button type="button" onClick={() => setOpen((v) => !v)} className="btn btn-ghost !px-2 !py-1 text-[10.5px]" aria-expanded={open}>
          {open ? "Hide why" : "Why"}
        </button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <PropCell label="Points" proj={pl.projection.pts} line={pl.lines.pts.line} over={pl.lines.pts.over} interval={pl.interval80.pts} floor={pl.floor.pts} ceiling={pl.ceiling.pts} source={pl.lines.pts.source} fairLine={pl.lines.pts.fairLine} buyTarget={pl.lines.pts.buyTarget} quoteAgeSec={pl.lines.pts.quoteAgeSec} overOdds={pl.lines.pts.overOdds} underOdds={pl.lines.pts.underOdds} />
        <PropCell label="Rebounds" proj={pl.projection.reb} line={pl.lines.reb.line} over={pl.lines.reb.over} interval={pl.interval80.reb} floor={pl.floor.reb} ceiling={pl.ceiling.reb} source={pl.lines.reb.source} fairLine={pl.lines.reb.fairLine} buyTarget={pl.lines.reb.buyTarget} quoteAgeSec={pl.lines.reb.quoteAgeSec} overOdds={pl.lines.reb.overOdds} underOdds={pl.lines.reb.underOdds} />
        <PropCell label="Assists" proj={pl.projection.ast} line={pl.lines.ast.line} over={pl.lines.ast.over} interval={pl.interval80.ast} floor={pl.floor.ast} ceiling={pl.ceiling.ast} source={pl.lines.ast.source} fairLine={pl.lines.ast.fairLine} buyTarget={pl.lines.ast.buyTarget} quoteAgeSec={pl.lines.ast.quoteAgeSec} overOdds={pl.lines.ast.overOdds} underOdds={pl.lines.ast.underOdds} />
        <PropCell label="Pts+Reb+Ast" proj={pl.projection.pra} line={pl.lines.pra.line} over={pl.lines.pra.over} interval={pl.interval80.pra} floor={pl.floor.pra} ceiling={pl.ceiling.pra} source={pl.lines.pra.source} fairLine={pl.lines.pra.fairLine} buyTarget={pl.lines.pra.buyTarget} quoteAgeSec={pl.lines.pra.quoteAgeSec} overOdds={pl.lines.pra.overOdds} underOdds={pl.lines.pra.underOdds} />
      </div>
      {open && (
        <ul className="mt-2 space-y-1 rounded-[4px] border border-white/[0.06] bg-black/20 p-2 text-[10.5px] leading-relaxed text-[var(--muted)]">
          {[...(pl.gameFlow ?? []), ...pl.adjustments].map((a, i) => (
            <li key={i}>• {a}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

function BasketballCard({ g, history }: { g: LiveBasketballGame; history: { p: number }[] }) {
  const p = g.prediction;
  const [showAll, setShowAll] = useState(false);
  const [playersOpen, setPlayersOpen] = useState(true);
  const players = showAll ? g.players : g.players.slice(0, 5);
  const hs = g.homeStats;
  const as = g.awayStats;
  const hasStats = Object.keys(hs).length > 0 && Object.keys(as).length > 0;
  const delta = g.homeProb - g.preHome;
  const bins = p.marginBins;
  return (
    <article className="card overflow-hidden p-4 sm:p-5">
      <ScoreHeader
        home={g.home}
        away={g.away}
        clockLabel={`Q${g.period <= 4 ? g.period : `OT${g.period - 4}`} ${g.clock || p.periodProjection.label} · ${g.leagueName}`}
        progress={g.progress}
        startLabel="Tip"
        endLabel="Final"
        league={g.leagueShort}
        sources={g.meta.sources}
        updatedAt={g.meta.updatedAt}
      />

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.05fr_1fr]">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {[
              { label: g.home.short, prob: g.homeProb, pre: g.preHome, tone: "text-[var(--accent)]" },
              { label: g.away.short, prob: g.awayProb, pre: g.preAway, tone: "text-[var(--blue)]" },
            ].map((x) => (
              <div key={x.label} className="card-soft p-3">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[var(--faint)]">{x.label} win</div>
                <div className={`mono mt-1 text-[26px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className={`mt-1.5 text-[10.5px] ${x.prob - x.pre >= 0 ? "text-[var(--accent)]" : "text-[var(--red)]"}`}>
                  {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp vs pre {pctStr(x.pre)}
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Live win chance</span>
              <ConfidencePill c={p.confidence} />
            </div>
            <Sparkline points={history} />
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-[var(--faint)]">
              <span>Projected <span className="mono text-[var(--ink)]">{p.projectedHome.toFixed(1)}–{p.projectedAway.toFixed(1)}</span></span>
              <span>Total <span className="mono text-[var(--ink)]">{p.projectedTotal.toFixed(1)}</span></span>
              <span>Margin <span className="mono text-[var(--ink)]">{p.projectedMargin >= 0 ? "+" : ""}{p.projectedMargin.toFixed(1)}</span></span>
              <span>OT <span className="mono text-[var(--ink)]">{pctStr(p.overtimeProb)}</span></span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Next score</div>
              <div className="mt-1 flex justify-between text-[11.5px]">
                <span className="text-[var(--accent)]">{g.home.abbr} {pctStr(p.nextScore.home)}</span>
                <span className="text-[var(--blue)]">{g.away.abbr} {pctStr(p.nextScore.away)}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-[var(--faint)]">Avg {p.nextScore.expectedPoints.toFixed(1)} pts · 3PT share {pctStr(p.nextScore.threeShare)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Rest of {p.periodProjection.label}</div>
              <div className="mono mt-1 text-[15px] font-bold text-[var(--heading)]">
                +{p.periodProjection.homePoints.toFixed(1)} / +{p.periodProjection.awayPoints.toFixed(1)}
              </div>
              <div className="text-[10.5px] text-[var(--faint)]">Expected points, {Math.floor(p.periodProjection.secondsLeft / 60)}:{String(p.periodProjection.secondsLeft % 60).padStart(2, "0")} left</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Things to watch</div>
              <div className="mt-1 text-[11.5px] text-[var(--ink)]">Blowout {pctStr(p.blowoutProb)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">
                {p.comeback.team ? `${p.comeback.team === "home" ? g.home.abbr : g.away.abbr} comeback ${pctStr(p.comeback.prob)}` : "Tied game"}
              </div>
            </div>
            <div className="card-soft col-span-2 p-2.5 sm:col-span-3">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Final margin distribution</div>
              <div className="mt-2 space-y-1">
                {[
                  { label: `${g.home.abbr} 16+`, v: bins.home16 },
                  { label: `${g.home.abbr} 11–15`, v: bins.home11_15 },
                  { label: `${g.home.abbr} 6–10`, v: bins.home6_10 },
                  { label: `${g.home.abbr} 1–5`, v: bins.home1_5 },
                  { label: "OT", v: bins.ot },
                  { label: `${g.away.abbr} 1–5`, v: bins.away1_5 },
                  { label: `${g.away.abbr} 6–10`, v: bins.away6_10 },
                  { label: `${g.away.abbr} 11–15`, v: bins.away11_15 },
                  { label: `${g.away.abbr} 16+`, v: bins.away16 },
                ].map((b) => (
                  <div key={b.label} className="grid grid-cols-[74px_1fr_42px] items-center gap-2 text-[10.5px]">
                    <span className="truncate text-[var(--muted)]">{b.label}</span>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
                      <div style={{ width: `${Math.max(0, Math.min(1, b.v)) * 100}%` }} className={`h-full ${b.label.startsWith(g.home.abbr) ? "bg-[var(--accent)]/80" : b.label === "OT" ? "bg-[var(--amber)]/80" : "bg-[var(--blue)]/80"}`} />
                    </div>
                    <span className="mono text-right text-[var(--ink)]">{pctStr(b.v)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card-soft p-3">
            <MomentumBar home={p.momentum.home} away={p.momentum.away} label={p.momentum.label} score={p.momentum.score} />
            <p className="mt-1.5 text-[10.5px] text-[var(--faint)]">{p.momentum.runText}</p>
            {hasStats ? (
              <div className="mt-3 grid grid-cols-1 gap-x-5 gap-y-1 sm:grid-cols-2">
                <StatRow label="FG%" home={p.efficiency.homeFgPct * 100} away={p.efficiency.awayFgPct * 100} fmt={(v) => `${v.toFixed(1)}%`} />
                <StatRow label="3P%" home={p.efficiency.home3Pct * 100} away={p.efficiency.away3Pct * 100} fmt={(v) => `${v.toFixed(1)}%`} />
                <StatRow label="Points per play" home={p.efficiency.homePpp} away={p.efficiency.awayPpp} fmt={(v) => v.toFixed(2)} />
                <StatRow label="REB" home={hs.totalRebounds ?? 0} away={as.totalRebounds ?? 0} />
                <StatRow label="AST" home={hs.assists ?? 0} away={as.assists ?? 0} />
                <StatRow label="TO" home={hs.turnovers ?? 0} away={as.turnovers ?? 0} />
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-[var(--faint)]">Team stats unavailable from current provider; model uses score, period, clock, plays and pre-match strength.</p>
            )}
            {hasStats && (
              <div className="mt-3 grid grid-cols-2 gap-2 text-[10.5px] text-[var(--faint)]">
                <span>Pace: <span className="mono text-[var(--ink)]">{p.pace.home.toFixed(0)} vs {p.pace.away.toFixed(0)} /48</span></span>
                <span>Possessions: <span className="mono text-[var(--ink)]">{p.pace.possessionsHome.toFixed(0)}–{p.pace.possessionsAway.toFixed(0)}</span></span>
              </div>
            )}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Player projections</span>
              {g.players.length > 0 && (
                <button type="button" onClick={() => setPlayersOpen((v) => !v)} className="inline-flex items-center gap-1 text-[10.5px] text-[var(--accent)] hover:text-[var(--heading)]" aria-expanded={playersOpen}>
                  {playersOpen ? "Collapse" : `Show ${g.players.length}`}
                  {playersOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
            {!g.meta.hasBoxscore || g.players.length === 0 ? (
              <p className="mt-2 text-[11px] text-[var(--faint)]">Live player box score not available from current provider; projections need ESPN box-score data.</p>
            ) : playersOpen ? (
              <>
                <p className="mt-1 text-[10.5px] text-[var(--faint)]">
                  Expected minutes account for foul trouble, the score gap, which teammates are available and live performance blended with season averages. Over/under shows the chance the final total goes over the listed line.
                </p>
                <ul className="mt-2 space-y-2">
                  {players.map((pl) => (
                    <PlayerRow key={pl.id} pl={pl} />
                  ))}
                </ul>
                {g.players.length > 5 && (
                  <button type="button" onClick={() => setShowAll((v) => !v)} className="btn btn-ghost mt-2 w-full !py-1.5 text-[11px]">
                    {showAll ? "Show top 5" : `Show all ${g.players.length} projected players`}
                  </button>
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>

      <details className="mt-3 rounded-[4px] border border-white/[0.07] bg-black/15 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          Why the model says this · data coverage {pctStr(g.meta.completeness)} · {g.meta.conflicts.length ? `${g.meta.conflicts.length} sources disagree` : "sources agree"}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
          {p.drivers.map((d, i) => (
            <li key={i}>• {d}</li>
          ))}
          {g.meta.conflicts.map((c, i) => (
            <li key={`c-${i}`} className="text-[var(--amber)]">• Conflict resolved: {c}</li>
          ))}
        </ul>
        <p className="mt-2 text-[10.5px] text-[var(--faint)]">{g.note}</p>
      </details>
    </article>
  );
}

function MlbCard({ m, history }: { m: LiveMlbGame; history: { p: number }[] }) {
  const s = m.situation;
  const bases = [s.bases.first ? "1B" : "", s.bases.second ? "2B" : "", s.bases.third ? "3B" : ""].filter(Boolean);
  const delta = m.homeProb - m.preHome;
  const hasStats = Object.keys(m.homeStats).length > 0 && Object.keys(m.awayStats).length > 0;
  const hitters = m.players.filter((p) => p.statLine && !/\bIP\b/.test(p.statLine));
  const pitchers = m.players.filter((p) => p.statLine && /\bIP\b/.test(p.statLine));
  const plays = m.plays.slice(-6).reverse();
  const halfLabel = `${s.half === "top" ? "Top" : "Bot"} ${m.period}`;
  const hs = m.homeStats;
  const as = m.awayStats;
  return (
    <article className="card overflow-hidden p-4 sm:p-5">
      <ScoreHeader
        home={m.home}
        away={m.away}
        clockLabel={`${m.clock || halfLabel} · ${m.leagueName}`}
        progress={m.progress}
        startLabel="1st"
        endLabel="9th"
        league={m.leagueShort}
        sources={m.meta.sources}
        updatedAt={m.meta.updatedAt}
      />
      <div className="mt-4 grid gap-4 lg:grid-cols-[1.05fr_1fr]">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {[
              { k: "home", label: m.home.short, prob: m.homeProb, pre: m.preHome, tone: "text-[var(--accent)]" },
              { k: "away", label: m.away.short, prob: m.awayProb, pre: m.preAway, tone: "text-[var(--blue)]" },
            ].map((x) => (
              <div key={x.k} className="card-soft p-2.5">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[var(--faint)]">{x.label}</div>
                <div className={`mono mt-1 text-[22px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--faint)]">
                  <span>pre-match {pctStr(x.pre)}</span>
                  <span className={x.prob - x.pre >= 0 ? "text-[var(--accent)]" : "text-[var(--red)]"}>
                    {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Live win chance</span>
              <Pill tone="blue">In-play model</Pill>
            </div>
            <Sparkline points={history} />
            <div className="mt-1 text-[10.5px] text-[var(--faint)]">
              Pre-match {m.home.short} {pctStr(m.preHome)} → now {pctStr(m.homeProb)} ({delta >= 0 ? "+" : ""}{(delta * 100).toFixed(0)}pp)
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">At the plate</div>
              <div className="mono mt-1 text-[13px] font-bold text-[var(--heading)]">{halfLabel} · {s.outs} out{s.outs === 1 ? "" : "s"}</div>
              <div className="mt-0.5 text-[10.5px] text-[var(--faint)]">Bases: {bases.length ? bases.join(", ") : "empty"} · count {s.balls}-{s.strikes}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Scores this half</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{pctStr(m.prediction.scoreThisHalfProb)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">from {s.outs} out{s.outs === 1 ? "" : "s"} and this base state</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Projected final</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{m.projectedHome.toFixed(1)}–{m.projectedAway.toFixed(1)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">Total {m.projectedTotal.toFixed(2)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Leverage per run</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">±{(m.prediction.leverage * 100).toFixed(1)}pp</div>
              <div className="text-[10.5px] text-[var(--faint)]">win-prob swing of the next run</div>
            </div>
            <div className="card-soft col-span-2 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">If the next run scores</div>
              <div className="mt-1 flex flex-wrap justify-between gap-2 text-[11.5px]">
                <span className="text-[var(--accent)]">{m.home.abbr} {pctStr(m.prediction.winProbIfHomeScoresNext)}</span>
                <span className="text-[var(--blue)]">{m.away.abbr} {pctStr(m.prediction.winProbIfAwayScoresNext)}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card-soft p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Team stats</div>
            <div className="mt-2 grid grid-cols-2 gap-x-4">
              {hasStats ? (
                <>
                  <StatRow label="Hits" home={hs.hits ?? 0} away={as.hits ?? 0} />
                  <StatRow label="Home runs" home={hs.homeRuns ?? 0} away={as.homeRuns ?? 0} />
                  <StatRow label="Walks" home={hs.baseOnBalls ?? 0} away={as.baseOnBalls ?? 0} />
                  <StatRow label="Strikeouts" home={hs.strikeOuts ?? 0} away={as.strikeOuts ?? 0} />
                  <StatRow label="Errors" home={hs.errors ?? 0} away={as.errors ?? 0} />
                </>
              ) : (
                <p className="col-span-2 text-[11px] text-[var(--faint)]">Team stats unavailable from current feed; the model uses score, inning, outs, base state and pre-match run ratings.</p>
              )}
            </div>
          </div>

          <div className="card-soft p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Play by play</div>
            {plays.length === 0 ? (
              <p className="mt-2 text-[11px] text-[var(--faint)]">No plays yet.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {plays.map((ev, i) => (
                  <li key={`${ev.period}-${i}`} className={`flex items-start gap-2 text-[11px] leading-snug ${ev.scoring ? "text-[var(--heading)]" : "text-[var(--ink)]"}`}>
                    <span className="mono w-6 shrink-0 text-right text-[var(--faint)]">{ev.period}</span>
                    <span className="line-clamp-2">{ev.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {(hitters.length > 0 || pitchers.length > 0) && (
            <details className="card-soft p-3">
              <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Box score</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {[
                  { side: "home" as const, label: m.home.short },
                  { side: "away" as const, label: m.away.short },
                ].map((group) => {
                  const rows = m.players.filter((pl) => pl.side === group.side && pl.statLine);
                  return (
                    <div key={group.side}>
                      <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{group.label}</div>
                      <ul className="mt-1 space-y-0.5">
                        {rows.slice(0, 14).map((pl) => (
                          <li key={pl.id} className="flex items-baseline justify-between gap-2 text-[11px]">
                            <span className="truncate text-[var(--ink)]">{pl.name}</span>
                            <span className="mono shrink-0 text-[var(--muted)]">{pl.statLine}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </details>
          )}
        </div>
      </div>

      <details className="mt-3 rounded-[4px] border border-white/[0.07] bg-black/15 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          Why the model says this · data coverage {pctStr(m.meta.completeness)}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
          {[m.note, ...m.prediction.drivers].map((line, i) => (
            <li key={i}>• {line}</li>
          ))}
        </ul>
      </details>
    </article>
  );
}

function TennisCard({ m, history }: { m: LiveTennisMatch; history: { p: number }[] }) {
  const p = m.prediction;
  const delta = m.homeProb - m.preHome;
  const setIndex = m.home.score + m.away.score + 1;
  const scoreChips = [...m.sets.map((s) => `${s.a}-${s.b}`), `${m.gamesA}-${m.gamesB}`];
  const hasPoints = m.pointsA != null && m.pointsB != null;
  return (
    <article className="card overflow-hidden p-4 sm:p-5">
      <ScoreHeader
        home={m.home}
        away={m.away}
        clockLabel={`${m.clock || `Set ${setIndex}`} · ${m.leagueName}`}
        progress={m.progress}
        startLabel="Match start"
        endLabel="Finish"
        league={m.leagueShort}
        sources={m.meta.sources}
        updatedAt={m.meta.updatedAt}
      />
      <div className="mt-3 text-[11px] text-[var(--muted)]">
        Sets: <span className="mono text-[var(--ink)]">{scoreChips.join(" · ")}</span> · in set {setIndex}
        {hasPoints ? <span> at <span className="mono text-[var(--ink)]">{m.pointsA}-{m.pointsB}</span> points</span> : null}
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1.05fr_1fr]">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {[
              { k: "home", label: m.home.short, prob: m.homeProb, pre: m.preHome, tone: "text-[var(--accent)]" },
              { k: "away", label: m.away.short, prob: m.awayProb, pre: m.preAway, tone: "text-[var(--blue)]" },
            ].map((x) => (
              <div key={x.k} className="card-soft p-2.5">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[var(--faint)]">{x.label}</div>
                <div className={`mono mt-1 text-[22px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--faint)]">
                  <span>pre-match {pctStr(x.pre)}</span>
                  <span className={x.prob - x.pre >= 0 ? "text-[var(--accent)]" : "text-[var(--red)]"}>
                    {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Live win chance</span>
              <Pill tone="blue">Serve Markov chain</Pill>
            </div>
            <Sparkline points={history} />
            <div className="mt-1 text-[10.5px] text-[var(--faint)]">
              Pre-match {m.home.short} {pctStr(m.preHome)} → now {pctStr(m.homeProb)} ({delta >= 0 ? "+" : ""}{(delta * 100).toFixed(0)}pp)
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Current set</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{m.gamesA}–{m.gamesB}</div>
              <div className="text-[10.5px] text-[var(--faint)]">set {setIndex}; holds {pctStr(p.holdA)} vs {pctStr(p.holdB)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Set win chance</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{pctStr(p.setWinHome)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">{m.home.short} to take this set</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Projected final sets</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{p.projectedSetScore.a}–{p.projectedSetScore.b}</div>
              <div className="text-[10.5px] text-[var(--faint)]">most likely scoreline</div>
            </div>
            <div className="card-soft col-span-2 p-2.5 sm:col-span-3">
              <div className="text-[10px] uppercase tracking-wide text-[var(--faint)]">Projected total games</div>
              <div className="mono mt-1 text-[16px] font-bold text-[var(--heading)]">{p.projectedTotalGames.toFixed(1)}</div>
              <div className="text-[10.5px] text-[var(--faint)]">
                {hasPoints ? `current game points ${m.pointsA}-${m.pointsB} are priced in` : "points in the current game are not published by the feed; the game is priced from pre-match serve holds"}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card-soft p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Serve model</div>
            <div className="mt-2 grid grid-cols-2 gap-x-4">
              <StatRow label="Hold rate" home={p.holdA} away={p.holdB} fmt={(v) => `${(v * 100).toFixed(1)}%`} />
              <StatRow label="Points on serve" home={p.pointServeA} away={p.pointServeB} fmt={(v) => `${(v * 100).toFixed(1)}%`} />
              <StatRow label="Sets won" home={m.home.score} away={m.away.score} />
              <StatRow label="Games this set" home={m.gamesA} away={m.gamesB} />
            </div>
          </div>
          <div className="card-soft p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Set by set</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {scoreChips.map((chip, i) => (
                <span key={`${chip}-${i}`} className={`rounded-[4px] border px-1.5 py-0.5 text-[11px] ${i === scoreChips.length - 1 ? "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--heading)]" : "border-white/10 bg-white/[0.04] text-[var(--ink)]"}`}>
                  <span className="mono font-semibold">{chip}</span>
                  <span className="ml-1 text-[var(--faint)]">{i === scoreChips.length - 1 ? "live" : `set ${i + 1}`}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      <details className="mt-3 rounded-[4px] border border-white/[0.07] bg-black/15 px-3 py-2">
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
          Why the model says this · data coverage {pctStr(m.meta.completeness)}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
          {[m.note, ...p.drivers].map((line, i) => (
            <li key={i}>• {line}</li>
          ))}
        </ul>
      </details>
    </article>
  );
}

export default function LiveBoardClient({ initial = null }: { initial?: LiveBoard | null }) {
  const [board, setBoard] = useState<LiveBoard | null>(initial);
  const [filter, setFilter] = useState<SportFilter>("all");
  const [error, setError] = useState<string | null>(null);
  const [staleAt, setStaleAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(!initial);
  const [pending, startTransition] = useTransition();
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(initial?.freshness?.lastSuccessAt ?? initial?.fetchedAt ?? null);
  const [lastAttemptAt, setLastAttemptAt] = useState<string | null>(initial?.freshness?.lastAttemptAt ?? null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [directAt, setDirectAt] = useState<string | null>(null);
  const [directError, setDirectError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<LiveDiscovery | null>(null);
  const [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const boardRef = useRef<LiveBoard | null>(initial);
  useEffect(() => {
    boardRef.current = board;
  }, [board]);
  const [history, setHistory] = useState<Record<string, { p: number }[]>>(() => {
    const seed: Record<string, { p: number }[]> = {};
    for (const m of initial?.football ?? []) seed[m.id] = [{ p: m.homeProb }];
    for (const g of initial?.basketball ?? []) seed[g.id] = [{ p: g.homeProb }];
    for (const g of initial?.mlb ?? []) seed[g.id] = [{ p: g.homeProb }];
    for (const m of initial?.tennis ?? []) seed[m.id] = [{ p: m.homeProb }];
    return seed;
  });
  const appendHistory = useCallback((next: LiveBoard) => {
    setHistory((prev) => {
      const out: Record<string, { p: number }[]> = { ...prev };
      for (const m of next.football) out[m.id] = [...(out[m.id] ?? []), { p: m.homeProb }].slice(-40);
      for (const g of next.basketball) out[g.id] = [...(out[g.id] ?? []), { p: g.homeProb }].slice(-40);
      for (const g of next.mlb ?? []) out[g.id] = [...(out[g.id] ?? []), { p: g.homeProb }].slice(-40);
      for (const m of next.tennis ?? []) out[m.id] = [...(out[m.id] ?? []), { p: m.homeProb }].slice(-40);
      return out;
    });
  }, []);

  useEffect(() => {
    const id = setInterval(() => setClockMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(
    async (force: boolean) => {
      if (inFlight.current) return;
      inFlight.current = true;
      const attemptedAt = new Date().toISOString();
      try {
        const data = await fetchBoard<LiveBoard>(`/api/live${force ? "?force=1" : ""}`, [400, 800], {
          cacheBucketMs: LIVE_POLL_MS,
          memoTtlMs: LIVE_MEMO_MS,
          timeoutMs: 6_000,
        });
        setBoard(data);
        appendHistory(data);
        setStaleAt(isStaleBoard(data) ? (data as { __staleSnapshotAt?: string }).__staleSnapshotAt ?? null : null);
        // Only a successful response advances the displayed update time.
        if (data.freshness?.lastSuccessAt) setLastSuccessAt(data.freshness.lastSuccessAt);
        if (data.freshness?.lastAttemptAt) setLastAttemptAt(data.freshness.lastAttemptAt);
        setError(null);
        if (force) setFeedback({ tone: "ok", text: `Updated ${formatTimeIST(new Date().toISOString())}` });
      } catch (e) {
        setLastAttemptAt(attemptedAt);
        const msg = e instanceof Error ? e.message : "refresh failed";
        setError(msg);
        if (force) setFeedback({ tone: "error", text: `Refresh failed (${msg}); previous data kept` });
      } finally {
        inFlight.current = false;
        setLoading(false);
      }
    },
    [appendHistory],
  );

  useEffect(() => {
    if (initial) return;
    const start = setTimeout(() => void refresh(false), 0);
    return () => clearTimeout(start);
  }, [initial, refresh]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(async () => {
        await refresh(false);
        if (!cancelled) schedule();
      }, LIVE_POLL_MS);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [refresh]);

  const hasLiveMatches = Boolean(
    board &&
      staleAt === null &&
      !isStaleBoard(board) &&
      (board.football.length > 0 || board.basketball.length > 0 || board.mlb.length > 0 || board.tennis.length > 0),
  );

  useEffect(() => {
    if (!hasLiveMatches) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      const current = boardRef.current;
      if (cancelled || !current || document.visibilityState !== "visible") return;
      const result = await pollEspnLive(current);
      if (cancelled) return;
      setBoard(result.board);
      if (result.updated > 0 || result.ended > 0) appendHistory(result.board);
      setDirectAt(result.checkedAt);
      setDirectError(result.errors.length ? result.errors[0] : null);
    };
    const tick = async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      await run();
      if (!cancelled && document.visibilityState === "visible") timer = setTimeout(tick, DIRECT_POLL_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void tick();
      } else if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    timer = setTimeout(tick, DIRECT_POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hasLiveMatches, appendHistory]);

  // Independent of D1 and snapshots: discover today's live games straight from ESPN.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const run = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/live-discovery", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as LiveDiscovery;
        setDiscovery(data);
        setDiscoveryFailed(liveCheckFailed(data, res.headers.get("X-Discovery-Cache") === "stale"));
        setDiscoveryError(data.errors.length ? data.errors[0] : null);
      } catch (e) {
        // Mark the latest check as failed instead of reporting 0 live; keep any previous list.
        setDiscoveryFailed(true);
        setDiscoveryError(e instanceof Error ? e.message : "live check failed");
      }
    };
    void run();
    timer = setInterval(run, DISCOVERY_POLL_MS);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, []);

  const onManualRefresh = () => {
    startTransition(async () => {
      await refresh(true);
    });
  };

  const staleProviders = useMemo(() => (board?.providers ?? []).filter((p) => !p.ok || p.stale > 0), [board]);
  const discoveredLive = useMemo(() => (discovery?.games ?? []).filter((g) => g.state === "in"), [discovery]);
  const boardLive = board ? board.football.length + board.basketball.length + (board.mlb?.length ?? 0) + (board.tennis?.length ?? 0) : 0;
  const snapshotStale = staleAt !== null || (board ? isStaleBoard(board) : false);
  const liveView = resolveLiveView({ stale: snapshotStale, boardLive, discoveryLive: discoveredLive.length });
  const liveCount = liveView.liveCount;
  const discoveryFallback = liveView.useDiscovery;
  const checkFailed = discoveryFailed;
  const liveUnknown = checkFailed && liveCount <= 0;
  const showDiscoveryPanel = discoveryFallback || liveUnknown;

  if (!board) {
    return (
      <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <BoardPending loading={loading} error={error} onRetry={() => void refresh(false)} />
      </main>
    );
  }

  // A stale snapshot is ignored completely: its live arrays are never shown.
  const football = !discoveryFallback && (filter === "all" || filter === "football") ? board.football : [];
  const basketball = !discoveryFallback && (filter === "all" || filter === "basketball") ? board.basketball : [];
  const mlb = !discoveryFallback && (filter === "all" || filter === "mlb") ? board.mlb ?? [] : [];
  const tennis = !discoveryFallback && (filter === "all" || filter === "tennis") ? board.tennis ?? [] : [];
  const discoveredShown = filter === "all" ? discoveredLive : discoveredLive.filter((g) => g.sport === filter);
  const sportCounts = discoveryFallback
    ? {
        football: discoveredLive.filter((g) => g.sport === "football").length,
        basketball: discoveredLive.filter((g) => g.sport === "basketball").length,
        mlb: discoveredLive.filter((g) => g.sport === "mlb").length,
        tennis: discoveredLive.filter((g) => g.sport === "tennis").length,
      }
    : { football: board.football.length, basketball: board.basketball.length, mlb: (board.mlb ?? []).length, tennis: (board.tennis ?? []).length };
  const totalLive = sportCounts.football + sportCounts.basketball + sportCounts.mlb + sportCounts.tennis;
  const okProviders = board.providers.filter((p) => p.ok);

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      {staleAt ? <div className="mb-4"><StaleBanner snapshotAt={staleAt} /></div> : null}
      <p className="label mb-1 text-[var(--accent)]">Live updates</p>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radio size={16} className="text-[var(--live)]" aria-hidden="true" />
            <h1 className="text-[30px] leading-[1.05] text-[var(--heading)] sm:text-[40px]">Live matches</h1>
            <Pill tone="live">
              {!liveUnknown ? <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-hidden="true" /> : null}
              {liveStatusLabel({ liveCount, checkFailed })}
            </Pill>
          </div>
          <p className="mt-1 max-w-[680px] text-[12px] leading-relaxed text-[var(--muted)]">
            {liveUnknown
              ? "Couldn't check live matches right now — ESPN did not answer. Retrying every 15 seconds."
              : discoveryFallback
                ? `${discoveredLive.length} live match${discoveredLive.length === 1 ? "" : "es"} found directly from ESPN; the saved board is stuck, so scores below refresh in the browser.`
                : "Live win chances for football, basketball, MLB and tennis, updated as the score and clock change, plus player projections that adjust while the game is being played."}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <button type="button" onClick={onManualRefresh} disabled={pending} className="btn btn-primary !px-3 !py-1.5 text-[12px]">
            <RefreshCw size={13} className={pending ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
            {pending ? "Refreshing" : "Refresh now"}
          </button>
          <span className="text-[10.5px] text-[var(--faint)]">
            IST {new Date(clockMs).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false })} · live scores every {discoveryFallback ? "15s" : "12s · board every 60s"}
          </span>
        </div>
      </div>

      <div className="card-soft mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[10.5px] text-[var(--muted)]" aria-live="polite">
        <span>
          Last successful update:{" "}
          <span className="mono text-[var(--ink)]">{lastSuccessAt ? formatTimeIST(lastSuccessAt) : "waiting for first response"}</span>
          {lastSuccessAt && board.freshness?.ageMs != null ? ` (${Math.max(0, Math.round((clockMs - Date.parse(board.freshness.serverTime) + board.freshness.ageMs) / 1000))}s ago)` : ""}
        </span>
        <span>Last attempt: <span className="mono text-[var(--ink)]">{lastAttemptAt ? formatTimeIST(lastAttemptAt) : "—"}</span></span>
        <span>Provider data: <span className="mono text-[var(--ink)]">{board.freshness?.providerUpdatedAt ? formatTimeIST(board.freshness.providerUpdatedAt) : "—"}</span></span>
        <span>Last content change: <span className="mono text-[var(--ink)]">{board.freshness?.lastChangeAt ? formatTimeIST(board.freshness.lastChangeAt) : "no change yet"}</span></span>
        <span>
          Live ESPN check:{" "}
          <span className="mono text-[var(--ink)]">{directAt ? formatTimeIST(directAt) : "waiting"}</span>
          {directError ? <span className="text-[var(--amber)]"> (latest check failed: {directError})</span> : null}
        </span>
        {feedback ? (
          <span className={feedback.tone === "ok" ? "text-[var(--accent)]" : "text-[var(--red)]"}>{feedback.text}</span>
        ) : pending ? (
          <span className="text-[var(--amber)]">Refreshing…</span>
        ) : null}
      </div>

      {showDiscoveryPanel ? (
        <div className="card-soft mt-3 p-3 text-[12px] leading-relaxed" role="status" data-discovery={liveUnknown ? "failed" : "live"}>
          <p className="text-[var(--amber)]">
            {liveUnknown
              ? `Couldn't check live matches${discoveryError ? ` (${discoveryError})` : ""}. Retrying every 15s.`
              : snapshotStale
                ? `Snapshot is stuck at ${staleAt ? formatTimeIST(staleAt) : board.freshness?.providerUpdatedAt ? formatTimeIST(board.freshness.providerUpdatedAt) : "an older time"} IST — its live matches are ignored and games below come straight from ESPN (checked ${discovery ? formatTimeIST(discovery.checkedAt) : "—"} IST), refreshing every 15s. Odds and win chances stay hidden until the snapshot recovers.`
                : `${checkFailed ? "Couldn't check live matches just now — showing the last list found. " : ""}No live matches in the saved board — games below come straight from ESPN (checked ${discovery ? formatTimeIST(discovery.checkedAt) : "—"} IST), refreshing every 15s.`}
          </p>
          {discoveredShown.length === 0 ? (
            liveUnknown ? null : (
              <p className="mt-2 text-[var(--faint)]">
                No {filter === "all" ? "" : filter.toUpperCase() + " "}matches live right now.
              </p>
            )
          ) : (
            <ul className="mt-2 grid gap-1 sm:grid-cols-2">
              {discoveredShown.map((g) => (
                <li key={`${g.sport}:${g.league}:${g.id}`} className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border)] px-2 py-1">
                  <span className="min-w-0">
                    <span className="text-[10px] uppercase tracking-wide text-[var(--faint)]">{g.leagueName}</span>
                    <span className="block truncate text-[var(--ink)]">{g.away} {g.awayScore} – {g.homeScore} {g.home}</span>
                  </span>
                  <span className="mono shrink-0 text-[10.5px] text-[var(--muted)]">{g.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {(
          [
            { key: "all", label: liveUnknown ? "All" : `All (${totalLive})` },
            { key: "football", label: liveUnknown ? "Football" : `Football (${sportCounts.football})` },
            { key: "basketball", label: liveUnknown ? "Basketball" : `Basketball (${sportCounts.basketball})` },
            { key: "mlb", label: liveUnknown ? "MLB" : `MLB (${sportCounts.mlb})` },
            { key: "tennis", label: liveUnknown ? "Tennis" : `Tennis (${sportCounts.tennis})` },
          ] as { key: SportFilter; label: string }[]
        ).map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`chip ${filter === key ? "chip-active" : ""}`}
            aria-pressed={filter === key}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-[4px] border border-[var(--red)]/30 bg-[var(--red)]/10 px-3 py-2 text-[12px] text-[var(--red)]">
          Refresh failed ({error}); showing the last good snapshot.
        </p>
      )}

      <div className="card-soft mt-3 p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10.5px]">
          <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide text-[var(--muted)]">
            <ShieldCheck size={12} className="text-[var(--accent)]" aria-hidden="true" /> Data providers
          </span>
          {board.providers.map((pr) => (
            <span key={`${pr.name}-${pr.sport}`} className="inline-flex items-center gap-1 text-[var(--muted)]">
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${pr.ok ? (pr.stale > 0 ? "bg-[var(--amber)]" : "bg-[var(--accent)]") : "bg-[var(--red)]"}`} aria-hidden="true" />
              <span className="mono">{pr.name}</span> {pr.sport} · {pr.ok ? `${pr.matches} live · ${pr.latencyMs}ms${pr.throttled ? " · cadence" : ""}${pr.stale ? ` · ${pr.stale} stale` : ""}` : `failed${pr.error ? ` (${pr.error})` : ""}${pr.fellBackToLastGood ? " · last-known-good kept" : ""}`}
              {pr.lastSuccessAt ? <span className="text-[var(--faint)]"> · ok {formatTimeIST(pr.lastSuccessAt)}</span> : null}
            </span>
          ))}
        </div>
        {board.conflicts.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-[10.5px] text-[var(--amber)]">
              <AlertTriangle size={11} className="mr-1 inline" aria-hidden="true" />
              {board.conflicts.length} cross-provider conflict{board.conflicts.length === 1 ? "" : "s"} resolved
            </summary>
            <ul className="mt-1 space-y-0.5 text-[10.5px] text-[var(--muted)]">
              {board.conflicts.slice(0, 12).map((c, i) => (
                <li key={i} className="break-words leading-relaxed">• {c.matchId} {c.field}: {c.sources} → chosen {c.chosen}</li>
              ))}
            </ul>
          </details>
        )}
        {staleProviders.length > 0 && (
          <p className="mt-1 text-[10.5px] text-[var(--amber)]">
            When two sources disagree, the fresher working one is trusted.
          </p>
        )}
      </div>

      {!discoveryFallback && !liveUnknown && (filter === "all" || filter === "football") && (
        <section className="mt-5" aria-label="Live football">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-sans text-[12px] font-bold uppercase tracking-[0.16em] text-[var(--gold)]">Football live</h2>
            <span className="text-[10.5px] text-[var(--faint)]">{football.length} match{football.length === 1 ? "" : "es"}</span>
          </div>
          {football.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[var(--faint)]">No football matches live right now. The board checks every 60 seconds.</p>
          ) : (
            <div className="space-y-4">
              {football.map((m) => (
                <FootballCard key={m.id} m={m} history={history[m.id] ?? [{ p: m.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      {!discoveryFallback && !liveUnknown && (filter === "all" || filter === "basketball") && (
        <section className="mt-6" aria-label="Live basketball">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-sans text-[12px] font-bold uppercase tracking-[0.16em] text-[var(--gold)]">Basketball live</h2>
            <span className="text-[10.5px] text-[var(--faint)]">{basketball.length} game{basketball.length === 1 ? "" : "s"}</span>
          </div>
          {basketball.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[var(--faint)]">No NBA games live right now. Player projections appear here automatically when a game tips off.</p>
          ) : (
            <div className="space-y-4">
              {basketball.map((g) => (
                <BasketballCard key={g.id} g={g} history={history[g.id] ?? [{ p: g.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      {!discoveryFallback && !liveUnknown && (filter === "all" || filter === "mlb") && (
        <section className="mt-6" aria-label="Live MLB">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-sans text-[12px] font-bold uppercase tracking-[0.16em] text-[var(--gold)]">MLB live</h2>
            <span className="text-[10.5px] text-[var(--faint)]">{mlb.length} game{mlb.length === 1 ? "" : "s"}</span>
          </div>
          {mlb.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[var(--faint)]">No MLB games live right now. In-progress games appear here with the in-play win model, box score and play-by-play.</p>
          ) : (
            <div className="space-y-4">
              {mlb.map((g) => (
                <MlbCard key={g.id} m={g} history={history[g.id] ?? [{ p: g.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      {!discoveryFallback && !liveUnknown && (filter === "all" || filter === "tennis") && (
        <section className="mt-6" aria-label="Live tennis">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-sans text-[12px] font-bold uppercase tracking-[0.16em] text-[var(--gold)]">Tennis live</h2>
            <span className="text-[10.5px] text-[var(--faint)]">{tennis.length} match{tennis.length === 1 ? "" : "es"}</span>
          </div>
          {tennis.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[var(--faint)]">No ATP or WTA matches live right now. In-progress matches appear here with live set-by-set win probabilities.</p>
          ) : (
            <div className="space-y-4">
              {tennis.map((m) => (
                <TennisCard key={m.id} m={m} history={history[m.id] ?? [{ p: m.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      <p className="mt-6 text-[10.5px] leading-relaxed text-[var(--faint)]">
        Live data: {okProviders.length ? okProviders.map((p) => `${p.name} (${p.sport})`).join(", ") : "no data source reachable"}. The win chances are estimates, not guarantees. Player props show the real closing book line when captured before tip; otherwise the mark is our model fair line and labelled Fair line. MLB and tennis live cards use in-play state models (base-out run expectancy and a serve Markov chain) priced from the pre-match model; tennis serve order is assumed to alternate by set.
      </p>
    </main>
  );
}
