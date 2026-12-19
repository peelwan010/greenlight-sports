"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import DayBoardView from "./DayBoardView";
import type { DayBoard, DayKey, DaySport } from "@/lib/day-archive";

const TABS: { key: DayKey; label: string }[] = [
  { key: "yesterday", label: "Yesterday" },
  { key: "today", label: "Today" },
  { key: "tomorrow", label: "Tomorrow" },
];

function formatDay(dayIst: string): string {
  const d = new Date(`${dayIst}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dayIst;
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(d);
}

function formatArchivedAt(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(d) + " IST";
}

export default function DayTabs({
  initial,
  today,
  sport = "all",
  sportLabel,
}: {
  initial: Record<DayKey, DayBoard>;
  today: ReactNode;
  sport?: DaySport | "all";
  sportLabel?: string;
}) {
  const baseId = useId().replace(/:/g, "");
  const [active, setActive] = useState<DayKey>("today");
  const [data, setData] = useState<Record<DayKey, DayBoard>>(initial);
  const [loading, setLoading] = useState<DayKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const tabRefs = useRef<Record<DayKey, HTMLButtonElement | null>>({ yesterday: null, today: null, tomorrow: null });

  function select(key: DayKey, focus = false) {
    setActive(key);
    setError(null);
    const board = data[key];
    const count = board?.fixtures.length ?? 0;
    setAnnouncement(
      `${TABS.find((t) => t.key === key)?.label} tab selected. ${count} ${count === 1 ? "match" : "matches"} archived.`,
    );
    if (focus) tabRefs.current[key]?.focus();
  }

  async function refresh(key: DayKey) {
    if (key === "today") return;
    setLoading(key);
    setError(null);
    try {
      const qs = new URLSearchParams({ day: key, force: "1" });
      if (sport !== "all") qs.set("sport", sport);
      const res = await fetch(`/api/days?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Could not refresh this day");
      const board = (await res.json()) as DayBoard;
      setData((prev) => ({ ...prev, [key]: board }));
      setAnnouncement(`${TABS.find((t) => t.key === key)?.label} refreshed. ${board.fixtures.length} matches loaded.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not refresh this day");
    } finally {
      setLoading(null);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : (idx + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
    select(TABS[next].key, true);
  }

  const scope = sportLabel ? ` · ${sportLabel}` : " · Football & Basketball";

  return (
    <section aria-labelledby={`${baseId}-heading`} className="mt-16 border-t border-white/[0.07] pt-10 sm:mt-20 sm:pt-12">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.16em] text-[#4ade80]">Rolling 3-day ledger{scope}</div>
          <h2 id={`${baseId}-heading`} className="mt-2 text-[24px] font-bold tracking-tight text-[#f4f7fa] sm:text-[28px]">
            Three-day board
          </h2>
        </div>
        <p className="max-w-sm text-[12.5px] leading-relaxed text-[#9aa5b1]">
          All times IST. Archived calls and final scores stay put when the date rolls over.
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Prediction day"
        className="mt-6 grid grid-cols-3 gap-1 rounded-[4px] border border-white/[0.08] bg-white/[0.025] p-1 sm:max-w-xl"
      >
        {TABS.map((t, i) => {
          const selected = active === t.key;
          const date = data[t.key]?.dayIst ?? "";
          return (
            <button
              key={t.key}
              ref={(el) => { tabRefs.current[t.key] = el; }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${t.key}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${t.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(t.key)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 rounded-[3px] px-2 py-2 text-center transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4ade80] ${
                selected
                  ? "bg-[#4ade80] text-[#0e1116]"
                  : "text-[#c7d0da] hover:bg-white/[0.06] hover:text-[#f4f7fa]"
              }`}
            >
              <span className="text-[12.5px] font-bold uppercase tracking-[0.08em]">{t.label}</span>
              <span className={`tnum text-[10.5px] ${selected ? "text-[#17301f]" : "text-[#7e8993]"}`}>
                {date ? formatDay(date) : "\u00a0"}
              </span>
            </button>
          );
        })}
      </div>

      {TABS.map((t) => {
        const selected = active === t.key;
        const board = data[t.key];
        return (
          <div
            key={t.key}
            role="tabpanel"
            id={`${baseId}-panel-${t.key}`}
            aria-labelledby={`${baseId}-tab-${t.key}`}
            hidden={!selected}
            tabIndex={0}
            className="mt-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#4ade80]"
          >
            {t.key === "today" ? (
              today
            ) : (
              <>
                <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[12.5px] leading-relaxed text-[#9aa5b1]">
                    {board && (
                      <>
                        <span className="tnum text-[#e8edf2]">{board.fixtures.length}</span>{" "}
                        {board.fixtures.length === 1 ? "match" : "matches"} archived for{" "}
                        <span className="text-[#e8edf2]">{formatDay(board.dayIst)}</span> (IST)
                        {board.archivedAt ? <> · updated {formatArchivedAt(board.archivedAt)}</> : null}
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => refresh(t.key)}
                    disabled={loading === t.key}
                    className="btn btn-ghost min-h-[44px] px-3 text-[12px]"
                  >
                    <RefreshCw size={14} aria-hidden="true" className={loading === t.key ? "motion-safe:animate-spin" : ""} />
                    {loading === t.key ? "Refreshing…" : `Refresh ${t.label.toLowerCase()}`}
                  </button>
                </div>

                {error && (
                  <div role="alert" className="card-soft mb-4 flex flex-wrap items-center justify-between gap-2 p-3 text-[13px] text-[#ffd489]">
                    <span>{error}</span>
                    <button type="button" className="btn btn-ghost min-h-[44px] px-3 text-[12px]" onClick={() => refresh(t.key)}>
                      Try again
                    </button>
                  </div>
                )}

                {loading === t.key ? (
                  <div aria-label={`Loading ${t.label}`} className="grid gap-4 lg:grid-cols-2">
                    {[0, 1, 2, 3].map((n) => (
                      <div key={n} className="card h-44 animate-pulse bg-white/[0.03] motion-reduce:animate-none" />
                    ))}
                  </div>
                ) : board ? (
                  <DayBoardView board={board} sport={sport} />
                ) : null}
              </>
            )}
          </div>
        );
      })}

      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
    </section>
  );
}
