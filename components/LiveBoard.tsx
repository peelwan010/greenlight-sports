"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { RefreshCw, ChevronDown, ChevronUp, Radio, ShieldCheck, AlertTriangle } from "lucide-react";
import type { LiveBoard, LiveBasketballGame, LiveFootballMatch } from "@/lib/live";
import type { PlayerProjection } from "@/lib/live-player-projections";
import { formatTimeIST } from "@/lib/format";

type SportFilter = "all" | "football" | "basketball";

function pctStr(x: number, d = 0): string {
  return `${(x * 100).toFixed(d)}%`;
}

function fair(x: number): string {
  return x > 1.01 ? x.toFixed(2) : "—";
}

function Pill({ tone, children }: { tone: "live" | "green" | "blue" | "amber" | "red" | "neutral"; children: React.ReactNode }) {
  const cls =
    tone === "live"
      ? "border-[#ff4d5a]/45 bg-[#ff4d5a]/12 text-[#ffb3b9]"
      : tone === "green"
        ? "border-[#4ade80]/40 bg-[#4ade80]/12 text-[#b7f5c0]"
        : tone === "blue"
          ? "border-[#6bb8ff]/35 bg-[#6bb8ff]/10 text-[#bfe1ff]"
          : tone === "amber"
            ? "border-[#f8c35b]/35 bg-[#f8c35b]/10 text-[#ffd489]"
            : tone === "red"
              ? "border-[#fb7d8a]/35 bg-[#fb7d8a]/10 text-[#ffb3bb]"
              : "border-white/10 bg-white/[0.05] text-[#c3d0c8]";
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
      <div className="flex items-center justify-between text-[11px] text-[#9aa5b1]">
        <span>Momentum</span>
        <span className="mono text-[#c9d6ce]">{label}</span>
      </div>
      <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-white/[0.06]" role="img" aria-label={`Momentum ${label}`}>
        <div style={{ width: `${hp}%` }} className="h-full bg-[#4ade80] transition-[width] duration-500" />
        <div style={{ width: `${100 - hp}%` }} className="h-full bg-[#6bb8ff] transition-[width] duration-500" />
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-[#7e8993]">
        <span>Home {pctStr(home)}</span>
        <span className="mono">{score >= 0 ? "+" : ""}{score.toFixed(0)}</span>
        <span>Away {pctStr(away)}</span>
      </div>
    </div>
  );
}

function Sparkline({ points }: { points: { p: number }[] }) {
  if (points.length < 2) return <p className="text-[10.5px] text-[#687a6f]">Trend builds as the board refreshes (every 30s).</p>;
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
      <path d={d} fill="none" stroke="#4ade80" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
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
      <span className="mono text-right text-[#e8edf2]">{fmt(home)}</span>
      <span className="min-w-[86px] text-center text-[10.5px] uppercase tracking-wide text-[#7e8993]">{label}</span>
      <span className="mono text-left text-[#e8edf2]">{fmt(away)}</span>
      <div className="col-span-3 flex h-1 overflow-hidden rounded-full bg-white/[0.05]" aria-hidden="true">
        <div style={{ width: `${hp}%` }} className="h-full bg-[#4ade80]/80" />
        <div style={{ width: `${100 - hp}%` }} className="h-full bg-[#6bb8ff]/80" />
      </div>
    </div>
  );
}

function EventIcon({ type }: { type: string }) {
  if (type === "goal" || type === "penalty") return <span aria-hidden="true">⚽</span>;
  if (type === "own_goal") return <span aria-hidden="true">🥅</span>;
  if (type === "red") return <span className="inline-block h-2.5 w-2 rounded-[1px] bg-[#ff4d5a]" aria-hidden="true" />;
  if (type === "yellow") return <span className="inline-block h-2.5 w-2 rounded-[1px] bg-[#f8c35b]" aria-hidden="true" />;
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
            <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[#ff4d5a]" aria-hidden="true" />
            LIVE
          </Pill>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9aa5b1]">{league}</span>
        </div>
        <span className="mono text-[11px] text-[#8fa198]">{clockLabel}</span>
      </div>
      <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4">
        <div className="min-w-0 text-right">
          <div className="truncate text-[14px] font-bold text-[#f4f7fa] sm:text-[16px]">{home.short}</div>
          <div className="text-[10.5px] text-[#7e8993]">{home.abbr}</div>
        </div>
        <div className="mono text-center text-[26px] font-extrabold leading-none tracking-tight text-white sm:text-[32px]">
          {home.score}<span className="mx-1.5 text-[#4b5a52]">–</span>{away.score}
        </div>
        <div className="min-w-0 text-left">
          <div className="truncate text-[14px] font-bold text-[#f4f7fa] sm:text-[16px]">{away.short}</div>
          <div className="text-[10.5px] text-[#7e8993]">{away.abbr}</div>
        </div>
      </div>
      <div className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]" role="img" aria-label={`Score share: ${home.short} ${home.score}, ${away.short} ${away.score}`}>
        <div style={{ width: `${homeShare * 100}%` }} className="h-full bg-[#4ade80] transition-[width] duration-500" />
        <div style={{ width: `${(1 - homeShare) * 100}%` }} className="h-full bg-[#6bb8ff] transition-[width] duration-500" />
      </div>
      <div className="mt-2 flex h-1 w-full overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
        <div style={{ width: `${p}%` }} className="h-full bg-[#ff4d5a]/80 transition-[width] duration-500" />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] uppercase tracking-wider text-[#687a6f]">
        <span>{startLabel}</span>
        <span className="mono normal-case text-[#8fa198]">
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
              { k: "home", label: m.home.short, prob: m.homeProb, pre: m.preHome, odds: p.fairHome, tone: "text-[#b7f5c0]" },
              { k: "draw", label: "Draw", prob: m.drawProb, pre: m.preDraw, odds: p.fairDraw, tone: "text-[#e8edf2]" },
              { k: "away", label: m.away.short, prob: m.awayProb, pre: m.preAway, odds: p.fairAway, tone: "text-[#bfe1ff]" },
            ].map((x) => (
              <div key={x.k} className="card-soft p-2.5">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[#7e8993]">{x.label}</div>
                <div className={`mono mt-1 text-[22px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[#8fa198]">
                  <span>fair {fair(x.odds)}</span>
                  <span className={x.prob - x.pre >= 0 ? "text-[#8fe0a2]" : "text-[#ff9aa4]"}>
                    {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">Live win probability</span>
              <ConfidencePill c={p.confidence} />
            </div>
            <Sparkline points={history} />
            <div className="mt-1 text-[10.5px] text-[#7e8993]">
              Pre-match home {pctStr(m.preHome)} → now {pctStr(m.homeProb)} ({delta >= 0 ? "+" : ""}{(delta * 100).toFixed(0)}pp)
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Next goal</div>
              <div className="mt-1 flex justify-between text-[11.5px]">
                <span className="text-[#b7f5c0]">{m.home.abbr} {pctStr(p.nextGoal.home)}</span>
                <span className="text-[#bfe1ff]">{m.away.abbr} {pctStr(p.nextGoal.away)}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-[#7e8993]">No more goals {pctStr(p.nextGoal.none)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Another goal</div>
              <div className="mono mt-1 text-[16px] font-bold text-[#f4f7fa]">{pctStr(p.anotherGoal)}</div>
              <div className="text-[10.5px] text-[#7e8993]">BTTS {pctStr(p.btts)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Expected final</div>
              <div className="mono mt-1 text-[16px] font-bold text-[#f4f7fa]">
                {p.expectedHome.toFixed(1)}–{p.expectedAway.toFixed(1)}
              </div>
              <div className="text-[10.5px] text-[#7e8993]">Total {p.expectedTotal.toFixed(2)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Over 2.5</div>
              <div className="mono mt-1 text-[16px] font-bold text-[#f4f7fa]">{pctStr(p.over.find((o) => o.line === 2.5)?.prob ?? 0)}</div>
              <div className="text-[10.5px] text-[#7e8993]">Over 3.5 {pctStr(p.over.find((o) => o.line === 3.5)?.prob ?? 0)}</div>
            </div>
            <div className="card-soft col-span-2 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Most likely scorelines</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {p.scorelines.slice(0, 4).map((s) => (
                  <span key={`${s.home}-${s.away}`} className="rounded-[4px] border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-[#d6e2da]">
                    <span className="mono font-semibold">{s.home}–{s.away}</span> <span className="text-[#7e8993]">{pctStr(s.prob)}</span>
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
                <p className="col-span-2 text-[11px] text-[#8fa198]">Team stats unavailable from current provider; model uses score, clock, events and pre-match strength.</p>
              )}
            </div>
            {p.xgProxy.available && (
              <div className="mt-2 rounded-[4px] border border-white/[0.07] bg-black/20 px-2 py-1.5 text-[10.5px] text-[#8fa198]">
                Shot-quality proxy: <span className="mono text-[#d6e2da]">{p.xgProxy.home.toFixed(2)} – {p.xgProxy.away.toFixed(2)}</span> (from shots on target, off-target shots and corners; provider does not publish xG)
              </div>
            )}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">Key events</span>
              {m.events.length > 6 && (
                <button type="button" onClick={() => setShowAllEvents((v) => !v)} className="inline-flex items-center gap-1 text-[10.5px] text-[#8fe0a2] hover:text-white">
                  {showAllEvents ? "Show recent" : `All ${m.events.length}`}
                  {showAllEvents ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
            {m.events.length === 0 ? (
              <p className="mt-2 text-[11px] text-[#8fa198]">No key events yet.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {events.map((ev, i) => (
                  <li key={`${ev.minute}-${ev.type}-${i}`} className="flex items-start gap-2 text-[11px] leading-snug text-[#c9d6ce]">
                    <span className="mono w-8 shrink-0 text-right text-[#8fa198]">{Math.round(ev.minute)}{"'"}</span>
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
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">
          Model breakdown · completeness {pctStr(m.meta.completeness)} · {m.meta.conflicts.length ? `${m.meta.conflicts.length} source conflict(s)` : "sources agree"}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[#aebac4]">
          {p.drivers.map((d, i) => (
            <li key={i}>• {d}</li>
          ))}
          {m.meta.conflicts.map((c, i) => (
            <li key={`c-${i}`} className="text-[#ffd489]">• Conflict resolved: {c}</li>
          ))}
        </ul>
        <p className="mt-2 text-[10.5px] text-[#7e8993]">{m.note}</p>
      </details>
    </article>
  );
}

function PropCell({ label, proj, line, over, interval }: { label: string; proj: number; line: number; over: number; interval: [number, number] }) {
  const strong = over >= 0.65 || over <= 0.35;
  return (
    <div className="rounded-[4px] border border-white/[0.07] bg-black/20 p-2">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wide text-[#7e8993]">
        <span>{label}</span>
        <span className="text-[#8fa198]">80%: {interval[0].toFixed(0)}–{interval[1].toFixed(0)}</span>
      </div>
      <div className="mono mt-1 text-[18px] font-extrabold leading-none text-[#f4f7fa]">{proj.toFixed(1)}</div>
      <div className="mt-1.5 flex items-center justify-between text-[10.5px]">
        <span className="text-[#9aa5b1]">Line {line}</span>
        <span className={over >= 0.5 ? (strong ? "font-semibold text-[#8fe0a2]" : "text-[#b7d4c4]") : strong ? "font-semibold text-[#ff9aa4]" : "text-[#c9b4b7]"}>
          O {pctStr(over)} · U {pctStr(1 - over)}
        </span>
      </div>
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
            <span className="truncate text-[13px] font-bold text-[#f4f7fa]">{pl.name}</span>
            <span className="rounded-[3px] bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#9aa5b1]">{pl.teamAbbr}</span>
            {pl.starter ? <Pill tone="green">STARTER</Pill> : <Pill tone="neutral">BENCH</Pill>}
            {pl.position && <span className="text-[10px] text-[#7e8993]">{pl.position}</span>}
            <ConfidencePill c={pl.confidence} />
          </div>
          <div className="mt-1 text-[10.5px] text-[#8fa198]">
            Current <span className="mono text-[#d6e2da]">{pl.current.pts}/{pl.current.reb}/{pl.current.ast}</span> · PRA <span className="mono text-[#d6e2da]">{pl.current.pra}</span> · Min <span className="mono text-[#d6e2da]">{pl.current.min.toFixed(0)} → {pl.projectedMinutes.final.toFixed(1)}</span>
            {pl.current.pf >= 4 && <span className="ml-1 text-[#ffd489]">· {pl.current.pf} PF</span>}
          </div>
        </div>
        <button type="button" onClick={() => setOpen((v) => !v)} className="btn btn-ghost !px-2 !py-1 text-[10.5px]" aria-expanded={open}>
          {open ? "Hide why" : "Why"}
        </button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <PropCell label="Points" proj={pl.projection.pts} line={pl.lines.pts.line} over={pl.lines.pts.over} interval={pl.interval80.pts} />
        <PropCell label="Rebounds" proj={pl.projection.reb} line={pl.lines.reb.line} over={pl.lines.reb.over} interval={pl.interval80.reb} />
        <PropCell label="Assists" proj={pl.projection.ast} line={pl.lines.ast.line} over={pl.lines.ast.over} interval={pl.interval80.ast} />
        <PropCell label="PRA" proj={pl.projection.pra} line={pl.lines.pra.line} over={pl.lines.pra.over} interval={pl.interval80.pra} />
      </div>
      {open && (
        <ul className="mt-2 space-y-1 rounded-[4px] border border-white/[0.06] bg-black/20 p-2 text-[10.5px] leading-relaxed text-[#aebac4]">
          {pl.adjustments.map((a, i) => (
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
              { label: g.home.short, prob: g.homeProb, pre: g.preHome, tone: "text-[#b7f5c0]" },
              { label: g.away.short, prob: g.awayProb, pre: g.preAway, tone: "text-[#bfe1ff]" },
            ].map((x) => (
              <div key={x.label} className="card-soft p-3">
                <div className="truncate text-[10.5px] uppercase tracking-wide text-[#7e8993]">{x.label} win</div>
                <div className={`mono mt-1 text-[26px] font-extrabold leading-none ${x.tone}`}>{pctStr(x.prob)}</div>
                <div className={`mt-1.5 text-[10.5px] ${x.prob - x.pre >= 0 ? "text-[#8fe0a2]" : "text-[#ff9aa4]"}`}>
                  {x.prob - x.pre >= 0 ? "▲" : "▼"} {(Math.abs(x.prob - x.pre) * 100).toFixed(0)}pp vs pre {pctStr(x.pre)}
                </div>
              </div>
            ))}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">Live win probability</span>
              <ConfidencePill c={p.confidence} />
            </div>
            <Sparkline points={history} />
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-[#8fa198]">
              <span>Projected <span className="mono text-[#d6e2da]">{p.projectedHome.toFixed(1)}–{p.projectedAway.toFixed(1)}</span></span>
              <span>Total <span className="mono text-[#d6e2da]">{p.projectedTotal.toFixed(1)}</span></span>
              <span>Margin <span className="mono text-[#d6e2da]">{p.projectedMargin >= 0 ? "+" : ""}{p.projectedMargin.toFixed(1)}</span></span>
              <span>OT <span className="mono text-[#d6e2da]">{pctStr(p.overtimeProb)}</span></span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Next score</div>
              <div className="mt-1 flex justify-between text-[11.5px]">
                <span className="text-[#b7f5c0]">{g.home.abbr} {pctStr(p.nextScore.home)}</span>
                <span className="text-[#bfe1ff]">{g.away.abbr} {pctStr(p.nextScore.away)}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-[#7e8993]">Avg {p.nextScore.expectedPoints.toFixed(1)} pts · 3PT share {pctStr(p.nextScore.threeShare)}</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Rest of {p.periodProjection.label}</div>
              <div className="mono mt-1 text-[15px] font-bold text-[#f4f7fa]">
                +{p.periodProjection.homePoints.toFixed(1)} / +{p.periodProjection.awayPoints.toFixed(1)}
              </div>
              <div className="text-[10.5px] text-[#7e8993]">Expected points, {Math.floor(p.periodProjection.secondsLeft / 60)}:{String(p.periodProjection.secondsLeft % 60).padStart(2, "0")} left</div>
            </div>
            <div className="card-soft p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Risk flags</div>
              <div className="mt-1 text-[11.5px] text-[#e8edf2]">Blowout {pctStr(p.blowoutProb)}</div>
              <div className="text-[10.5px] text-[#7e8993]">
                {p.comeback.team ? `${p.comeback.team === "home" ? g.home.abbr : g.away.abbr} comeback ${pctStr(p.comeback.prob)}` : "Tied game"}
              </div>
            </div>
            <div className="card-soft col-span-2 p-2.5 sm:col-span-3">
              <div className="text-[10px] uppercase tracking-wide text-[#7e8993]">Final margin distribution</div>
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
                    <span className="truncate text-[#9aa5b1]">{b.label}</span>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
                      <div style={{ width: `${Math.max(0, Math.min(1, b.v)) * 100}%` }} className={`h-full ${b.label.startsWith(g.home.abbr) ? "bg-[#4ade80]/80" : b.label === "OT" ? "bg-[#f8c35b]/80" : "bg-[#6bb8ff]/80"}`} />
                    </div>
                    <span className="mono text-right text-[#c9d6ce]">{pctStr(b.v)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="card-soft p-3">
            <MomentumBar home={p.momentum.home} away={p.momentum.away} label={p.momentum.label} score={p.momentum.score} />
            <p className="mt-1.5 text-[10.5px] text-[#8fa198]">{p.momentum.runText}</p>
            {hasStats ? (
              <div className="mt-3 grid grid-cols-2 gap-x-4">
                <StatRow label="FG%" home={p.efficiency.homeFgPct * 100} away={p.efficiency.awayFgPct * 100} fmt={(v) => `${v.toFixed(1)}%`} />
                <StatRow label="3P%" home={p.efficiency.home3Pct * 100} away={p.efficiency.away3Pct * 100} fmt={(v) => `${v.toFixed(1)}%`} />
                <StatRow label="PPP" home={p.efficiency.homePpp} away={p.efficiency.awayPpp} fmt={(v) => v.toFixed(2)} />
                <StatRow label="REB" home={hs.totalRebounds ?? 0} away={as.totalRebounds ?? 0} />
                <StatRow label="AST" home={hs.assists ?? 0} away={as.assists ?? 0} />
                <StatRow label="TO" home={hs.turnovers ?? 0} away={as.turnovers ?? 0} />
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-[#8fa198]">Team stats unavailable from current provider; model uses score, period, clock, plays and pre-match strength.</p>
            )}
            {hasStats && (
              <div className="mt-3 grid grid-cols-2 gap-2 text-[10.5px] text-[#8fa198]">
                <span>Pace: <span className="mono text-[#d6e2da]">{p.pace.home.toFixed(0)} vs {p.pace.away.toFixed(0)} /48</span></span>
                <span>Possessions: <span className="mono text-[#d6e2da]">{p.pace.possessionsHome.toFixed(0)}–{p.pace.possessionsAway.toFixed(0)}</span></span>
              </div>
            )}
          </div>

          <div className="card-soft p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">Player projections</span>
              {g.players.length > 0 && (
                <button type="button" onClick={() => setPlayersOpen((v) => !v)} className="inline-flex items-center gap-1 text-[10.5px] text-[#8fe0a2] hover:text-white" aria-expanded={playersOpen}>
                  {playersOpen ? "Collapse" : `Show ${g.players.length}`}
                  {playersOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
              )}
            </div>
            {!g.meta.hasBoxscore || g.players.length === 0 ? (
              <p className="mt-2 text-[11px] text-[#8fa198]">Live player box score not available from current provider; projections need ESPN box-score data.</p>
            ) : playersOpen ? (
              <>
                <p className="mt-1 text-[10.5px] text-[#7e8993]">
                  Rotation-aware minutes, foul trouble, score script, teammate availability and Bayesian live rate updates. O/U is probability the final total finishes over the displayed half-point line.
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
        <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-[#9aa5b1]">
          Model breakdown · completeness {pctStr(g.meta.completeness)} · {g.meta.conflicts.length ? `${g.meta.conflicts.length} source conflict(s)` : "sources agree"}
        </summary>
        <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-[#aebac4]">
          {p.drivers.map((d, i) => (
            <li key={i}>• {d}</li>
          ))}
          {g.meta.conflicts.map((c, i) => (
            <li key={`c-${i}`} className="text-[#ffd489]">• Conflict resolved: {c}</li>
          ))}
        </ul>
        <p className="mt-2 text-[10.5px] text-[#7e8993]">{g.note}</p>
      </details>
    </article>
  );
}

export default function LiveBoardClient({ initial }: { initial: LiveBoard }) {
  const [board, setBoard] = useState<LiveBoard>(initial);
  const [filter, setFilter] = useState<SportFilter>("all");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [history, setHistory] = useState<Record<string, { p: number }[]>>(() => {
    const seed: Record<string, { p: number }[]> = {};
    for (const m of initial.football) seed[m.id] = [{ p: m.homeProb }];
    for (const g of initial.basketball) seed[g.id] = [{ p: g.homeProb }];
    return seed;
  });
  const appendHistory = useCallback((next: LiveBoard) => {
    setHistory((prev) => {
      const out: Record<string, { p: number }[]> = { ...prev };
      for (const m of next.football) out[m.id] = [...(out[m.id] ?? []), { p: m.homeProb }].slice(-40);
      for (const g of next.basketball) out[g.id] = [...(out[g.id] ?? []), { p: g.homeProb }].slice(-40);
      return out;
    });
  }, []);

  const refresh = useCallback(
    async (force: boolean) => {
      try {
        const res = await fetch(`/api/live${force ? "?force=1" : ""}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as LiveBoard & { error?: string };
        if (data.error) throw new Error(String(data.error));
        setBoard(data);
        appendHistory(data);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "refresh failed");
      }
    },
    [appendHistory],
  );

  useEffect(() => {
    const id = setInterval(() => {
      void refresh(false);
    }, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  const onManualRefresh = () => {
    startTransition(async () => {
      await refresh(true);
    });
  };

  const football = filter === "all" || filter === "football" ? board.football : [];
  const basketball = filter === "all" || filter === "basketball" ? board.basketball : [];
  const totalLive = board.football.length + board.basketball.length;
  const staleProviders = useMemo(() => board.providers.filter((p) => !p.ok || p.stale > 0), [board.providers]);
  const okProviders = board.providers.filter((p) => p.ok);

  return (
    <main className="mx-auto w-full max-w-[1180px] px-4 pb-16 pt-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radio size={16} className="text-[#ff4d5a]" aria-hidden="true" />
            <h1 className="text-[20px] font-extrabold tracking-tight text-[#f4f7fa] sm:text-[24px]">Live intelligence</h1>
            <Pill tone="live">
              <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[#ff4d5a]" aria-hidden="true" />
              {totalLive} LIVE
            </Pill>
          </div>
          <p className="mt-1 max-w-[680px] text-[12px] leading-relaxed text-[#9aa5b1]">
            Real-time in-play engine for football and basketball: score-aware probabilities, momentum, pace and efficiency, plus rotation-aware player projections that re-price as the game moves.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <button type="button" onClick={onManualRefresh} disabled={pending} className="btn btn-primary !px-3 !py-1.5 text-[12px]">
            <RefreshCw size={13} className={pending ? "animate-spin" : ""} aria-hidden="true" />
            {pending ? "Refreshing" : "Refresh now"}
          </button>
          <span className="text-[10.5px] text-[#7e8993]">Fetched {formatTimeIST(board.fetchedAt)} · auto-refresh 30s</span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {(["all", "football", "basketball"] as SportFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`chip ${filter === f ? "chip-active" : ""}`}
            aria-pressed={filter === f}
          >
            {f === "all" ? `All (${totalLive})` : f === "football" ? `Football (${board.football.length})` : `Basketball (${board.basketball.length})`}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-3 rounded-[4px] border border-[#fb7d8a]/30 bg-[#fb7d8a]/10 px-3 py-2 text-[12px] text-[#ffb3bb]">
          Refresh failed ({error}); showing the last good snapshot.
        </p>
      )}

      <div className="card-soft mt-3 p-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10.5px]">
          <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide text-[#9aa5b1]">
            <ShieldCheck size={12} className="text-[#8fe0a2]" aria-hidden="true" /> Data providers
          </span>
          {board.providers.map((pr) => (
            <span key={`${pr.name}-${pr.sport}`} className="inline-flex items-center gap-1 text-[#aebac4]">
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${pr.ok ? (pr.stale > 0 ? "bg-[#f8c35b]" : "bg-[#4ade80]") : "bg-[#fb7d8a]"}`} aria-hidden="true" />
              <span className="mono">{pr.name}</span> {pr.sport} · {pr.ok ? `${pr.matches} live · ${pr.latencyMs}ms${pr.stale ? ` · ${pr.stale} stale` : ""}` : `failed${pr.error ? ` (${pr.error})` : ""}`}
            </span>
          ))}
        </div>
        {board.conflicts.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-[10.5px] text-[#ffd489]">
              <AlertTriangle size={11} className="mr-1 inline" aria-hidden="true" />
              {board.conflicts.length} cross-provider conflict{board.conflicts.length === 1 ? "" : "s"} resolved
            </summary>
            <ul className="mt-1 space-y-0.5 text-[10.5px] text-[#aebac4]">
              {board.conflicts.slice(0, 12).map((c, i) => (
                <li key={i} className="break-words leading-relaxed">• {c.matchId} {c.field}: {c.sources} → chosen {c.chosen}</li>
              ))}
            </ul>
          </details>
        )}
        {staleProviders.length > 0 && (
          <p className="mt-1 text-[10.5px] text-[#ffd489]">
            Stale or failed feeds are excluded from conflict resolution when a fresher source is available.
          </p>
        )}
      </div>

      {filter !== "basketball" && (
        <section className="mt-5" aria-label="Live football">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[13px] font-bold uppercase tracking-[0.14em] text-[#9aa5b1]">Football live</h2>
            <span className="text-[10.5px] text-[#7e8993]">{football.length} match{football.length === 1 ? "" : "es"}</span>
          </div>
          {football.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[#8fa198]">No football matches live right now. The board checks every 30 seconds.</p>
          ) : (
            <div className="space-y-4">
              {football.map((m) => (
                <FootballCard key={m.id} m={m} history={history[m.id] ?? [{ p: m.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      {filter !== "football" && (
        <section className="mt-6" aria-label="Live basketball">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[13px] font-bold uppercase tracking-[0.14em] text-[#9aa5b1]">Basketball live</h2>
            <span className="text-[10.5px] text-[#7e8993]">{basketball.length} game{basketball.length === 1 ? "" : "s"}</span>
          </div>
          {basketball.length === 0 ? (
            <p className="card-soft p-4 text-[12px] text-[#8fa198]">No NBA games live right now. Player projections appear here automatically when a game tips off.</p>
          ) : (
            <div className="space-y-4">
              {basketball.map((g) => (
                <BasketballCard key={g.id} g={g} history={history[g.id] ?? [{ p: g.homeProb }]} />
              ))}
            </div>
          )}
        </section>
      )}

      <p className="mt-6 text-[10.5px] leading-relaxed text-[#687a6f]">
        Live data: {okProviders.length ? okProviders.map((p) => `${p.name} (${p.sport})`).join(", ") : "no provider reachable"}. Probabilities are model estimates, not guarantees; player O/U lines are model-generated half-point lines unless your book shows the same number.
      </p>
    </main>
  );
}
