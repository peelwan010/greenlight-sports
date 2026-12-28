"use client";

import { useEffect, useMemo } from "react";
import { labelWithTeams, type Fixture } from "@/lib/football";
import { formatTimeIST } from "@/lib/format";
import { isFreshPrice } from "@/lib/pick-tiers";
import { MatchDropdown, PicksTable, StaleNote, isBoardStale, optionFromRow, rowFor, type PicksColumnRow } from "@/components/PicksColumns";
import { PickOptionLists } from "@/components/PickOptions";
import { MorePicks } from "@/components/ui";
import { setVisibleIds } from "@/components/picks-open-state";

export const FOOTBALL_PICKS_SCOPE = "football-picks";
const MAX_MAIN_ROWS = 6;

interface CardData {
  fixture: Fixture;
  green: PicksColumnRow[];
  other: PicksColumnRow[];
  bestEdge: number | null;
  hideLive: boolean;
}

function statusText(state: string): string | null {
  if (state === "in") return "Live";
  if (state === "post") return "FT";
  return null;
}

function edgeOf(row: PicksColumnRow): number {
  return row.edge ?? -Number.MAX_VALUE;
}

function sorted(rows: PicksColumnRow[]): PicksColumnRow[] {
  return [...rows].sort((a, b) => edgeOf(b) - edgeOf(a));
}

/**
 * Football picks by match: one dropdown per fixture with Pick / Model % / Market % / Edge columns.
 * Edge is model % minus no-vig market %; without a real, fresh price the row shows "No price".
 */
export function FootballPicksView({
  fixtures,
  fetchedAt,
  nowMs,
}: {
  fixtures: Fixture[];
  fetchedAt: string | null | undefined;
  nowMs: number;
}) {
  const stale = isBoardStale(fetchedAt, nowMs);

  const cards = useMemo<CardData[]>(() => {
    return fixtures.map((fx) => {
      const hideLive = stale && fx.statusState === "in";
      const green: PicksColumnRow[] = [];
      const other: PicksColumnRow[] = [];
      if (!hideLive) {
        for (const s of fx.markets) {
          if (s.verdict === "avoid" || s.marketVerified !== true) continue;
          if (s.odds == null || s.bestNoVigProb == null) continue;
          const modelProb = s.calibratedProb || s.prob;
          const fresh = isFreshPrice(s.odds, s.providerTimestamp ?? fetchedAt, nowMs);
          const row = rowFor(
            {
              id: s.key,
              selection: labelWithTeams(s.shortLabel || s.label, fx.home.short, fx.away.short),
              stat: s.group,
              context: `${fx.home.short} vs ${fx.away.short}`,
              odds: s.odds,
              modelPct: modelProb * 100,
              marketPct: s.bestNoVigProb * 100,
              experimental: fx.evidenceQuality === "low",
            },
            fresh,
          );
          if (s.verdict === "green") green.push(row);
          else other.push(row);
        }
      }
      const all = [...green, ...other];
      const bestEdge = all.reduce<number | null>((best, r) => {
        if (r.edge == null) return best;
        return best == null || r.edge > best ? r.edge : best;
      }, null);
      return { fixture: fx, green: sorted(green), other: sorted(other), bestEdge, hideLive };
    });
  }, [fixtures, fetchedAt, nowMs, stale]);

  const idsKey = cards.map((c) => c.fixture.id).join("|");
  useEffect(() => {
    setVisibleIds(FOOTBALL_PICKS_SCOPE, idsKey ? idsKey.split("|") : []);
  }, [idsKey]);

  if (fixtures.length === 0) {
    return <p className="text-[13px] text-[var(--muted)]">No matches in this view.</p>;
  }

  const greenOptions = cards.flatMap((c) =>
    c.green.map((r) =>
      optionFromRow(r, {
        id: c.fixture.id,
        label: `${c.fixture.home.short} vs ${c.fixture.away.short}`,
        kickoff: c.fixture.kickoff,
      }),
    ),
  );

  return (
    <div>
      <StaleNote at={fetchedAt} nowMs={nowMs} />
      <PickOptionLists options={greenOptions} emptyNote="No strong picks with a fresh, verified price right now." />
      <p className="mb-3 text-[11.5px] text-[var(--faint)]">
        Tap a match to see its picks. Data updated {fetchedAt ? formatTimeIST(fetchedAt) : "unknown"}.
      </p>
      <div className="space-y-2.5">
        {cards.map(({ fixture: fx, green, other, bestEdge, hideLive }) => {
          const main = green.length > 0 ? green.slice(0, MAX_MAIN_ROWS) : other.slice(0, MAX_MAIN_ROWS);
          const rest = green.length > 0 ? [...green.slice(MAX_MAIN_ROWS), ...other] : other.slice(MAX_MAIN_ROWS);
          const pickCount = green.length > 0 ? green.length : other.length;
          return (
            <MatchDropdown
              key={fx.id}
              id={fx.id}
              scope={FOOTBALL_PICKS_SCOPE}
              home={{ name: fx.home.short, abbr: fx.home.abbr }}
              away={{ name: fx.away.short, abbr: fx.away.abbr }}
              kickoffIso={fx.kickoff}
              statusLine={statusText(fx.statusState)}
              pickCount={pickCount}
              bestEdge={bestEdge}
            >
              {hideLive ? (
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
