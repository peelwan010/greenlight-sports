"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "@/lib/basketball";
import type { Selection } from "@/lib/football";
import { formatKickoff, formatTimeIST, pct } from "@/lib/format";
import { splitDashboardWindow } from "@/lib/tab-window";
import { ConsistencyBar, DotList, ProbBar, SectionHead, Sparkbars, Stat, TeamBadge, VerdictPill } from "@/components/ui";

type Tab = "props" | "games";

function StatusStrip({ board, refresh, pending }: { board: BasketballBoard; refresh: () => void; pending: boolean }) {
  return (
    <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
      <span className={`pill ${board.live ? "pill-green" : "pill-trap"}`}>
        {board.live ? <Wifi size={12} /> : <WifiOff size={12} />}
        {board.live ? "Live feed connected" : "Showing snapshot"}
      </span>
      <span className="text-[12px] leading-relaxed text-[var(--faint)]">
        Games &amp; stats fetched {formatTimeIST(board.fetchedAt)} · ratings through {board.ratingsThrough}
      </span>
      <button type="button" className="btn ml-auto" onClick={refresh} disabled={pending}>
        <RefreshCw size={14} className={pending ? "animate-spin" : ""} />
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
          <VerdictPill verdict={p.verdict} small />
          {(p.gapLift ?? 0) >= 0.02 ? (
            <span className="mono rounded-[4px] border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[var(--accent)]">
              usage gap +{Math.round((p.gapLift ?? 0) * 100)}% chance
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[var(--faint)]">
          <span>
            Season hit <span className="mono text-[var(--ink)]">{pct(p.hitSeason.rate)}</span> <span className="text-[var(--faint)]">({p.hitSeason.hits}/{p.hitSeason.n} tracked)</span>
          </span>
          <ConsistencyBar value={p.consistency} />
          {hit ? <span className="text-[var(--faint)]">· {hit}</span> : <span className="text-[var(--faint)]">· Not enough history yet to grade this one</span>}
          {p.hitWithout ? (
            <span className="text-[var(--accent)]">· Hit {p.hitWithout.hits}/{p.hitWithout.n} ({pct(p.hitWithout.rate)}) when a key teammate sat</span>
          ) : null}
        </div>
      </div>
      <div className="ml-auto text-right">
        <div className="mono text-[16px] font-bold leading-none text-[var(--heading)]">{pct(p.prob)}</div>
        <div className="mt-1 text-[10px] uppercase tracking-wider text-[var(--faint)]">chance</div>
      </div>
    </div>
  );
}

function PlayerCard({ player, open, onToggle }: { player: BballPlayer; open: boolean; onToggle: () => void }) {
  const top = player.recommended[0];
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
        </div>
        {top ? (
          <div className="hidden text-right sm:block">
            <VerdictPill verdict={top.verdict} small />
            <div className="mono mt-1 text-[13px] font-semibold text-[var(--ink)]">
              {top.side === "over" ? "O" : "U"}{top.line} {top.statLabel} · {pct(top.prob)}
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
            <div className="label mb-1.5">All lines for {player.name.split(" ").slice(-1)[0]}</div>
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

function GameCard({ game, open, onToggle }: { game: BballGame; open: boolean; onToggle: () => void }) {
  const homePct = game.homeWin;
  const tips = game.topPicks.filter((s) => s.verdict !== "avoid").slice(0, 5);
  return (
    <article className="card overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full flex-wrap items-center gap-3 p-4 text-left hover:bg-white/[0.03]">
        <div className="mono w-[104px] shrink-0 text-[11.5px] leading-tight text-[var(--faint)]">{formatKickoff(game.kickoff)}</div>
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
          <div className="mt-4">
            <div className="label mb-1.5">Game predictions</div>
            <div className="rounded-[4px] border border-white/[0.07]">
              {tips.length ? (
                tips.map((s: Selection) => (
                  <div key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 odd:bg-white/[0.022]">
                    <span className="text-[13.5px] font-semibold text-[var(--heading)]">{s.label}</span>
                    <VerdictPill verdict={s.verdict} small />
                    <span className="mono ml-auto text-[14px] font-bold text-[var(--heading)]">{pct(s.prob)}</span>
                    {s.american ? <span className="mono text-[12px] text-[var(--ink)]">{s.american}</span> : <span className="text-[11px] text-[var(--faint)]">no price</span>}
                  </div>
                ))
              ) : (
                <p className="px-3 py-3 text-[12.5px] text-[var(--faint)]">No game picks meet the consistency bar for this one.</p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

export default function BasketballBoard({
  initial,
  tabMode = "all",
  now,
}: {
  initial: BasketballBoard;
  tabMode?: "all" | "today" | "upcoming";
  now?: number;
}) {
  const [board, setBoard] = useState(initial);
  const [tab, setTab] = useState<Tab>("props");
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      setBoard(await res.json());
    } catch {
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
  const byPlayer = useMemo(() => {
    const m = new Map<string, BballPlayer>();
    for (const p of props) {
      const id = p.playerId ?? `${p.playerName}-${p.team}`;
      if (!m.has(id))
        m.set(id, {
          id, name: p.playerName ?? "Unknown", team: p.team ?? "—", teamName: p.team ?? "", opp: p.opp ?? "—", oppName: p.opp ?? "",
          pos: p.pos ?? "", min: 0, gameId: "", ppg: 0, rpg: 0, apg: 0, recommended: [], allProps: [], dots: [], risks: [],
          minutesLast5: 0, minutesTrend: 0, availability: null, teammatesOut: [],
        });
      m.get(id)!.allProps.push(p);
    }
    return [...m.values()];
  }, [props]);
  const richPlayers = useMemo(
    () => byPlayer.map((stub) => board.players.find((p) => p.id === stub.id) ?? stub),
    [byPlayer, board.players],
  );
  const strongCount = props.filter((p) => p.verdict === "green").length;
  const istDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
  const todayKey = istDay(new Date(clock).toISOString());
  const todayCount = windowedGames.filter((g) => istDay(g.kickoff) === todayKey).length;

  return (
    <>
      <StatusStrip board={board} refresh={refresh} pending={pending} />
      {error && <div className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">{error}</div>}

      <div className="mb-7 flex flex-wrap items-center gap-3">
        <div className="flex gap-1.5">
          {([
            ["props", "Player picks", props.length],
            ["games", "Games", windowedGames.length],
          ] as [Tab, string, number][]).map(([id, label, n]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={`chip ${tab === id ? "chip-active" : ""}`}>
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
            eyebrow="Player picks"
            title={props.length ? `${props.length} player picks worth a look` : "No player picks ready yet"}
            sub={
              props.length
                ? `${strongCount} strong picks where the simulation and the player's real hit rates agree. Teammates-out picks show where a missing player changes who gets the shots. Open any player for every line and the reasoning.`
                : "The NBA feed returned no player picks for today. Hit refresh, or check back closer to tip-off."
            }
          />
          {board.gapEdges?.filter((e) => tabMode === "all" || visibleGameIds.has(e.gameId)).length > 0 && (
            <div className="mb-7 rounded-[4px] border border-[var(--accent)]/30 bg-[var(--accent)]/[0.06] p-5">
              <div className="mono mb-1.5 text-[11px] uppercase tracking-wider text-[var(--accent)]">Teammates out · best picks when a key player sits</div>
              <p className="mb-4 text-[12px] leading-relaxed text-[var(--muted)]">
                The model checks who is out, then measures how each teammate actually played in the games that player missed. These are the picks boosted most by those splits — not just a flat minutes bump.
              </p>
              <div className="space-y-3">
                {board.gapEdges.filter((e) => tabMode === "all" || visibleGameIds.has(e.gameId)).map((e) => (
                  <div key={`${e.playerId}-${e.stat}-${e.line}`} className="rounded-[4px] border border-white/[0.07] bg-black/20 px-3.5 py-3">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className="text-[13.5px] font-semibold text-[var(--heading)]">{e.playerName}</span>
                      <span className="mono text-[12px] text-[var(--accent)]">
                        {e.side === "over" ? "Over" : "Under"} {e.line} {e.statLabel}
                      </span>
                      <span className="mono ml-auto text-[12px] text-[var(--heading)]">{pct(e.prob)} <span className="text-[var(--faint)]">chance</span></span>
                    </div>
                    <div className="mono mt-1.5 text-[11px] leading-relaxed text-[var(--faint)]">
                      {e.team} vs {e.opp} · projection {e.mu.toFixed(1)} (was {e.baselineMu.toFixed(1)} before the gap) · chance before the boost {pct(e.baselineProb)}
                      {e.hitWithout ? ` · hit ${e.hitWithout.hits}/${e.hitWithout.n} in games the teammate sat` : ""}
                    </div>
                    <div className="mt-2 break-words text-[12.5px] leading-relaxed text-[var(--muted)]">{e.reason}</div>
                  </div>
                ))}
              </div>
            </div>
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
          <div className="space-y-3">
            {richPlayers.map((pl) => (
              <PlayerCard key={pl.id} player={pl} open={openId === pl.id} onToggle={() => setOpenId(openId === pl.id ? null : pl.id)} />
            ))}
          </div>
          {!props.length && (
            <div className="card p-8 text-center">
              <p className="text-[15px] font-semibold text-[var(--heading)]">No player picks ready right now</p>
              <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[var(--muted)]">
                Player picks usually appear a few hours before tip-off. Try refresh, or switch to the Games tab for game predictions.
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          <SectionHead
            eyebrow="Game predictions"
            title={
              windowedGames.length
                ? tabMode === "today"
                  ? `${windowedGames.length} live or starting within 12 hours`
                  : tabMode === "upcoming"
                    ? `${windowedGames.length} game${windowedGames.length === 1 ? "" : "s"} in 12–24 hours`
                    : `${windowedGames.length} upcoming game${windowedGames.length === 1 ? "" : "s"}`
                : tabMode === "today"
                  ? "No live or imminent games"
                  : tabMode === "upcoming"
                    ? "No games in 12–24 hours"
                    : "No upcoming games found"
            }
            sub="Simulated games using team strength, with predicted scores and win chances. Open a game to see the picks and the reasoning."
          />
          <div className="space-y-3">
            {windowedGames.map((g) => (
              <GameCard key={g.id} game={g} open={openId === g.id} onToggle={() => setOpenId(openId === g.id ? null : g.id)} />
            ))}
          </div>
          {!windowedGames.length && (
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
