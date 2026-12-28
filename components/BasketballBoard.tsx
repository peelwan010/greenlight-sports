"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "@/lib/basketball";
import type { Selection } from "@/lib/football";
import { formatKickoff, formatSeasonHistory, formatTimeIST, pct, plainPropReason, plainSelectionReason } from "@/lib/format";
import { splitDashboardWindow } from "@/lib/tab-window";
import { ConsistencyBar, DotList, ProbBar, SectionHead, Sparkbars, Stat, TeamBadge, TierBadge, TopMarketPanel, VerdictPill } from "@/components/ui";
import { pickEdge, sortByEdgeDesc, tierForEdge } from "@/lib/pick-tiers";
import { BasketballPicksView } from "@/components/BasketballPicksView";

type Tab = "props" | "games";

function StatusStrip({ board, refresh, pending }: { board: BasketballBoard; refresh: () => void; pending: boolean }) {
  return (
    <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
      <span className={`pill ${board.live ? "pill-green" : "pill-trap"}`}>
        {board.live ? <Wifi size={12} /> : <WifiOff size={12} />}
        {board.live ? "Live feed connected" : "Showing snapshot"}
      </span>
      <span className="text-[12px] leading-relaxed text-[var(--faint)]">
        {board.refresh?.status === "failed"
          ? `Provider unavailable · ${board.refresh.lastSuccessAt ? `last successful update ${formatTimeIST(board.refresh.lastSuccessAt)}` : "no successful update yet"}`
          : board.refresh?.status === "partial"
            ? `Some providers delayed · ${board.refresh.lastSuccessAt ? `last successful update ${formatTimeIST(board.refresh.lastSuccessAt)}` : "no successful update yet"}`
            : `Games & stats updated ${formatTimeIST(board.refresh?.lastSuccessAt ?? board.fetchedAt)}`}{" "}
        · ratings through {board.ratingsThrough}
      </span>
      <button type="button" className="btn ml-auto" onClick={refresh} disabled={pending}>
        <RefreshCw size={14} className={pending ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
        {pending ? "Fetching latest…" : "Refresh live data"}
      </button>
    </div>
  );
}

function PropRow({ p }: { p: PropPick }) {
  const hit = p.hitLast10.n ? `Hit ${pct(p.hitLast10.rate)} of the time in the last 10 games (${p.hitLast10.hits}/${p.hitLast10.n})` : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[4px] px-3 py-2.5 odd:bg-white/[0.022] hover:bg-white/[0.04]">
      <div className="min-w-0 flex-1 basis-[46%] sm:basis-auto">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-[var(--heading)]">
            {p.side === "over" ? "Over" : "Under"} {p.line} {p.statLabel}
          </span>
          {(() => {
            const seenOn = p.marketVerified
              ? (p.bookmakers && p.bookmakers.length ? p.bookmakers : p.bookmaker ? [p.bookmaker] : [])
              : [];
            return seenOn.length ? (
              <span className="text-[10px] leading-tight text-[var(--faint)]" title="Bookmakers showing this exact line">
                {seenOn.join(" · ")}
              </span>
            ) : null;
          })()}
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
          {(p.gapLift ?? 0) >= 0.02 ? (
            <span className="mono rounded-[4px] border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--accent)]">
              usage gap +{Math.round((p.gapLift ?? 0) * 100)}% chance
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[var(--faint)]">
          {p.marketVerified && p.decimalOdds != null ? (
            <span className="text-[var(--accent)]">
              Verified price {p.decimalOdds.toFixed(2)} decimal · fresh · {p.source ?? "PropLine"}
              {p.quoteTimestamp ? ` · updated ${formatTimeIST(p.quoteTimestamp)}` : ""}
            </span>
          ) : null}
          <span>
            Season hit <span className="mono text-[var(--ink)]">{pct(p.hitSeason.rate)}</span> <span className="text-[var(--faint)]">({p.hitSeason.hits}/{p.hitSeason.n} tracked)</span>
          </span>
          {p.hitPrev ? (
            <span className="text-[var(--faint)]">
              · Last season <span className="mono text-[var(--ink)]">{pct(p.hitPrev.rate)}</span> ({p.hitPrev.hits}/{p.hitPrev.n})
            </span>
          ) : null}
          <ConsistencyBar value={p.consistency} />
          {hit ? <span className="text-[var(--faint)]">· {hit}</span> : <span className="text-[var(--faint)]">· Not enough history yet to grade this one</span>}
          {p.hitWithout ? (
            <span className="text-[var(--accent)]">· Hit {p.hitWithout.hits}/{p.hitWithout.n} ({pct(p.hitWithout.rate)}) when a key teammate sat</span>
          ) : null}
        </div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--muted)]">
          {plainPropReason(p)}
        </p>
      </div>
      <div className="ml-auto text-right">
        <div className="mono text-[16px] font-bold leading-none text-[var(--heading)]">{pct(p.prob)}</div>
        <div className="mt-1 text-[10px] uppercase tracking-wider text-[var(--faint)]">confidence</div>
      </div>
    </div>
  );
}

function PlayerCard({ player, open, onToggle }: { player: BballPlayer; open: boolean; onToggle: () => void }) {
  const top = player.recommended[0];
  const topEdge = top ? pickEdge(top.calibratedProb ?? top.prob, top.decimalOdds) : null;
  const recent = [player.ppg, player.rpg, player.apg];
  return (
    <article className="card overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 p-4 text-left hover:bg-white/[0.03]">
        <TeamBadge abbr={player.team} size={38} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[14.5px] font-bold text-[var(--heading)]">{player.name}</span>
            {player.pos ? <span className="mono text-[10.5px] uppercase tracking-wider text-[var(--faint)]">{player.pos}</span> : null}
          </div>
          <div className="mt-0.5 text-[12px] text-[var(--faint)]">
            {player.team} vs {player.opp} · {player.min.toFixed(1)} min/g · {player.ppg.toFixed(1)} pts · {player.rpg.toFixed(1)} reb · {player.apg.toFixed(1)} ast
          </div>
          {player.projection ? (
            <div className="mt-1 text-[11.5px] text-[var(--muted)]">
              {player.projection.statusLabel} · {player.projection.pts.toFixed(1)} pts / {player.projection.reb.toFixed(1)} reb / {player.projection.ast.toFixed(1)} ast · {player.projection.pra.toFixed(1)} PRA
            </div>
          ) : null}
          {top ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 sm:hidden">
              {top.marketVerified ? <VerdictPill verdict={top.verdict} small /> : <span className="pill pill-neutral" style={{ fontSize: 10, padding: "2px 7px" }}>Projection only</span>}
              {top.marketVerified && top.verdict === "green" && <TierBadge tier={tierForEdge(topEdge)} small />}
              <span className="mono text-[11.5px] font-semibold text-[var(--ink)]">
                {top.side === "over" ? "O" : "U"}{top.line} {top.statLabel} · {pct(top.prob)}
                {topEdge != null ? ` · edge ${topEdge >= 0 ? "+" : ""}${(topEdge * 100).toFixed(1)}%` : ""}
              </span>
            </div>
          ) : null}
        </div>
        {top ? (
          <div className="hidden text-right sm:block">
            <div className="flex items-center justify-end gap-1.5">
              {top.marketVerified ? <VerdictPill verdict={top.verdict} small /> : <span className="pill pill-neutral" style={{ fontSize: 10, padding: "2px 7px" }}>Projection only</span>}
              {top.marketVerified && top.verdict === "green" && <TierBadge tier={tierForEdge(topEdge)} small />}
            </div>
            <div className="mono mt-1 text-[13px] font-semibold text-[var(--ink)]">
              {top.side === "over" ? "O" : "U"}{top.line} {top.statLabel} · {pct(top.prob)}
              {topEdge != null ? ` · edge ${topEdge >= 0 ? "+" : ""}${(topEdge * 100).toFixed(1)}%` : ""}
            </div>
          </div>
        ) : null}
        <ChevronDown size={16} className={`shrink-0 text-[var(--faint)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="border-t border-white/[0.07] p-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <div className="label mb-2">Season average</div>
              <div className="flex gap-3">
                <Stat label="Points" value={player.ppg.toFixed(1)} />
                <Stat label="Rebounds" value={player.rpg.toFixed(1)} />
                <Stat label="Assists" value={player.apg.toFixed(1)} />
              </div>
              <div className="mt-3">
                <div className="label mb-1">Recent games (points / rebounds / assists)</div>
                <Sparkbars values={recent} line={Math.max(...recent) / 2} height={30} />
              </div>
            </div>
            <div>
              <div className="label mb-2">Why we like this pick</div>
              {top && !top.marketVerified ? (
                <div className="mb-3 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-3 py-2 text-[12px] text-[var(--amber)]">
                  Model projection only — no verified bookmaker line or price is available for this player market, so this is not a bet recommendation.
                </div>
              ) : null}
              <DotList items={player.dots.length ? player.dots : ["No standout signals — the numbers look ordinary tonight."]} />
              {player.availability && (
                <div className="mt-3 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-3 py-2 text-[12px] text-[var(--amber)]">
                  On the injury report as {player.availability.status} — confirm he is active before tip-off.
                </div>
              )}
              {!player.availability && player.teammatesOut.length > 0 && (
                <div className="mt-3 rounded-[4px] border border-[var(--accent)]/25 bg-[var(--accent)]/[0.07] px-3 py-2 text-[12px] text-[var(--accent)]">
                  Teammates out: {player.teammatesOut.slice(0, 3).join(", ")} unavailable — his shots, minutes and expected numbers are adjusted from how he actually played when they sat.
                </div>
              )}
              {player.minutesLast5 > 0 && (
                <div className="mt-2 text-[11.5px] text-[var(--muted)]">
                  {player.minutesLast5.toFixed(1)} minutes per game over his last 5 ({player.minutesTrend >= 0 ? "+" : ""}{(player.minutesTrend * 100).toFixed(0)}% vs season average)
                </div>
              )}
            </div>
            <div>
              <div className="label mb-2">What to watch</div>
              <DotList tone="amber" items={player.risks.length ? player.risks : ["Nothing flagged — minutes and matchup look normal."]} />
            </div>
          </div>
          <div className="mt-4">
            <div className="label mb-1.5">
          {player.allProps.some((p) => p.marketVerified) ? "Available bookmaker lines & confidence for" : "All lines for"} {player.name.split(" ").slice(-1)[0]}
        </div>
            <div className="rounded-[4px] border border-white/[0.07]">
              {player.allProps.filter((p) => p.verdict !== "avoid").slice(0, 10).map((p) => (
                <PropRow key={p.key} p={p} />
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function propRank(p: PropPick): number {
  const verdictRank = p.verdict === "green" ? 3 : p.verdict === "lean" ? 2 : p.verdict === "neutral" ? 1 : 0;
  const prob = p.calibratedProb ?? p.prob ?? 0;
  const edge = pickEdge(prob, p.decimalOdds, p.noVigProb) ?? (p.decimalOdds && p.decimalOdds > 1 ? prob - 1 / p.decimalOdds : 0);
  return verdictRank * 1000 + edge * 100 + prob;
}

export function GameCard({ game, open, onToggle, updatedAt, players = [] }: { game: BballGame; open: boolean; onToggle: () => void; updatedAt?: string | null; players?: BballPlayer[] }) {
  const homePct = game.homeWin;
  const tips = game.topPicks.filter((s) => s.verdict !== "avoid").slice(0, 5);
  const detail = game.cardDetail;
  const marketRows = (detail?.markets ?? game.markets).slice(0, 12);
  const topProps = players
    .map((player) => {
      const prop = [...player.allProps]
        .filter(
          (x) =>
            x.verdict !== "avoid" &&
            x.marketVerified === true &&
            x.decimalOdds != null &&
            x.decimalOdds > 1,
        )
        .sort((a, b) => propRank(b) - propRank(a))[0];
      return prop ? { player, prop } : null;
    })
    .filter((x): x is { player: BballPlayer; prop: PropPick } => x !== null)
    .sort((a, b) => propRank(b.prop) - propRank(a.prop))
    .slice(0, 5);
  const statusLabel = game.statusState === "in" ? "LIVE" : game.statusState === "post" ? "Final" : "Scheduled";
  return (
    <article className="card overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={open} className="block w-full p-4 text-left hover:bg-white/[0.03]">
        <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] uppercase tracking-[0.08em]">
          <span className="label">NBA</span>
          <span className={game.statusState === "in" ? "font-semibold text-[var(--red)]" : "text-[var(--faint)]"}>{statusLabel}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="mono w-full text-[11.5px] leading-tight text-[var(--faint)] sm:w-[104px] sm:shrink-0">{formatKickoff(game.kickoff)}</div>
          <div className="min-w-0 flex-1 space-y-1.5">
            {[
              { t: game.home, pred: game.predHome, win: homePct },
              { t: game.away, pred: game.predAway, win: 1 - homePct },
            ].map(({ t, pred, win }) => (
              <div key={t.abbr} className="flex items-center gap-2.5">
                <TeamBadge abbr={t.abbr} size={22} />
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-[var(--heading)]">{t.name}</span>
                <span className={`mono text-[13px] font-bold ${win >= 0.5 ? "text-[var(--accent)]" : "text-[var(--faint)]"}`}>{pct(win)}</span>
                <span className="mono w-11 text-right text-[13px] text-[var(--ink)]">{pred.toFixed(1)}</span>
              </div>
            ))}
          </div>
          <div className="hidden w-40 sm:block">
            <ProbBar
              parts={[
                { label: game.away.abbr, value: 1 - homePct, color: "var(--blue)" },
                { label: game.home.abbr, value: homePct, color: "var(--accent)" },
              ]}
              height={6}
            />
            <div className="mono mt-1 text-[10.5px] text-[var(--faint)]">proj {game.predTotal.toFixed(1)} total</div>
          </div>
          <ChevronDown size={16} className={`shrink-0 text-[var(--faint)] transition-transform ${open ? "rotate-180" : ""}`} />
        </div>
        <div className="mt-3">
          <TopMarketPanel market={game.topMarket} />
        </div>
      </button>
      {open ? (
        <div className="border-t border-white/[0.07] p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="label mb-2">Why we see it this way</div>
              <DotList items={game.dots.length ? game.dots : ["Even matchup — no strong signal either way."]} />
              {game.intel && (
                <div className="mt-3 grid gap-2 border-t border-white/[0.07] pt-3 text-[12px] leading-relaxed">
                  {([["home", game.intel.home], ["away", game.intel.away]] as const).map(([side, t]) => (
                    <div key={side}>
                      {t.out.length ? (
                        <div className="text-[var(--amber)]">{t.team} out: {t.out.map((p) => p.name).join(", ")}</div>
                      ) : (
                        <div className="text-[var(--accent)]">{t.team}: nobody flagged out or doubtful</div>
                      )}
                      <span className="text-[var(--muted)]">{t.restLabel}{t.congestion === "very_busy" ? " · very busy schedule" : t.congestion === "busy" ? " · busy schedule" : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <div className="label mb-2">What to watch</div>
              <DotList tone="amber" items={game.risks.length ? game.risks : ["Nothing flagged for this game."]} />
            </div>
          </div>
          {marketRows.length ? (
            <div className="mt-4">
              <div className="label mb-1.5">Market prices &amp; comparisons</div>
              <div className="rounded-[4px] border border-white/[0.07]">
                {marketRows.map((s: Selection) => (
                  <div key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 odd:bg-white/[0.022]">
                    <span className="text-[12.5px] font-semibold text-[var(--heading)]">{s.label}</span>
                    <span className="mono text-[12px] text-[var(--muted)]">{pct(s.prob)}</span>
                    {s.odds != null ? (
                      <span className="mono ml-auto text-[12px] text-[var(--ink)]">
                        {s.odds.toFixed(2)} {s.american ? `(${s.american})` : ""}
                        {s.bestOdds != null && s.bestOdds > s.odds + 0.005 ? (
                          <span className="ml-1 text-[var(--accent)]">best {s.bestOdds.toFixed(2)}{s.bestProvider ? ` · ${s.bestProvider}` : ""}</span>
                        ) : s.bestProvider ? (
                          <span className="ml-1 text-[var(--faint)]">{s.bestProvider}</span>
                        ) : null}
                      </span>
                    ) : (
                      <span className="ml-auto text-[11px] text-[var(--faint)]">Projection only · no verified price</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <div className="mt-4">
            <div className="label mb-1.5">Game predictions</div>
            <div className="rounded-[4px] border border-white/[0.07]">
              {tips.length ? (
                tips.map((s: Selection) => (
                  <div key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 odd:bg-white/[0.022]">
                    <span className="text-[13.5px] font-semibold text-[var(--heading)]">{s.label}</span>
                    <VerdictPill verdict={s.verdict} small />
                    <span className="mono ml-auto text-[14px] font-bold text-[var(--heading)]">{pct(s.prob)}</span>
                    {s.american ? (
                      <span className="mono text-[12px] text-[var(--ink)]">
                        {s.odds !== null ? `${s.odds.toFixed(2)} ` : ""}
                        <span className="text-[var(--faint)]">({s.american})</span>
                        {s.bestOdds != null && s.bestOdds > (s.odds ?? 0) + 0.005 ? (
                          <span className="ml-1 text-[var(--accent)]">best {s.bestOdds.toFixed(2)}{s.bestProvider ? ` · ${s.bestProvider}` : ""}</span>
                        ) : s.bestProvider ? (
                          <span className="ml-1 text-[var(--faint)]">{s.bestProvider}</span>
                        ) : null}
                      </span>
                    ) : null}
                    <p className="basis-full text-[11.5px] leading-relaxed text-[var(--muted)]">
                      {plainSelectionReason({ label: s.label, prob: s.prob, odds: s.odds, implied: s.implied, edge: s.edge })}
                      {s.hist?.seasons?.length ? (
                        <span className="text-[var(--faint)]"> Season history · {formatSeasonHistory(s.hist.seasons)}</span>
                      ) : null}
                    </p>
                  </div>
                ))
              ) : (
                <p className="px-3 py-3 text-[12.5px] text-[var(--faint)]">No game picks meet the consistency bar for this one.</p>
              )}
            </div>
          </div>
          {topProps.length ? (
            <div className="mt-4">
              <div className="label mb-1.5">Top player props for this game</div>
              <div className="rounded-[4px] border border-white/[0.07]">
                {topProps.map(({ player, prop }) => (
                  <div key={prop.key}>
                    <div className="border-b border-white/[0.05] bg-white/[0.025] px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--faint)]">
                      {player.name} · {player.team}
                    </div>
                    <PropRow p={prop} />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {game.monteCarlo ? (
            <details className="mt-4 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                Monte Carlo simulation details · {game.monteCarlo.samples} runs
              </summary>
              <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
                <div>
                  <div className="label">Home win (sim)</div>
                  <div className="mono mt-1 text-[13px] text-[var(--heading)]">{pct(game.monteCarlo.homeWin)}</div>
                </div>
                <div>
                  <div className="label">Mean margin</div>
                  <div className="mono mt-1 text-[13px] text-[var(--heading)]">{game.monteCarlo.meanMargin > 0 ? "+" : ""}{game.monteCarlo.meanMargin.toFixed(1)}</div>
                </div>
                <div>
                  <div className="label">Mean total</div>
                  <div className="mono mt-1 text-[13px] text-[var(--heading)]">{game.monteCarlo.meanTotal.toFixed(1)}</div>
                </div>
                <div>
                  <div className="label">Total range (10–90%)</div>
                  <div className="mono mt-1 text-[13px] text-[var(--heading)]">{game.monteCarlo.totalP10.toFixed(1)}–{game.monteCarlo.totalP90.toFixed(1)}</div>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-[var(--faint)]">Seeded simulation of the same normal margin/total model, shown for inspection only — the main numbers above use exact probabilities.</p>
            </details>
          ) : null}
          {updatedAt ? (
            <p className="mt-4 text-[11px] text-[var(--faint)]">Data updated {formatTimeIST(updatedAt)}</p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export default function BasketballBoard({
  initial,
  tabMode = "all",
  now,
  embedded = false,
}: {
  initial: BasketballBoard;
  tabMode?: "all" | "today" | "upcoming";
  now?: number;
  embedded?: boolean;
}) {
  const [board, setBoard] = useState(initial);
  const [tab, setTab] = useState<Tab>("props");
  const [statusFilter, setStatusFilter] = useState<"all" | "pre" | "in" | "post">("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [mountedAt] = useState(() => Date.now());
  const [prevInitial, setPrevInitial] = useState(initial);

  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setBoard(initial);
  }

  const clock = Math.max(now ?? 0, tick || mountedAt);

  useEffect(() => {
    if (tabMode === "all") return;
    const timer = setInterval(() => setTick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [tabMode]);

  async function refresh() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/basketball?force=1", { cache: "no-store" });
      if (!res.ok) throw new Error("Live feed request failed");
      const next = (await res.json()) as BasketballBoard;
      setBoard(next);
      const status = next.refresh?.status ?? "success";
      setFeedback(
        status === "success"
          ? { tone: "ok", text: "Updated successfully — showing the latest provider data." }
          : status === "partial"
            ? { tone: "warn", text: "Some providers refreshed. Showing the latest available data for the rest." }
            : { tone: "warn", text: "Refresh failed. Previous data is being displayed." },
      );
    } catch {
      setFeedback({ tone: "warn", text: "Refresh failed. Showing the previous data." });
      setError("Could not reach the live feed. Showing the last snapshot — try again in a moment.");
    } finally {
      setPending(false);
    }
  }

  const windowedGames = useMemo(() => {
    if (tabMode === "all") return board.games;
    const split = splitDashboardWindow(
      board.games.map((g) => ({ ...g, sport: "basketball" as const, completedAt: g.completedAt ?? null })),
      clock,
    );
    const ordered = tabMode === "today" ? [...split.live, ...split.today] : split.upcoming;
    const byId = new Map(board.games.map((g) => [g.id, g]));
    return ordered.map((g) => byId.get(g.id)).filter((g): g is BballGame => Boolean(g));
  }, [board.games, tabMode, clock]);

  const visibleGameIds = useMemo(() => new Set(windowedGames.map((g) => g.id)), [windowedGames]);
  const statusFilteredGames = useMemo(
    () => windowedGames.filter((g) => statusFilter === "all" || g.statusState === statusFilter),
    [windowedGames, statusFilter],
  );
  const playerGame = useMemo(() => new Map(board.players.map((p) => [p.id, p.gameId])), [board.players]);

  const props = useMemo(
    () =>
      board.topPicks.filter((p) => {
        if (p.verdict === "avoid") return false;
        if (tabMode === "all") return true;
        const gid = p.playerId ? playerGame.get(p.playerId) : undefined;
        return Boolean(gid && visibleGameIds.has(gid));
      }),
    [board.topPicks, tabMode, playerGame, visibleGameIds],
  );
  const propEdge = (p: PropPick) => pickEdge(p.calibratedProb ?? p.prob, p.decimalOdds);
  const greenProps = useMemo(
    () => sortByEdgeDesc(props.filter((p) => p.verdict === "green" && p.marketVerified === true), propEdge),
    [props],
  );
  const otherProps = useMemo(() => props.filter((p) => !(p.verdict === "green" && p.marketVerified === true)), [props]);
  const toPlayers = (list: PropPick[]) => {
    const m = new Map<string, BballPlayer>();
    for (const p of list) {
      const id = p.playerId ?? `${p.playerName}-${p.team}`;
      if (!m.has(id))
        m.set(id, {
          id, name: p.playerName ?? "Unknown", team: p.team ?? "—", teamName: p.team ?? "", opp: p.opp ?? "—", oppName: p.opp ?? "",
          pos: p.pos ?? "", min: 0, gameId: "", ppg: 0, rpg: 0, apg: 0, recommended: [], allProps: [], dots: [], risks: [],
          minutesLast5: 0, minutesTrend: 0, availability: null, teammatesOut: [],
        });
      m.get(id)!.allProps.push(p);
    }
    return [...m.values()].map((stub) => board.players.find((p) => p.id === stub.id) ?? stub);
  };
  const richPlayers = toPlayers(greenProps);
  const topPlayers = richPlayers.slice(0, 5);
  const extraGreenPlayers = toPlayers(greenProps.slice(5));
  const morePlayers = toPlayers(otherProps);
  const moreCount = otherProps.length + Math.max(0, greenProps.length - 5);
  const visibleGapEdges = (board.gapEdges ?? []).filter((e) => tabMode === "all" || visibleGameIds.has(e.gameId));
  const istDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
  const todayKey = istDay(new Date(clock).toISOString());
  const todayCount = windowedGames.filter((g) => istDay(g.kickoff) === todayKey).length;

  return (
    <>
      {!embedded && <StatusStrip board={board} refresh={refresh} pending={pending} />}
      {!embedded && feedback && (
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
      {!embedded && error && <div role="alert" className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">{error}</div>}

      <div className="mb-7 flex flex-wrap items-center gap-3">
        <div className="flex gap-1.5">
          {([
            ["props", "Player picks", props.length],
            ["games", "Games", windowedGames.length],
          ] as [Tab, string, number][]).map(([id, label, n]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={`chip ${tab === id ? "chip-active" : ""}`} aria-pressed={tab === id}>
              {label}
              <span className={`mono text-[10.5px] ${tab === id ? "text-[var(--on-accent)]/70" : "text-[var(--faint)]"}`}>{n}</span>
            </button>
          ))}
        </div>
        <span className="ml-auto text-[12px] text-[var(--faint)]">
          Today&apos;s slate: {todayCount} game{todayCount === 1 ? "" : "s"} tip off today (IST)
        </span>
      </div>

      {tab === "props" ? (
        <>
          <SectionHead
            eyebrow="Picks by match"
            title={
              props.length
                ? richPlayers.length
                  ? `${richPlayers.length} strong pick${richPlayers.length === 1 ? "" : "s"}`
                  : "No strong pick right now"
                : "No player picks yet"
            }
            sub={
              props.length
                ? "One main line per player and stat, sorted by biggest edge. Matches start closed — open one to see its picks."
                : `Board updated ${formatTimeIST(board.refresh?.lastSuccessAt ?? board.fetchedAt)}. Picks usually appear a few hours before tip-off.`
            }
          />
          <BasketballPicksView board={board} nowMs={clock} />
          {topPlayers.length + extraGreenPlayers.length + morePlayers.length > 0 && (
            <details className="mt-6 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
              <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                Player cards ({topPlayers.length + extraGreenPlayers.length + morePlayers.length})
              </summary>
              <div className="mt-4 space-y-3">
                {[...topPlayers, ...extraGreenPlayers, ...morePlayers].map((pl) => (
                  <PlayerCard
                    key={pl.id}
                    player={pl}
                    open={openId === pl.id}
                    onToggle={() => setOpenId(openId === pl.id ? null : pl.id)}
                  />
                ))}
              </div>
            </details>
          )}
          {((board.topGaps?.length ?? 0) + (board.experimentalGaps?.length ?? 0)) > 0 && (
            <details className="mb-4 rounded-[4px] border border-white/[0.08] bg-white/[0.02] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                Watch targets · top model gaps ({Math.min(25, (board.topGaps?.length ?? 0) + (board.experimentalGaps?.length ?? 0))}) · select to view
              </summary>
              <ul className="mt-3 space-y-1.5 border-t border-white/[0.07] pt-3">
                {[...(board.topGaps ?? []), ...(board.experimentalGaps ?? [])].slice(0, 25).map((g) => {
                  const priced = g.odds != null && g.odds > 1;
                  return (
                    <li key={g.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[4px] border border-white/[0.06] bg-black/20 px-2.5 py-1.5 text-[11.5px]">
                      {g.experimental && <span className="rounded-[3px] border border-[var(--amber)]/40 px-1 text-[9.5px] uppercase tracking-wide text-[var(--amber)]">Experimental</span>}
                      <span className="font-semibold text-[var(--heading)]">{g.label}</span>
                      {priced && <span className="text-[var(--faint)]">{g.bookmaker ?? g.source}</span>}
                      {priced && <span className="mono text-[var(--ink)]">{g.odds!.toFixed(2)}</span>}
                      <span className="mono text-[var(--muted)]">model {pct(g.modelPct)}</span>
                      {priced && g.marketPct != null && <span className="mono text-[var(--muted)]">market {pct(g.marketPct)}</span>}
                      {priced && g.edge != null && (
                        <span className={`mono font-semibold ${g.edge >= 0 ? "text-[var(--accent)]" : "text-[var(--red)]"}`}>
                          edge {g.edge >= 0 ? "+" : ""}{(g.edge * 100).toFixed(1)}pp
                        </span>
                      )}
                      {priced && g.quoteAgeSec != null && (
                        <span className="mono text-[var(--faint)]">{Math.round(g.quoteAgeSec / 60)}m old</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}
          {(board.buyTargets?.length ?? 0) > 0 && (
            <details className="mb-7 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.05] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--amber)]">
                Buy targets · no real line offered ({board.buyTargets.length})
              </summary>
              <p className="mt-1 mb-2 text-[12px] text-[var(--muted)]">
                Lines worth watching if a bookmaker offers them — no real line exists yet.
              </p>
              <ul className="space-y-1.5 border-t border-white/[0.07] pt-3">
                {board.buyTargets.slice(0, 40).map((t) => (
                  <li key={`${t.playerId}-${t.stat}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-snug">
                    <span className="font-semibold text-[var(--heading)]">{t.playerName}</span>
                    <span className="text-[var(--faint)]">{t.statLabel} · {t.team} vs {t.opp}</span>
                    <span className="mono text-[var(--amber)]">
                      {[
                        t.over ? `Over ${t.over.line} at ${t.over.minOdds.toFixed(2)}+` : null,
                        t.under ? `Under ${t.under.line} at ${t.under.minOdds.toFixed(2)}+` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {board.coverage && (
            <details className="mb-7 rounded-[4px] border border-white/[0.08] bg-white/[0.02] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--muted)]">
                Odds coverage · {board.coverage.linesFound}/{board.coverage.playersProjected} players with lines · {board.coverage.matchCoverage?.withLines ?? 0}/{board.coverage.matchCoverage?.games ?? 0} games with lines
              </summary>
              <div className="mt-3 space-y-2 border-t border-white/[0.07] pt-3 text-[11.5px] text-[var(--muted)]">
                {(board.coverage.sources ?? []).map((s) => (
                  <div key={`${s.source}-${s.sport}`} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold text-[var(--heading)]">{s.source}</span>
                    <span className={s.ok ? "text-[var(--accent)]" : "text-[var(--red)]"}>{s.ok ? "ok" : "failed"}</span>
                    <span className="mono">{s.marketsFound ?? 0} markets · {s.players ?? 0} players</span>
                    {s.error && <span className="text-[var(--red)]">{s.error}</span>}
                  </div>
                ))}
                {(board.coverage.playerCoverage?.reasons ?? []).slice(0, 8).map((r, i) => (
                  <div key={`pr-${i}`}>
                    <span className="mono text-[var(--ink)]">{r.count}×</span> {r.reason}
                    {r.examples?.length ? <span className="text-[var(--faint)]"> ({r.examples.join(", ")})</span> : null}
                  </div>
                ))}
                {(board.coverage.matchCoverage?.reasons ?? []).slice(0, 4).map((r, i) => (
                  <div key={`mr-${i}`}>
                    <span className="mono text-[var(--ink)]">{r.count}×</span> {r.reason}
                  </div>
                ))}
              </div>
            </details>
          )}
          {visibleGapEdges.length > 0 && (
            <details className="mb-4 rounded-[4px] border border-[var(--accent)]/30 bg-[var(--accent)]/[0.06] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                Teammates out · boosted picks ({visibleGapEdges.length}) · select to view
              </summary>
              <div className="mt-3 space-y-2 border-t border-white/[0.07] pt-3">
                {visibleGapEdges.map((e) => (
                  <details key={`${e.playerId}-${e.stat}-${e.line}`} className="rounded-[4px] border border-white/[0.07] bg-black/20 px-3 py-2">
                    <summary className="cursor-pointer list-none text-[12.5px] leading-snug">
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[var(--faint)]">{e.missing.slice(0, 2).join(", ")} out →</span>
                        <span className="font-semibold text-[var(--heading)]">{e.playerName}</span>
                        <span className="mono text-[var(--accent)]">
                          {e.side === "over" ? "Over" : "Under"} {e.line} {e.statLabel}
                        </span>
                      </span>
                      <span className="mono mt-0.5 block text-[11px] text-[var(--muted)]">
                        {e.baselineMu.toFixed(1)} → {e.mu.toFixed(1)}
                        {e.hitWithout ? ` · hit ${e.hitWithout.hits}/${e.hitWithout.n}` : ""}
                      </span>
                    </summary>
                    <div className="mono mt-2 border-t border-white/[0.07] pt-2 text-[11px] leading-relaxed text-[var(--faint)]">
                      {e.team} vs {e.opp} · chance {pct(e.prob)} (was {pct(e.baselineProb)})
                    </div>
                    <div className="mt-1 break-words text-[12.5px] leading-relaxed text-[var(--muted)]">{e.reason}</div>
                  </details>
                ))}
              </div>
            </details>
          )}
          {board.connections?.filter((c) => tabMode === "all" || visibleGameIds.has(c.gameId)).length > 0 && (
            <details className="mb-7 rounded-[4px] border border-white/[0.08] bg-white/[0.02] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                Next man up · rotation gaps ({board.connections.length})
              </summary>
              <div className="mt-3 space-y-3.5 border-t border-white/[0.07] pt-4">
                {board.connections.filter((c) => tabMode === "all" || visibleGameIds.has(c.gameId)).map((c, i) => (
                  <div key={`${c.gameId}-${c.outPlayer}-${i}`} className="text-[13px] leading-relaxed">
                    <span className="font-semibold text-[var(--heading)]">{c.outPlayer} out → {c.beneficiary} up</span>
                    <div className="mono mt-1 text-[11px] text-[var(--faint)]">{c.matchup}</div>
                    <div className="mt-0.5 text-[var(--muted)]">{c.reason}</div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      ) : (
        <>
          <SectionHead
            eyebrow="Game predictions"
            title={
              statusFilteredGames.length
                ? tabMode === "today"
                  ? `${statusFilteredGames.length} live or starting within 12 hours`
                  : tabMode === "upcoming"
                    ? `${statusFilteredGames.length} game${statusFilteredGames.length === 1 ? "" : "s"} in 12–24 hours`
                    : `${statusFilteredGames.length} upcoming game${statusFilteredGames.length === 1 ? "" : "s"}`
                : tabMode === "today"
                  ? "No live or imminent games"
                  : tabMode === "upcoming"
                    ? "No games in 12–24 hours"
                    : "No upcoming games found"
            }
            sub="Simulated games using team strength, with predicted scores and win chances. Open a game to see the picks and the reasoning."
          />
          <div className="mb-4 flex flex-wrap items-center gap-1.5">
            {([
              ["all", "All", windowedGames.length],
              ["pre", "Pregame", windowedGames.filter((g) => g.statusState === "pre").length],
              ["in", "Live", windowedGames.filter((g) => g.statusState === "in").length],
              ["post", "Finished", windowedGames.filter((g) => g.statusState === "post").length],
            ] as const).map(([id, label, n]) => (
              <button key={id} type="button" onClick={() => setStatusFilter(id)} className={`chip ${statusFilter === id ? "chip-active" : ""}`} aria-pressed={statusFilter === id}>
                {label}
                <span className={`mono text-[10.5px] ${statusFilter === id ? "text-[var(--on-accent)]/70" : "text-[var(--faint)]"}`}>{n}</span>
              </button>
            ))}
          </div>
          <div className="space-y-3">
            {statusFilteredGames.map((g) => (
              <GameCard key={g.id} game={g} open={openId === g.id} onToggle={() => setOpenId(openId === g.id ? null : g.id)} updatedAt={board.fetchedAt} players={board.players.filter((p) => p.gameId === g.id)} />
            ))}
          </div>
          {!statusFilteredGames.length && (
            <div className="card p-8 text-center">
              <p className="text-[15px] font-semibold text-[var(--heading)]">Nothing scheduled in this window</p>
              <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[var(--muted)]">
                The ESPN feed did not return games for the next few days. Hit refresh later.
              </p>
            </div>
          )}
        </>
      )}

      <details className="mt-12 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
        <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
          How to read this page
        </summary>
        <div className="mt-3 grid gap-x-8 gap-y-2.5 border-t border-white/[0.07] pt-4 text-[12.5px] leading-relaxed text-[var(--muted)] sm:grid-cols-2">
          <p><span className="font-semibold text-[var(--heading)]">Chance %</span> — how often the line comes out in thousands of simulated runs of the player&apos;s night.</p>
          <p><span className="font-semibold text-[var(--heading)]">Season hit</span> — how often this player actually cleared the same kind of line in real games this season.</p>
          <p><span className="font-semibold text-[var(--accent)]">Strong pick</span> — the simulation and the player&apos;s real hit rate agree, and the line keeps landing game after game.</p>
          <p><span className="font-semibold text-[var(--amber)]">Risky</span> — tempting on paper, but recent games have gone the other way. Treat as a maybe.</p>
        </div>
      </details>
    </>
  );
}
