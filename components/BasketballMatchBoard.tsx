"use client";

import { useEffect, useMemo, useState } from "react";
import type { BasketballBoard, BballGame } from "@/lib/basketball";
import { splitDashboardWindow } from "@/lib/tab-window";
import { StatusStrip } from "@/components/BasketballBoard";
import { BasketballPicksView } from "@/components/BasketballPicksView";

export default function BasketballMatchBoard({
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
      {!embedded && error && (
        <div role="alert" className="mb-5 rounded-[4px] border border-[var(--amber)]/30 bg-[var(--amber)]/[0.08] px-4 py-3 text-[13px] text-[var(--amber)]">
          {error}
        </div>
      )}
      <BasketballPicksView board={board} nowMs={clock} games={windowedGames} />
    </>
  );
}
