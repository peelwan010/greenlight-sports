"use client";

import { type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { formatKickoff, formatTimeIST } from "@/lib/format";
import { PICK_PRICE_MAX_AGE_MS, tierForEdge } from "@/lib/pick-tiers";
import { TeamBadge, TierBadge } from "@/components/ui";
import { setOpen, setOpenAll, usePicksOpen, useVisibleIds } from "@/components/picks-open-state";

export interface PicksColumnRow {
  id: string;
  selection: string;
  stat?: string | null;
  modelPct: number | null;
  marketPct: number | null;
  edge: number | null;
  priceFresh: boolean;
  experimental?: boolean;
}

/** Model % minus no-vig market %; a pick without a real, fresh price shows no market % or green edge. */
export function rowFor(
  pick: { id: string; selection: string; stat?: string | null; modelPct: number; marketPct: number | null; edge?: number | null; experimental?: boolean },
  priceFresh: boolean,
): PicksColumnRow {
  const edge = pick.marketPct != null ? (pick.edge ?? (pick.modelPct - pick.marketPct) / 100) : null;
  return {
    id: pick.id,
    selection: pick.selection,
    stat: pick.stat ?? null,
    modelPct: pick.modelPct,
    marketPct: priceFresh ? pick.marketPct : null,
    edge: priceFresh ? edge : null,
    priceFresh,
    experimental: pick.experimental,
  };
}

/** True when the board data is older than the fresh-price window (or has no usable timestamp). */
export function isBoardStale(atIso: string | null | undefined, nowMs: number, maxAgeMs: number = PICK_PRICE_MAX_AGE_MS): boolean {
  if (!atIso) return true;
  const t = Date.parse(atIso);
  if (!Number.isFinite(t)) return true;
  return nowMs - t > maxAgeMs;
}

export function StaleNote({ at, nowMs }: { at: string | null | undefined; nowMs: number }) {
  if (!isBoardStale(at, nowMs)) return null;
  return (
    <p
      role="status"
      className="mb-4 rounded-[4px] border border-[var(--amber)]/35 bg-[var(--amber)]/[0.08] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--amber)]"
    >
      Board data is stale — last update {at ? formatTimeIST(at) : "unknown"}. Prices are hidden as “No price” and old live picks are hidden until the
      board refreshes.
    </p>
  );
}

export function OpenAllButton({ scope, className = "" }: { scope: string; className?: string }) {
  const openMap = usePicksOpen(scope);
  const ids = useVisibleIds(scope);
  const allOpen = ids.length > 0 && ids.every((id) => openMap[id] === true);
  return (
    <button
      type="button"
      className={`btn !px-3 !py-1.5 text-[12px] ${className}`}
      disabled={ids.length === 0}
      onClick={() => setOpenAll(scope, ids, !allOpen)}
    >
      {allOpen ? "Close all" : "Open all"}
    </button>
  );
}

export function PicksTable({ rows }: { rows: PicksColumnRow[] }) {
  return (
    <table className="w-full table-fixed border-collapse text-[11.5px] sm:text-[12.5px]">
      <colgroup>
        <col className="w-[42%]" />
        <col className="w-[19%]" />
        <col className="w-[22%]" />
        <col className="w-[17%]" />
      </colgroup>
      <thead>
        <tr className="text-left text-[10px] uppercase tracking-[0.06em] text-[var(--faint)] sm:text-[10.5px]">
          <th scope="col" className="py-1 pr-2 font-medium">
            Pick
          </th>
          <th scope="col" className="px-1 py-1 text-right font-medium">
            Model
          </th>
          <th scope="col" className="px-1 py-1 text-right font-medium">
            Market
          </th>
          <th scope="col" className="py-1 pl-1 text-right font-medium">
            Edge
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-white/[0.06] align-top">
            <td className="py-1.5 pr-2">
              <span className="flex flex-wrap items-center gap-x-1.5 break-words">
                <span className="font-medium text-[var(--heading)]">{r.selection}</span>
                {r.experimental ? (
                  <span className="pill pill-neutral" style={{ fontSize: 10, padding: "1px 6px" }}>
                    Test
                  </span>
                ) : null}
              </span>
              {r.stat ? <span className="block text-[10.5px] leading-snug text-[var(--muted)]">{r.stat}</span> : null}
            </td>
            <td className="whitespace-nowrap px-1 py-1.5 text-right tabular-nums text-[var(--heading)]">
              {r.modelPct != null ? `${r.modelPct.toFixed(1)}%` : "—"}
            </td>
            <td className="whitespace-nowrap px-1 py-1.5 text-right tabular-nums text-[var(--muted)]">
              {r.marketPct != null ? `${r.marketPct.toFixed(1)}%` : r.priceFresh ? "—" : "No price"}
            </td>
            <td
              className={`whitespace-nowrap py-1.5 pl-1 text-right tabular-nums ${
                r.edge != null && r.edge > 0 ? "font-medium text-[var(--accent)]" : "text-[var(--faint)]"
              }`}
            >
              {r.edge != null ? `${r.edge > 0 ? "+" : ""}${(r.edge * 100).toFixed(1)}pp` : "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export interface MatchDropdownProps {
  id: string;
  scope: string;
  home: { name: string; abbr?: string | null };
  away: { name: string; abbr?: string | null };
  kickoffIso: string;
  statusLine?: string | null;
  pickCount: number;
  bestEdge: number | null;
  children: ReactNode;
}

/** Match dropdown card: two-line team header with badges, IST tip-off, pick count and best edge. */
export function MatchDropdown({ id, scope, home, away, kickoffIso, statusLine, pickCount, bestEdge, children }: MatchDropdownProps) {
  const openMap = usePicksOpen(scope);
  const open = openMap[id] === true;
  const toggle = () => setOpen(scope, id, !open);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  };

  return (
    <div className="card-soft !p-0">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={onKeyDown}
        className="flex cursor-pointer select-none items-center gap-3 rounded-[4px] px-3.5 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
      >
        <div className="min-w-0 flex-1">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--faint)]">
            {formatKickoff(kickoffIso)}
            {statusLine ? ` · ${statusLine}` : ""}
          </p>
          <div className="mt-0.5 flex items-center gap-2">
            <TeamBadge abbr={away.abbr ?? undefined} name={away.name} size={26} />
            <span className="truncate text-[14px] font-semibold text-[var(--heading)]">{away.name}</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <TeamBadge abbr={home.abbr ?? undefined} name={home.name} size={26} />
            <span className="truncate text-[14px] font-semibold text-[var(--heading)]">{home.name}</span>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[11.5px] text-[var(--muted)]">
            {pickCount} {pickCount === 1 ? "pick" : "picks"}
          </p>
          {bestEdge != null ? (
            <p className={`text-[12px] font-medium tabular-nums ${bestEdge > 0 ? "text-[var(--accent)]" : "text-[var(--faint)]"}`}>
              best {bestEdge > 0 ? "+" : ""}
              {(bestEdge * 100).toFixed(1)}pp
            </p>
          ) : null}
        </div>
        <ChevronDown size={16} className={`shrink-0 text-[var(--faint)] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </div>
      {open ? <div className="border-t border-white/[0.07] px-3.5 py-3">{children}</div> : null}
    </div>
  );
}

export function tierOfEdge(edge: number | null) {
  return tierForEdge(edge);
}

export { TierBadge };
