"use client";

import { useEffect, useMemo } from "react";
import type { SportsBoard, SportsGame } from "@/lib/sports/types";
import { formatTimeIST } from "@/lib/format";
import { isFreshPrice } from "@/lib/pick-tiers";
import { MatchDropdown, PicksTable, StaleNote, isBoardStale, optionFromRow, rowFor, type PicksColumnRow } from "@/components/PicksColumns";
import { PickOptionLists } from "@/components/PickOptions";
import { setVisibleIds } from "@/components/picks-open-state";

export function picksScopeFor(sport: string): string {
  return `${sport}-picks`;
}

interface CardData {
  game: SportsGame;
  rows: PicksColumnRow[];
  bestEdge: number | null;
  hideLive: boolean;
}

function edgeOf(row: PicksColumnRow): number {
  return row.edge ?? -Number.MAX_VALUE;
}

function statusText(state: string, detail?: string): string | null {
  if (state === "in") return "Live";
  if (state === "post") return detail || "Final";
  return detail && detail !== "Scheduled" ? detail : null;
}

/**
 * Tennis picks by match: one dropdown per game with Pick / Model % / Market % / Edge columns.
 * Market % is the no-vig market probability; edge is model % minus no-vig market %.
 */
export function SportsPicksView({ board, games, nowMs }: { board: SportsBoard; games?: SportsGame[]; nowMs: number }) {
  const scope = picksScopeFor(board.sport);
  const updatedAt = board.generatedAt;
  const stale = isBoardStale(updatedAt, nowMs);
  const list = games ?? board.games;

  const cards = useMemo<CardData[]>(() => {
    return list.map((g) => {
      const hideLive = stale && g.status.state === "in";
      const rows: PicksColumnRow[] = [];
      if (!hideLive) {
        for (const p of g.picks ?? []) {
          if (p.odds == null) continue;
          const fresh = isFreshPrice(p.odds, updatedAt, nowMs);
          const line = p.line != null && !String(p.selection).includes(String(p.line)) ? ` ${p.line}` : "";
          rows.push(
            rowFor(
              {
                id: p.id,
                selection: `${p.selection}${line}`.trim(),
                stat: p.label && p.label !== p.selection ? p.label : p.kind,
                context: g.shortName || g.name || `${g.home?.shortName ?? ""} vs ${g.away?.shortName ?? ""}`,
                odds: p.odds,
                modelPct: p.modelProb * 100,
                marketPct: p.marketProb != null ? p.marketProb * 100 : null,
              },
              fresh,
            ),
          );
        }
      }
      rows.sort((a, b) => edgeOf(b) - edgeOf(a));
      const bestEdge = rows.reduce<number | null>((best, r) => {
        if (r.edge == null) return best;
        return best == null || r.edge > best ? r.edge : best;
      }, null);
      return { game: g, rows, bestEdge, hideLive };
    });
  }, [list, updatedAt, nowMs, stale]);

  const idsKey = cards.map((c) => c.game.id).join("|");
  useEffect(() => {
    setVisibleIds(scope, idsKey ? idsKey.split("|") : []);
  }, [scope, idsKey]);

  if (cards.length === 0) {
    return <p className="text-[13px] text-[var(--muted)]">No matches in this view.</p>;
  }

  const options = cards.flatMap((c) =>
    c.rows.map((r) =>
      optionFromRow(r, {
        id: c.game.id,
        label: c.game.shortName || c.game.name || `${c.game.home?.shortName ?? ""} vs ${c.game.away?.shortName ?? ""}`,
        kickoff: c.game.date,
      }),
    ),
  );

  return (
    <div>
      <StaleNote at={updatedAt} nowMs={nowMs} />
      <PickOptionLists options={options} emptyNote="No priced picks right now." />
      <p className="mb-3 text-[11.5px] text-[var(--faint)]">
        Tap a match to see its picks. Data updated {formatTimeIST(updatedAt)}.
      </p>
      <div className="space-y-2.5">
        {cards.map(({ game: g, rows, bestEdge, hideLive }) => (
          <MatchDropdown
            key={g.id}
            id={g.id}
            scope={scope}
            home={{ name: g.home?.shortName ?? g.home?.name ?? "TBD", abbr: g.home?.abbreviation }}
            away={{ name: g.away?.shortName ?? g.away?.name ?? "TBD", abbr: g.away?.abbreviation }}
            kickoffIso={g.date}
            statusLine={statusText(g.status.state, g.status.detail)}
            pickCount={rows.length}
            bestEdge={bestEdge}
          >
            {hideLive ? (
              <p className="text-[12px] text-[var(--amber)]">Live pick hidden — board data is stale.</p>
            ) : rows.length === 0 ? (
              <p className="text-[12px] text-[var(--muted)]">No priced pick in this match yet.</p>
            ) : (
              <PicksTable rows={rows} />
            )}
          </MatchDropdown>
        ))}
      </div>
    </div>
  );
}
