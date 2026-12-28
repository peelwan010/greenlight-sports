"use client";

import { useEffect, useMemo } from "react";
import type { BasketballBoard, PropPick } from "@/lib/basketball";
import { formatKickoff, formatTimeIST } from "@/lib/format";
import { isFreshPrice } from "@/lib/pick-tiers";

import { MatchDropdown, PicksTable, StaleNote, isBoardStale, optionFromRow, rowFor, type PicksColumnRow } from "@/components/PicksColumns";
import { PickOptionLists } from "@/components/PickOptions";
import { MorePicks } from "@/components/ui";
import { setVisibleIds } from "@/components/picks-open-state";

export const BASKETBALL_PICKS_SCOPE = "basketball-picks";
const MAX_MAIN_ROWS = 8;

interface CardData {
  id: string;
  kickoff: string;
  statusState: string;
  home: { name: string; abbr?: string | null };
  away: { name: string; abbr?: string | null };
  green: PicksColumnRow[];
  lean: PicksColumnRow[];
  bestEdge: number | null;
  hideLive: boolean;
}

function edgeOf(row: PicksColumnRow): number {
  return row.edge ?? -Number.MAX_VALUE;
}

function sorted(rows: PicksColumnRow[]): PicksColumnRow[] {
  return [...rows].sort((a, b) => edgeOf(b) - edgeOf(a));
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

/**
 * Basketball picks by match: one dropdown per game with Pick / Model % / Market % / Edge columns.
 * One main line per player and stat, sorted by biggest edge; experimental picks carry a "Test" tag.
 */
export function BasketballPicksView({ board, nowMs }: { board: BasketballBoard; nowMs: number }) {
  const updatedAt = board.refresh?.lastSuccessAt ?? board.fetchedAt;
  const stale = isBoardStale(updatedAt, nowMs);

  const cards = useMemo<CardData[]>(() => {
    const gameOfPlayer = new Map<string, string>();
    const playersByGame = new Map<string, BasketballBoard["players"]>();
    const propIndex = new Map<string, PropPick>();
    for (const pl of board.players) {
      gameOfPlayer.set(pl.id, pl.gameId);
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
    for (const g of board.games) {
      const hideLive = stale && g.statusState === "in";
      const green: PicksColumnRow[] = [];
      const lean: PicksColumnRow[] = [];
      if (!hideLive) {
        const propCandidates = new Map<string, PropPick>();
        const add = (p: PropPick) => {
          if (p.verdict !== "green" && p.verdict !== "lean") return;
          if (p.marketVerified !== true || p.decimalOdds == null) return;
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
          if (p.verdict === "green") green.push(row);
          else lean.push(row);
        }

        // Team markets (moneyline / spread / total) attached to the game.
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
          if (s.verdict === "green") green.push(row);
          else lean.push(row);
        }
      }

      const all = [...green, ...lean];
      const bestEdge = all.reduce<number | null>((best, r) => {
        if (r.edge == null) return best;
        return best == null || r.edge > best ? r.edge : best;
      }, null);
      out.push({
        id: g.id,
        kickoff: g.kickoff,
        statusState: g.statusState,
        home: { name: g.home.short, abbr: g.home.abbr },
        away: { name: g.away.short, abbr: g.away.abbr },
        green: sorted(green),
        lean: sorted(lean),
        bestEdge,
        hideLive,
      });
    }
    return out;
  }, [board, updatedAt, nowMs, stale]);

  const idsKey = cards.map((c) => c.id).join("|");
  useEffect(() => {
    setVisibleIds(BASKETBALL_PICKS_SCOPE, idsKey ? idsKey.split("|") : []);
  }, [idsKey]);

  if (cards.length === 0) {
    return <p className="text-[13px] text-[var(--muted)]">No matches in this view.</p>;
  }

  const greenOptions = cards.flatMap((c) =>
    c.green.map((r) => optionFromRow(r, `${c.home.name} vs ${c.away.name} · ${formatKickoff(c.kickoff)}`)),
  );

  return (
    <div className="picks-main">
      <StaleNote at={updatedAt} nowMs={nowMs} />
      <PickOptionLists options={greenOptions} emptyNote="No strong picks with a fresh, verified price right now." />
      <p className="mb-3 text-[11.5px] text-[var(--faint)]">
        Matches start closed — select one to see its picks. Data updated {formatTimeIST(updatedAt)}.
      </p>
      <div className="space-y-2.5">
        {cards.map((c) => {
          const main = c.green.length > 0 ? c.green.slice(0, MAX_MAIN_ROWS) : c.lean.slice(0, MAX_MAIN_ROWS);
          const rest = c.green.length > 0 ? [...c.green.slice(MAX_MAIN_ROWS), ...c.lean] : c.lean.slice(MAX_MAIN_ROWS);
          const pickCount = c.green.length > 0 ? c.green.length : c.lean.length;
          return (
            <MatchDropdown
              key={c.id}
              id={c.id}
              scope={BASKETBALL_PICKS_SCOPE}
              home={c.home}
              away={c.away}
              kickoffIso={c.kickoff}
              statusLine={statusText(c.statusState)}
              pickCount={pickCount}
              bestEdge={c.bestEdge}
            >
              {c.hideLive ? (
                <p className="text-[12px] text-[var(--amber)]">Live pick hidden — board data is stale.</p>
              ) : main.length === 0 ? (
                <p className="text-[12px] text-[var(--muted)]">No verified pick in this match yet.</p>
              ) : (
                <>
                  <PicksTable rows={main} />
                  {rest.length > 0 ? (
                    <div className="mt-2.5">
                      <MorePicks count={rest.length}>
                        <PicksTable rows={rest} />
                      </MorePicks>
                    </div>
                  ) : null}
                </>
              )}
            </MatchDropdown>
          );
        })}
      </div>
    </div>
  );
}
