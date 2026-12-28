"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { BasketballBoard, BballGame, PropPick } from "@/lib/basketball";
import { formatKickoff, formatTimeIST, pct } from "@/lib/format";
import { isFreshPrice } from "@/lib/pick-tiers";

import { StaleNote, isBoardStale, rowFor, type PicksColumnRow } from "@/components/PicksColumns";
import { DotList } from "@/components/ui";
import { setOpen, setVisibleIds, usePicksOpen } from "@/components/picks-open-state";

export const BASKETBALL_PICKS_SCOPE = "basketball-picks";

type PickKind = "prop" | "game";
type PickTag = "green" | "lean" | "potential";

interface MatchPickRow extends PicksColumnRow {
  kind: PickKind;
  who: string;
  tag: PickTag;
}

interface CardData {
  id: string;
  kickoff: string;
  statusState: string;
  home: { name: string; abbr?: string | null };
  away: { name: string; abbr?: string | null };
  rows: MatchPickRow[];
  hideLive: boolean;
  game: BballGame;
}

type PickFilter = "all" | "prop" | "game";

const FILTERS: { key: PickFilter; label: string }[] = [
  { key: "all", label: "All picks" },
  { key: "prop", label: "Player props" },
  { key: "game", label: "Game lines" },
];

function edgeOf(row: PicksColumnRow): number {
  return row.edge ?? -Number.MAX_VALUE;
}

function confidenceOf(row: PicksColumnRow): number {
  return row.modelPct ?? -Number.MAX_VALUE;
}

function modelProbOf(p: PropPick): number {
  return typeof p.calibratedProb === "number" && Number.isFinite(p.calibratedProb) ? p.calibratedProb : p.prob;
}

/** Two-way no-vig probability from the real over/under quotes of the same line, when the feed omits noVigProb. */
function twoWayNoVig(p: PropPick, index: Map<string, PropPick>): number | null {
  if (p.noVigProb != null && Number.isFinite(p.noVigProb)) return p.noVigProb;
  if (p.decimalOdds == null || p.decimalOdds <= 1) return null;
  const otherSide = p.side === "over" ? "under" : "over";
  const other = index.get(`${p.playerId}|${p.stat}|${p.line}|${otherSide}`);
  if (!other || other.marketVerified !== true || other.decimalOdds == null || other.decimalOdds <= 1) return null;
  const inv = 1 / p.decimalOdds;
  const invOther = 1 / other.decimalOdds;
  return inv / (inv + invOther);
}

function statusText(state: string): string | null {
  if (state === "in") return "Live";
  if (state === "post") return "Final";
  return null;
}

function tagClass(tag: PickTag): string {
  if (tag === "green") return "pill pill-green";
  if (tag === "lean") return "pill pill-lean";
  return "pill pill-neutral";
}

function tagLabel(tag: PickTag): string {
  if (tag === "green") return "Green";
  if (tag === "lean") return "Lean";
  return "Potential";
}

function PickTagPill({ tag }: { tag: PickTag }) {
  return (
    <span className={tagClass(tag)} style={{ fontSize: 10, padding: "2px 7px" }}>
      {tagLabel(tag)}
    </span>
  );
}

function PickLine({ row }: { row: MatchPickRow }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-[4px] border border-white/[0.06] bg-black/20 px-2.5 py-1.5 text-[12px] leading-snug">
      <PickTagPill tag={row.tag} />
      {row.kind === "prop" ? (
        <>
          <span className="font-semibold text-[var(--heading)]">{row.who}</span>
          <span className="text-[var(--ink)]">{row.selection}</span>
        </>
      ) : (
        <span className="font-semibold text-[var(--heading)]">{row.selection}</span>
      )}
      <span className="mono ml-auto flex items-baseline gap-2 text-[11.5px]">
        <span className="text-[var(--heading)]">{row.modelPct != null ? pct(row.modelPct / 100) : "—"}</span>
        {row.odds != null && <span className="text-[var(--faint)]">{row.odds.toFixed(2)}</span>}
      </span>
    </div>
  );
}

interface ShortcutRow {
  key: string;
  matchId: string;
  matchLabel: string;
  kickoff: string;
  row: MatchPickRow;
}

function ShortcutCard({ title, rows, onJump }: { title: string; rows: ShortcutRow[]; onJump: (id: string) => void }) {
  return (
    <div className="rounded-[6px] border border-white/[0.08] bg-white/[0.02] p-3">
      <div className="label mb-2">{title}</div>
      {rows.length === 0 ? (
        <p className="text-[12px] text-[var(--muted)]">No strong pick with a fresh, verified price right now.</p>
      ) : (
        <div className="space-y-1.5">
          {rows.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => onJump(s.matchId)}
              className="block w-full rounded-[4px] border border-white/[0.06] bg-black/20 px-2.5 py-1.5 text-left transition-colors hover:border-white/20 hover:bg-white/[0.04]"
            >
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-snug">
                <PickTagPill tag={s.row.tag} />
                {s.row.kind === "prop" ? (
                  <>
                    <span className="font-semibold text-[var(--heading)]">{s.row.who}</span>
                    <span className="text-[var(--ink)]">{s.row.selection}</span>
                  </>
                ) : (
                  <span className="font-semibold text-[var(--heading)]">{s.row.selection}</span>
                )}
                <span className="mono ml-auto text-[11.5px] text-[var(--heading)]">
                  {s.row.modelPct != null ? pct(s.row.modelPct / 100) : "—"}
                </span>
                {s.row.odds != null && <span className="mono text-[11.5px] text-[var(--faint)]">{s.row.odds.toFixed(2)}</span>}
              </span>
              <span className="mt-0.5 block text-[10.5px] text-[var(--faint)]">
                {s.matchLabel} · {formatKickoff(s.kickoff)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Basketball picks by match: one card per game with its player props, game lines,
 * prediction and reasoning together. Picks stay visible without opening the card.
 */
export function BasketballPicksView({
  board,
  nowMs,
  games,
}: {
  board: BasketballBoard;
  nowMs: number;
  games?: BballGame[];
}) {
  const updatedAt = board.refresh?.lastSuccessAt ?? board.fetchedAt;
  const stale = isBoardStale(updatedAt, nowMs);
  const [filter, setFilter] = useState<PickFilter>("all");
  const openMap = usePicksOpen(BASKETBALL_PICKS_SCOPE);

  const cards = useMemo<CardData[]>(() => {
    const gameList = games ?? board.games;
    const gameOfPlayer = new Map<string, string>();
    const playerById = new Map<string, BasketballBoard["players"][number]>();
    const playersByGame = new Map<string, BasketballBoard["players"]>();
    const propIndex = new Map<string, PropPick>();
    for (const pl of board.players) {
      gameOfPlayer.set(pl.id, pl.gameId);
      playerById.set(pl.id, pl);
      const list = playersByGame.get(pl.gameId) ?? [];
      list.push(pl);
      playersByGame.set(pl.gameId, list);
      for (const p of pl.allProps) propIndex.set(`${p.playerId}|${p.stat}|${p.line}|${p.side}`, p);
    }

    const experimentalKeys = new Set(
      (board.experimentalGaps ?? [])
        .filter((g) => g.experimental)
        .map((g) => `${g.playerName ?? ""}|${g.stat}|${g.line}|${g.side}`),
    );

    const out: CardData[] = [];
    for (const g of gameList) {
      const hideLive = stale && g.statusState === "in";
      const rows: MatchPickRow[] = [];
      if (!hideLive) {
        const propCandidates = new Map<string, PropPick>();
        const add = (p: PropPick) => {
          if (p.verdict !== "green" && p.verdict !== "lean") return;
          if (p.marketVerified !== true || p.decimalOdds == null) return;
          const player = p.playerId ? playerById.get(p.playerId) : undefined;
          if (player?.availability && player.availability.status !== "probable") return;
          const k = `${p.playerId}|${p.stat}|${p.line}|${p.side}`;
          if (!propCandidates.has(k)) propCandidates.set(k, p);
        };
        for (const pl of playersByGame.get(g.id) ?? []) for (const p of pl.allProps) add(p);
        for (const p of board.topPicks ?? []) {
          if (!p.playerId || !p.stat) continue;
          if (gameOfPlayer.get(p.playerId) === g.id) add(p);
        }

        // One main line per player and stat: the bookmaker main line when tagged, else the strongest line.
        const groups = new Map<string, PropPick[]>();
        for (const p of propCandidates.values()) {
          const gk = `${p.playerId}|${p.stat}`;
          const list = groups.get(gk) ?? [];
          list.push(p);
          groups.set(gk, list);
        }
        for (const list of groups.values()) {
          const tagged = list.filter((p) => p.isMainLine === true);
          const pool = tagged.length > 0 ? tagged : list;
          pool.sort((a, b) => {
            const v = (x: PropPick) => (x.verdict === "green" ? 1 : 0);
            return v(b) - v(a) || modelProbOf(b) - modelProbOf(a);
          });
          const p = pool[0];
          const noVig = twoWayNoVig(p, propIndex);
          const fresh = isFreshPrice(p.decimalOdds, p.quoteTimestamp ?? p.quoteRetrievedAt ?? updatedAt, nowMs);
          const row = rowFor(
            {
              id: `${g.id}:${p.key}:${p.playerId ?? p.playerName ?? ""}`,
              selection: `${p.side === "over" ? "Over" : "Under"} ${p.line} ${p.statLabel}`,
              stat: p.playerName ?? null,
              context: `${g.home.short} vs ${g.away.short}`,
              odds: p.decimalOdds,
              modelPct: modelProbOf(p) * 100,
              marketPct: noVig != null ? noVig * 100 : null,
              experimental: experimentalKeys.has(`${p.playerName ?? ""}|${p.stat}|${p.line}|${p.side}`),
            },
            fresh,
          );
          rows.push({
            ...row,
            kind: "prop",
            who: p.playerName ?? p.statLabel,
            tag: p.verdict === "green" ? "green" : "lean",
          });
        }

        // Team markets (moneyline / spread / total) attached to the game.
        let gameLineCount = 0;
        for (const s of g.topPicks ?? []) {
          if (s.marketVerified !== true || s.odds == null || s.bestNoVigProb == null) continue;
          if (s.verdict !== "green" && s.verdict !== "lean") continue;
          const model = s.calibratedProb || s.prob;
          const fresh = isFreshPrice(s.odds, s.providerTimestamp ?? updatedAt, nowMs);
          const row = rowFor(
            {
              id: `${g.id}:${s.key}`,
              selection: s.shortLabel || s.label,
              stat: s.group,
              context: `${g.home.short} vs ${g.away.short}`,
              odds: s.odds,
              modelPct: model * 100,
              marketPct: s.bestNoVigProb * 100,
            },
            fresh,
          );
          rows.push({
            ...row,
            kind: "game",
            who: s.group,
            tag: s.verdict === "green" ? "green" : "lean",
          });
          gameLineCount++;
        }

        // No strong game-line pick: still show the strongest qualified pre-match market as a potential line.
        const tm = g.topMarket;
        if (gameLineCount === 0 && tm && tm.odds != null) {
          const market = g.cardDetail?.markets?.find((m) => m.label === tm.selection || m.key === tm.selection);
          const noVig = market?.bestNoVigProb ?? null;
          const fresh = isFreshPrice(tm.odds, tm.quoteTimestamp ?? updatedAt, nowMs);
          const row = rowFor(
            {
              id: `${g.id}:topMarket:${tm.group}:${tm.selection}`,
              selection: tm.selection,
              stat: tm.group,
              context: `${g.home.short} vs ${g.away.short}`,
              odds: tm.odds,
              modelPct: tm.modelProb * 100,
              marketPct: noVig != null ? noVig * 100 : null,
            },
            fresh,
          );
          rows.push({ ...row, kind: "game", who: tm.group, tag: "potential" });
        }
      }

      rows.sort((a, b) => confidenceOf(b) - confidenceOf(a) || edgeOf(b) - edgeOf(a));
      out.push({
        id: g.id,
        kickoff: g.kickoff,
        statusState: g.statusState,
        home: { name: g.home.short, abbr: g.home.abbr },
        away: { name: g.away.short, abbr: g.away.abbr },
        rows,
        hideLive,
        game: g,
      });
    }
    return out;
  }, [board, updatedAt, nowMs, stale, games]);

  const idsKey = cards.map((c) => c.id).join("|");
  useEffect(() => {
    setVisibleIds(BASKETBALL_PICKS_SCOPE, idsKey ? idsKey.split("|") : []);
  }, [idsKey]);

  function jumpToMatch(id: string) {
    setOpen(BASKETBALL_PICKS_SCOPE, id, true);
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        document.getElementById(`match-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }

  if (cards.length === 0) {
    return <p className="text-[13px] text-[var(--muted)]">No matches in this view.</p>;
  }

  const allShortcutRows: ShortcutRow[] = cards.flatMap((c) =>
    c.rows
      .filter((r) => r.tag !== "potential")
      .map((row) => ({
        key: `${c.id}:${row.id}`,
        matchId: c.id,
        matchLabel: `${c.home.name} vs ${c.away.name}`,
        kickoff: c.kickoff,
        row,
      })),
  );

  const confident = [...allShortcutRows]
    .sort((a, b) => (b.row.modelPct ?? 0) - (a.row.modelPct ?? 0))
    .slice(0, 5);
  const confidentKeys = new Set(confident.map((s) => s.key));
  const bestValue = [...allShortcutRows]
    .filter((s) => !confidentKeys.has(s.key) && s.row.edge != null)
    .sort((a, b) => (b.row.edge ?? 0) - (a.row.edge ?? 0))
    .slice(0, 5);

  const visibleCards = cards
    .map((c) => ({
      card: c,
      rows: filter === "all" ? c.rows : c.rows.filter((r) => r.kind === filter),
    }))
    .filter(({ card, rows }) => filter === "all" || rows.length > 0 || card.hideLive);
  const totalPicks = visibleCards.reduce((sum, v) => sum + v.rows.length, 0);

  return (
    <div className="picks-main">
      <StaleNote at={updatedAt} nowMs={nowMs} />

      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="text-[13px] font-semibold text-[var(--heading)]">Top picks today</h2>
          <span className="text-[11px] text-[var(--faint)]">Tap a pick to open its match</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ShortcutCard title="Most confident" rows={confident} onJump={jumpToMatch} />
          <ShortcutCard title="Best value" rows={bestValue} onJump={jumpToMatch} />
        </div>
      </section>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`chip ${filter === f.key ? "chip-active" : ""}`}
              aria-pressed={filter === f.key}
            >
              {f.label}
            </button>
          ))}
        </div>
        <span className="ml-auto text-[11.5px] text-[var(--faint)]">
          {visibleCards.length} match{visibleCards.length === 1 ? "" : "es"} · {totalPicks} pick{totalPicks === 1 ? "" : "s"} · updated {formatTimeIST(updatedAt)}
        </span>
      </div>

      <section>
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="text-[13px] font-semibold text-[var(--heading)]">All matches</h2>
          <span className="text-[11px] text-[var(--faint)]">Everything for a match stays inside its card</span>
        </div>

        {visibleCards.length === 0 ? (
          <p className="text-[13px] text-[var(--muted)]">No {filter === "prop" ? "player prop" : filter === "game" ? "game line" : ""} picks in this view.</p>
        ) : (
          <div className="space-y-3">
            {visibleCards.map(({ card: c, rows }) => {
              const isOpen = Boolean(openMap[c.id]);
              const preview = rows.slice(0, 3);
              const propRows = rows.filter((r) => r.kind === "prop");
              const gameRows = rows.filter((r) => r.kind === "game");
              const status = statusText(c.statusState);
              const game = c.game;
              const hw = typeof game.homeWin === "number" && Number.isFinite(game.homeWin) ? game.homeWin : null;
              const favName = hw == null ? null : hw >= 0.5 ? game.home.short : game.away.short;
              const favProb = hw == null ? null : hw >= 0.5 ? hw : 1 - hw;
              const boosted = (board.gapEdges ?? []).filter((e) => e.gameId === c.id);
              const connections = (board.connections ?? []).filter((x) => x.gameId === c.id);
              return (
                <article key={c.id} id={`match-${c.id}`} className="card scroll-mt-24 overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpen(BASKETBALL_PICKS_SCOPE, c.id, !isOpen)}
                    className="block w-full px-4 py-3.5 text-left sm:px-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div>
                        <div className="text-[14px] font-semibold text-[var(--heading)]">
                          {c.home.name} <span className="font-normal text-[var(--faint)]">vs</span> {c.away.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--faint)]">
                          {formatKickoff(c.kickoff)}
                          {status ? ` · ${status}` : ""}
                        </div>
                      </div>
                      <div className="text-right text-[11px] text-[var(--faint)]">
                        {rows.length} pick{rows.length === 1 ? "" : "s"}
                      </div>
                    </div>

                    {c.hideLive ? (
                      <p className="mt-2 text-[12px] text-[var(--amber)]">Live pick hidden — board data is stale.</p>
                    ) : rows.length === 0 ? (
                      <p className="mt-2 text-[12px] text-[var(--muted)]">No verified pick in this match yet.</p>
                    ) : (
                      <div className="mt-2.5 space-y-1.5">
                        {preview.map((r) => (
                          <PickLine key={r.id} row={r} />
                        ))}
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center justify-between text-[11.5px] font-semibold text-[var(--accent)]">
                      <span>
                        {isOpen
                          ? "Hide picks & details"
                          : rows.length > 3
                            ? `Show all ${rows.length} picks & details`
                            : "Show details"}
                      </span>
                      <ChevronDown className={`h-4 w-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                    </div>
                  </button>

                  {isOpen && (
                    <div className="space-y-4 border-t border-white/[0.07] px-4 py-4 sm:px-5">
                      <div className="grid gap-2 sm:grid-cols-3">
                        <div className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
                          <div className="label mb-1">Game prediction</div>
                          {favName && favProb != null ? (
                            <div className="text-[13px] font-semibold text-[var(--heading)]">
                              {favName} win {Math.round(favProb * 100)}%
                            </div>
                          ) : (
                            <div className="text-[13px] text-[var(--muted)]">No prediction yet</div>
                          )}
                          <div className="mono mt-1 text-[11px] text-[var(--faint)]">
                            Projected {game.home.short} {game.predHome.toFixed(0)}–{game.predAway.toFixed(0)} {game.away.short}
                          </div>
                        </div>
                        <div className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
                          <div className="label mb-1">Player props</div>
                          <div className="mono text-[18px] font-semibold leading-none text-[var(--heading)]">{propRows.length}</div>
                          <div className="mt-1 text-[11px] text-[var(--faint)]">model picks with a verified price</div>
                        </div>
                        <div className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
                          <div className="label mb-1">Game lines</div>
                          <div className="mono text-[18px] font-semibold leading-none text-[var(--heading)]">{gameRows.length}</div>
                          <div className="mt-1 text-[11px] text-[var(--faint)]">moneyline, spread and total</div>
                        </div>
                      </div>

                      {game.intel && (
                        <div className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
                          <div className="label mb-1">Player availability</div>
                          {([game.intel.home, game.intel.away]).map((t) => (
                            <div key={t.team} className="text-[12px] leading-relaxed">
                              {t.out.length > 0 ? (
                                <span className="text-[var(--amber)]">
                                  {t.team} out: {t.out.map((p) => p.name).join(", ")}
                                </span>
                              ) : (
                                <span className="text-[var(--accent)]">{t.team}: nobody flagged out</span>
                              )}
                              {t.doubtful.length > 0 && (
                                <span className="text-[var(--amber)]"> · doubtful: {t.doubtful.map((p) => p.name).join(", ")}</span>
                              )}
                              {t.questionable.length > 0 && (
                                <span className="text-[var(--muted)]"> · questionable: {t.questionable.map((p) => p.name).join(", ")}</span>
                              )}
                              {t.probable.length > 0 && (
                                <span className="text-[var(--muted)]"> · probable: {t.probable.map((p) => p.name).join(", ")}</span>
                              )}
                              <span className="text-[var(--faint)]">
                                {" "}· {t.injuries.length ? "non-probable players are left out of picks" : "no injury report"}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {boosted.length > 0 && (
                        <div>
                          <div className="label mb-2">Teammates out · boosted picks ({boosted.length})</div>
                          <div className="space-y-1.5">
                            {boosted.map((e) => (
                              <div
                                key={`${e.playerId}:${e.stat}:${e.line}:${e.side}`}
                                className="rounded-[4px] border border-[var(--accent)]/25 bg-[var(--accent)]/[0.05] px-3 py-2 text-[12px] leading-relaxed"
                              >
                                <div>
                                  <span className="text-[var(--faint)]">{e.missing.slice(0, 2).join(", ")} out → </span>
                                  <span className="font-semibold text-[var(--heading)]">{e.playerName}</span>{" "}
                                  <span className="mono text-[var(--accent)]">
                                    {e.side === "over" ? "Over" : "Under"} {e.line} {e.statLabel}
                                  </span>
                                </div>
                                <div className="mono mt-0.5 text-[11px] text-[var(--muted)]">
                                  {e.baselineMu.toFixed(1)} → {e.mu.toFixed(1)}
                                  {e.hitWithout ? ` · hit ${e.hitWithout.hits}/${e.hitWithout.n} (${pct(e.hitWithout.rate)}) when a key teammate sat` : ""}
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-[var(--faint)]">{e.reason}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {connections.length > 0 && (
                        <div>
                          <div className="label mb-2">Next man up · rotation gaps ({connections.length})</div>
                          <div className="space-y-1.5">
                            {connections.map((x) => (
                              <div
                                key={`${x.outPlayer}:${x.beneficiary}`}
                                className="rounded-[4px] border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[12px] leading-relaxed"
                              >
                                <div>
                                  <span className="font-semibold text-[var(--heading)]">{x.outPlayer}</span>{" "}
                                  <span className="text-[var(--amber)]">{x.outStatus}</span>{" "}
                                  <span className="text-[var(--faint)]">→</span>{" "}
                                  <span className="font-semibold text-[var(--heading)]">{x.beneficiary}</span>{" "}
                                  <span className="text-[var(--faint)]">({x.beneficiaryTeam})</span>
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-[var(--faint)]">{x.reason}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {propRows.length > 0 && (
                        <div>
                          <div className="label mb-2">Player props ({propRows.length})</div>
                          <div className="space-y-1.5">
                            {propRows.map((r) => (
                              <PickLine key={r.id} row={r} />
                            ))}
                          </div>
                        </div>
                      )}

                      {gameRows.length > 0 && (
                        <div>
                          <div className="label mb-2">Game lines ({gameRows.length})</div>
                          <div className="space-y-1.5">
                            {gameRows.map((r) => (
                              <PickLine key={r.id} row={r} />
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <div className="label mb-2">Why we see it this way</div>
                          <DotList
                            tone="lime"
                            items={game.dots?.length ? game.dots : ["Model projection based on season form and matchup."]}
                          />
                        </div>
                        <div>
                          <div className="label mb-2">What to watch</div>
                          <DotList
                            tone="amber"
                            items={game.risks?.length ? game.risks : ["Nothing flagged for this game."]}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <details className="mt-8 rounded-[4px] border border-white/[0.07] bg-white/[0.015] px-4 py-3 sm:px-5">
        <summary className="label cursor-pointer list-none py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
          How to read this page
        </summary>
        <div className="mt-3 grid gap-x-8 gap-y-2.5 border-t border-white/[0.07] pt-4 text-[12.5px] leading-relaxed text-[var(--muted)] sm:grid-cols-2">
          <p><span className="font-semibold text-[var(--accent)]">Green</span> — model chance and the real bookmaker price give a strong edge, with a fresh verified quote.</p>
          <p><span className="font-semibold text-[var(--amber)]">Lean</span> — a smaller edge, or a pick the model likes without a big gap over the price.</p>
          <p><span className="font-semibold text-[var(--heading)]">Chance %</span> — how often the pick wins in the model&apos;s simulations.</p>
          <p><span className="font-semibold text-[var(--heading)]">Odds</span> — the decimal price from the bookmaker (2.00 means a ₹100 stake returns ₹200).</p>
          <p><span className="font-semibold text-[var(--heading)]">Player props</span> — an individual player&apos;s stat line, one main line per player and stat.</p>
          <p><span className="font-semibold text-[var(--heading)]">Game lines</span> — moneyline, spread and total for the match itself.</p>
          <p><span className="font-semibold text-[var(--heading)]">Sorting</span> — picks inside each match are ordered by Chance % (highest confidence first); ties use the edge over the price.</p>
          <p><span className="font-semibold text-[var(--heading)]">Players out</span> — players flagged out, doubtful or questionable aren&apos;t offered as picks; open a match to see the injury report, teammates-out boosts and next-man-up notes.</p>
        </div>
      </details>
    </div>
  );
}
