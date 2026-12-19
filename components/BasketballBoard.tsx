"use client";

import { useMemo, useState } from "react";
import { ChevronDown, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { BasketballBoard, BballGame, BballPlayer, PropPick } from "@/lib/basketball";
import type { Selection } from "@/lib/football";
import { formatKickoff, formatTimeIST, pct } from "@/lib/format";
import { ConsistencyBar, DotList, ProbBar, SectionHead, Sparkbars, Stat, TeamBadge, VerdictPill } from "@/components/ui";

type Tab = "props" | "games";

function StatusStrip({ board, refresh, pending }: { board: BasketballBoard; refresh: () => void; pending: boolean }) {
  return (
    <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3">
      <span className={`pill ${board.live ? "pill-green" : "pill-trap"}`}>
        {board.live ? <Wifi size={12} /> : <WifiOff size={12} />}
        {board.live ? "Live feed connected" : "Showing snapshot"}
      </span>
      <span className="text-[12px] leading-relaxed text-[#7e8993]">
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md px-3 py-2.5 odd:bg-white/[0.022] hover:bg-white/[0.04]">
      <div className="min-w-0 flex-1 basis-[46%] sm:basis-auto">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-white">
            {p.side === "over" ? "Over" : "Under"} {p.line} {p.statLabel}
          </span>
          <VerdictPill verdict={p.verdict} small />
          {(p.gapLift ?? 0) >= 0.02 ? (
            <span className="mono rounded-sm border border-[#4ade80]/30 bg-[#4ade80]/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-[#8ef0a4]">
              usage gap +{Math.round((p.gapLift ?? 0) * 100)}% chance
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#7e8993]">
          <span>
            Season hit <span className="mono text-[#c2ced6]">{pct(p.hitSeason.rate)}</span> <span className="text-[#5c666f]">({p.hitSeason.hits}/{p.hitSeason.n} tracked)</span>
          </span>
          <ConsistencyBar value={p.consistency} />
          {hit ? <span className="text-[#5c666f]">· {hit}</span> : <span className="text-[#5c666f]">· Not enough history yet to grade this one</span>}
          {p.hitWithout ? (
            <span className="text-[#8ef0a4]">· Hit {p.hitWithout.hits}/{p.hitWithout.n} ({pct(p.hitWithout.rate)}) when a key teammate sat</span>
          ) : null}
        </div>
      </div>
      <div className="ml-auto text-right">
        <div className="mono text-[16px] font-bold leading-none text-white">{pct(p.prob)}</div>
        <div className="mt-1 text-[10px] uppercase tracking-wider text-[#5c666f]">chance</div>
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
            <span className="truncate text-[14.5px] font-bold text-white">{player.name}</span>
            {player.pos ? <span className="mono text-[10.5px] uppercase tracking-wider text-[#5c666f]">{player.pos}</span> : null}
          </div>
          <div className="mt-0.5 text-[12px] text-[#7e8993]">
            {player.team} vs {player.opp} · {player.min.toFixed(1)} min/g · {player.ppg.toFixed(1)} pts · {player.rpg.toFixed(1)} reb · {player.apg.toFixed(1)} ast
          </div>
        </div>
        {top ? (
          <div className="hidden text-right sm:block">
            <VerdictPill verdict={top.verdict} small />
            <div className="mono mt-1 text-[13px] font-semibold text-[#c2ced6]">
              {top.side === "over" ? "O" : "U"}{top.line} {top.statLabel} · {pct(top.prob)}
            </div>
          </div>
        ) : null}
        <ChevronDown size={16} className={`shrink-0 text-[#5c666f] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="border-t border-white/[0.07] p-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <div className="label mb-2">Per-game</div>
              <div className="flex gap-3">
                <Stat label="Pts" value={player.ppg.toFixed(1)} />
                <Stat label="Reb" value={player.rpg.toFixed(1)} />
                <Stat label="Ast" value={player.apg.toFixed(1)} />
              </div>
              <div className="mt-3">
                <div className="label mb-1">Season shape (pts/reb/ast)</div>
                <Sparkbars values={recent} line={Math.max(...recent) / 2} height={30} />
              </div>
            </div>
            <div>
              <div className="label mb-2">Why the bot likes this line-up</div>
              <DotList items={player.dots.length ? player.dots : ["No standout signals — the numbers look ordinary tonight."]} />
              {player.availability && (
                <div className="mt-3 rounded-md border border-[#f8c35b]/30 bg-[#f8c35b]/[0.08] px-3 py-2 text-[12px] text-[#ffd489]">
                  On the injury report as {player.availability.status} — confirm he is active before tip-off.
                </div>
              )}
              {!player.availability && player.teammatesOut.length > 0 && (
                <div className="mt-3 rounded-md border border-[#4ade80]/25 bg-[#4ade80]/[0.07] px-3 py-2 text-[12px] text-[#b7f5c0]">
                  Usage gap: {player.teammatesOut.slice(0, 3).join(", ")} unavailable — his shots, minutes and lines are adjusted from how he actually played when they sat.
                </div>
              )}
              {player.minutesLast5 > 0 && (
                <div className="mt-2 text-[11.5px] text-[#8a95a0]">
                  {player.minutesLast5.toFixed(1)} minutes per game over his last 5 ({player.minutesTrend >= 0 ? "+" : ""}{(player.minutesTrend * 100).toFixed(0)}% vs season average)
                </div>
              )}
            </div>
            <div>
              <div className="label mb-2">Watch out for</div>
              <DotList tone="amber" items={player.risks.length ? player.risks : ["Nothing flagged — minutes and matchup look normal."]} />
            </div>
          </div>
          <div className="mt-4">
            <div className="label mb-1.5">All lines for {player.name.split(" ").slice(-1)[0]}</div>
            <div className="rounded-lg border border-white/[0.07]">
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
        <div className="mono w-[104px] shrink-0 text-[11.5px] leading-tight text-[#7e8993]">{formatKickoff(game.kickoff)}</div>
        <div className="min-w-0 flex-1 space-y-1.5">
          {[
            { t: game.home, pred: game.predHome, win: homePct },
            { t: game.away, pred: game.predAway, win: 1 - homePct },
          ].map(({ t, pred, win }) => (
            <div key={t.abbr} className="flex items-center gap-2.5">
              <TeamBadge abbr={t.abbr} size={22} />
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-white">{t.name}</span>
              <span className={`mono text-[13px] font-bold ${win >= 0.5 ? "text-[#4ade80]" : "text-[#7e8993]"}`}>{pct(win)}</span>
              <span className="mono w-11 text-right text-[13px] text-[#c2ced6]">{pred.toFixed(1)}</span>
            </div>
          ))}
        </div>
        <div className="hidden w-40 sm:block">
          <ProbBar
            parts={[
              { label: game.away.abbr, value: 1 - homePct, color: "#8fd0ff" },
              { label: game.home.abbr, value: homePct, color: "#4ade80" },
            ]}
            height={6}
          />
          <div className="mono mt-1 text-[10.5px] text-[#5c666f]">proj {game.predTotal.toFixed(1)} total</div>
        </div>
        <ChevronDown size={16} className={`shrink-0 text-[#5c666f] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div className="border-t border-white/[0.07] p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="label mb-2">Why the bot sees it this way</div>
              <DotList items={game.dots.length ? game.dots : ["Even matchup — no strong signal either way."]} />
              {game.intel && (
                <div className="mt-3 grid gap-2 border-t border-white/[0.07] pt-3 text-[12px] leading-relaxed">
                  {([["home", game.intel.home], ["away", game.intel.away]] as const).map(([side, t]) => (
                    <div key={side}>
                      {t.out.length ? (
                        <div className="text-[#ffd489]">{t.team} out: {t.out.map((p) => p.name).join(", ")}</div>
                      ) : (
                        <div className="text-[#b7f5c0]">{t.team}: nobody flagged out or doubtful</div>
                      )}
                      <span className="text-[#8a95a0]">{t.restLabel}{t.congestion === "very_busy" ? " · very busy schedule" : t.congestion === "busy" ? " · busy schedule" : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <div className="label mb-2">Watch out for</div>
              <DotList tone="amber" items={game.risks.length ? game.risks : ["Nothing flagged for this game."]} />
            </div>
          </div>
          <div className="mt-4">
            <div className="label mb-1.5">Game tips</div>
            <div className="rounded-lg border border-white/[0.07]">
              {tips.length ? (
                tips.map((s: Selection) => (
                  <div key={s.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 odd:bg-white/[0.022]">
                    <span className="text-[13.5px] font-semibold text-white">{s.label}</span>
                    <VerdictPill verdict={s.verdict} small />
                    <span className="mono ml-auto text-[14px] font-bold text-white">{pct(s.prob)}</span>
                    {s.american ? <span className="mono text-[12px] text-[#c2ced6]">{s.american}</span> : <span className="text-[11px] text-[#5c666f]">no price</span>}
                  </div>
                ))
              ) : (
                <p className="px-3 py-3 text-[12.5px] text-[#7e8993]">No game tips clear the consistency bar for this one.</p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
}

export default function BasketballBoard({ initial }: { initial: BasketballBoard }) {
  const [board, setBoard] = useState(initial);
  const [tab, setTab] = useState<Tab>("props");
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const props = useMemo(() => board.topPicks.filter((p) => p.verdict !== "avoid"), [board]);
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
  const todayKey = istDay(board.fetchedAt);
  const todayCount = board.games.filter((g) => istDay(g.kickoff) === todayKey).length;

  return (
    <>
      <StatusStrip board={board} refresh={refresh} pending={pending} />
      {error && <div className="mb-5 rounded-[4px] border border-[#f8c35b]/30 bg-[#f8c35b]/[0.08] px-4 py-3 text-[13px] text-[#ffd489]">{error}</div>}

      <div className="mb-7 flex flex-wrap items-center gap-3">
        <div className="flex gap-1.5">
          {([
            ["props", "Player props", props.length],
            ["games", "Games", board.games.length],
          ] as [Tab, string, number][]).map(([id, label, n]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={`chip ${tab === id ? "chip-active" : ""}`}>
              {label}
              <span className={`mono text-[10.5px] ${tab === id ? "text-[#0c1210]/70" : "text-[#5c666f]"}`}>{n}</span>
            </button>
          ))}
        </div>
        <span className="ml-auto text-[12px] text-[#7e8993]">
          Today&apos;s slate: {todayCount} game{todayCount === 1 ? "" : "s"} tip off today (IST)
        </span>
      </div>

      {tab === "props" ? (
        <>
          <SectionHead
            eyebrow="Player engine"
            title={props.length ? `${props.length} prop lines worth a look` : "No prop lines graded yet"}
            sub={
              props.length
                ? `${strongCount} strong tips where the simulation and the player's real hit rates agree. Usage gaps show where a missing teammate changes who eats the shots. Open any player for every line and the reasoning.`
                : "The NBA feed returned no graded lines for today. Hit refresh, or check back closer to tip-off."
            }
          />
          {board.gapEdges?.length > 0 && (
            <div className="mb-7 rounded-[4px] border border-[#4ade80]/30 bg-[#4ade80]/[0.06] p-5">
              <div className="mono mb-1.5 text-[11px] uppercase tracking-wider text-[#4ade80]">Usage gaps · best lines after a teammate sits</div>
              <p className="mb-4 text-[12px] leading-relaxed text-[#9fb3a3]">
                The model checks who is out, then measures how each teammate actually played in the games that player missed. These are the lines lifted most by those splits — not just a flat minutes bump.
              </p>
              <div className="space-y-3">
                {board.gapEdges.map((e) => (
                  <div key={`${e.playerId}-${e.stat}-${e.line}`} className="rounded-[4px] border border-white/[0.07] bg-black/20 px-3.5 py-3">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className="text-[13.5px] font-semibold text-white">{e.playerName}</span>
                      <span className="mono text-[12px] text-[#8ef0a4]">
                        {e.side === "over" ? "Over" : "Under"} {e.line} {e.statLabel}
                      </span>
                      <span className="mono ml-auto text-[12px] text-white">{pct(e.prob)} <span className="text-[#6d7a72]">chance</span></span>
                    </div>
                    <div className="mono mt-1.5 text-[11px] leading-relaxed text-[#6d7a72]">
                      {e.team} vs {e.opp} · projection {e.mu.toFixed(1)} (was {e.baselineMu.toFixed(1)} before the gap) · chance before gap {pct(e.baselineProb)}
                      {e.hitWithout ? ` · hit ${e.hitWithout.hits}/${e.hitWithout.n} in games the teammate sat` : ""}
                    </div>
                    <div className="mt-2 break-words text-[12.5px] leading-relaxed text-[#b7c7ba]">{e.reason}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {board.connections?.length > 0 && (
            <details className="mb-7 rounded-[4px] border border-white/[0.08] bg-white/[0.02] px-4 py-3 sm:px-5">
              <summary className="mono cursor-pointer list-none py-1 text-[11px] uppercase tracking-wider text-[#9aa5b1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4ade80]">
                Next man up · rotation gaps ({board.connections.length})
              </summary>
              <div className="mt-3 space-y-3.5 border-t border-white/[0.07] pt-4">
                {board.connections.map((c, i) => (
                  <div key={`${c.gameId}-${c.outPlayer}-${i}`} className="text-[13px] leading-relaxed">
                    <span className="font-semibold text-white">{c.outPlayer} out → {c.beneficiary} up</span>
                    <div className="mono mt-1 text-[11px] text-[#5c666f]">{c.matchup}</div>
                    <div className="mt-0.5 text-[#b7c2ad]">{c.reason}</div>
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
              <p className="text-[15px] font-semibold text-white">No props graded right now</p>
              <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[#9aa5b1]">
                Lines usually appear a few hours before tip-off. Try refresh, or switch to the Games tab for match-level reads.
              </p>
            </div>
          )}
        </>
      ) : (
        <>
          <SectionHead
            eyebrow="Game engine"
            title={board.games.length ? `${board.games.length} upcoming game${board.games.length === 1 ? "" : "s"}` : "No upcoming games found"}
            sub="Elo-adjusted simulations with projected scores and win probability. Open a game for the tips and the reasoning."
          />
          <div className="space-y-3">
            {board.games.map((g) => (
              <GameCard key={g.id} game={g} open={openId === g.id} onToggle={() => setOpenId(openId === g.id ? null : g.id)} />
            ))}
          </div>
          {!board.games.length && (
            <div className="card p-8 text-center">
              <p className="text-[15px] font-semibold text-white">Nothing scheduled in this window</p>
              <p className="mx-auto mt-2 max-w-md text-[13px] leading-relaxed text-[#9aa5b1]">
                The ESPN feed did not return games for the next few days. Hit refresh later.
              </p>
            </div>
          )}
        </>
      )}

      <details className="mt-12 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
        <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4ade80]">
          How to read this page
        </summary>
        <div className="mt-3 grid gap-x-8 gap-y-2.5 border-t border-white/[0.07] pt-4 text-[12.5px] leading-relaxed text-[#9aa5b1] sm:grid-cols-2">
          <p><span className="font-semibold text-white">Chance %</span> — how often the line comes out in thousands of simulated runs of the player&apos;s night.</p>
          <p><span className="font-semibold text-white">Season hit</span> — how often this player actually cleared the same kind of line in real games this season.</p>
          <p><span className="font-semibold text-[#4ade80]">Strong tip</span> — the simulation and the real hit rates agree, and the line keeps landing game after game.</p>
          <p><span className="font-semibold text-[#f8c35b]">Risky</span> — tempting on paper, but recent games have gone the other way. Treat as a maybe.</p>
        </div>
      </details>
    </>
  );
}
