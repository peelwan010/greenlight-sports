"use client";

import { TierBadge } from "@/components/ui";
import { tierForEdge } from "@/lib/pick-tiers";

export interface PickOption {
  id: string;
  pick: string;
  context: string;
  chancePct: number | null;
  odds: number | null;
  modelPct: number | null;
  marketPct: number | null;
  edge: number | null;
  priceFresh: boolean;
  matchId?: string;
  matchLabel?: string;
  kickoffLabel?: string;
}

export function formatEdge(edge: number | null): string {
  if (edge == null || !Number.isFinite(edge)) return "—";
  return `${edge > 0 ? "+" : ""}${(edge * 100).toFixed(1)}pp`;
}

function OptionRow({ option }: { option: PickOption }) {
  return (
    <li className="border-t border-white/[0.06] px-3.5 py-3 first:border-t-0">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-[60%]">
          <p className="text-[13.5px] font-semibold leading-snug text-[var(--heading)]">{option.pick}</p>
          {option.context ? <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--muted)]">{option.context}</p> : null}
        </div>
        <div className="ml-auto shrink-0 text-right">
          <p className="mono text-[16px] font-bold leading-none text-[var(--accent)]">
            {option.chancePct != null ? `${Math.round(option.chancePct)}%` : "—"}
          </p>
          <p className="mt-1 text-[10px] uppercase tracking-wider text-[var(--faint)]">chance</p>
          <p className="mono mt-1 text-[11.5px] text-[var(--muted)]">
            {option.odds != null && option.odds > 1 ? `Odds ${option.odds.toFixed(2)}` : "No price"}
          </p>
        </div>
      </div>
      <details className="group mt-1.5">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-[11.5px] font-medium text-[var(--faint)] transition-colors hover:text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] [&::-webkit-details-marker]:hidden">
          Show details
        </summary>
        <div className="grid gap-1 border-t border-white/[0.06] pb-1 pt-2 text-[11.5px] text-[var(--muted)]">
          <div className="flex flex-wrap items-center gap-2">
            <span>Model {option.modelPct != null ? `${option.modelPct.toFixed(1)}%` : "—"}</span>
            <span>· Market {option.marketPct != null ? `${option.marketPct.toFixed(1)}%` : "—"}</span>
            <span>· Edge {formatEdge(option.edge)}</span>
            {option.edge != null ? <TierBadge tier={tierForEdge(option.edge)} small /> : null}
          </div>
        </div>
      </details>
    </li>
  );
}

interface OptionGroup {
  key: string;
  matchLabel?: string;
  kickoffLabel?: string;
  options: PickOption[];
}

function groupByMatch(options: PickOption[]): OptionGroup[] {
  const groups: OptionGroup[] = [];
  const byKey = new Map<string, OptionGroup>();
  for (const o of options) {
    const key = o.matchId ?? `single:${o.id}`;
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        matchLabel: o.matchId ? o.matchLabel : undefined,
        kickoffLabel: o.matchId ? o.kickoffLabel : undefined,
        options: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.options.push(o);
  }
  return groups;
}

function OptionList({ title, note, options }: { title: string; note: string; options: PickOption[] }) {
  const groups = groupByMatch(options);
  return (
    <div className="card overflow-hidden !p-0">
      <div className="border-b border-white/[0.07] px-3.5 py-3">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--heading)]">{title}</h3>
        <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--muted)]">{note}</p>
      </div>
      {options.length > 0 ? (
        groups.map((g) => (
          <div key={`${title}-${g.key}`} className="border-t border-white/[0.07] first:border-t-0">
            {g.matchLabel ? (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 bg-white/[0.025] px-3.5 py-2">
                <p className="text-[12px] font-semibold tracking-[0.01em] text-[var(--heading)]">{g.matchLabel}</p>
                {g.kickoffLabel ? <p className="text-[10.5px] tabular-nums text-[var(--faint)]">{g.kickoffLabel}</p> : null}
              </div>
            ) : null}
            <ul>
              {g.options.map((o) => (
                <OptionRow key={`${title}-${o.id}`} option={o} />
              ))}
            </ul>
          </div>
        ))
      ) : (
        <p className="px-3.5 py-4 text-[12.5px] text-[var(--muted)]">No qualifying pick right now.</p>
      )}
    </div>
  );
}

/**
 * The simple default view: highest-chance picks and best-priced picks as two separate lists.
 * Only real, fresh bookmaker prices qualify; workings stay closed behind "Show details".
 */
export function PickOptionLists({ options, emptyNote }: { options: PickOption[]; emptyNote: string }) {
  const eligible = options.filter((o) => o.priceFresh && o.odds != null && o.odds > 1 && o.chancePct != null);
  if (eligible.length === 0) return <p className="empty-note">{emptyNote}</p>;

  const confident = [...eligible]
    .sort((a, b) => (b.chancePct ?? 0) - (a.chancePct ?? 0) || (b.edge ?? 0) - (a.edge ?? 0))
    .slice(0, 5);
  const confidentIds = new Set(confident.map((o) => o.id));
  const value = eligible
    .filter((o) => !confidentIds.has(o.id) && o.edge != null && o.edge > 0)
    .sort((a, b) => (b.edge ?? 0) - (a.edge ?? 0))
    .slice(0, 5);

  return (
    <section aria-label="Top picks" className="mb-6 grid gap-4 lg:grid-cols-2">
      <OptionList title="Most confident" note="Highest chance of winning." options={confident} />
      <OptionList title="Best value" note="Best edge over the bookmaker price." options={value} />
    </section>
  );
}
