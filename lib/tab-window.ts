export type DashboardTab = "finished" | "today" | "upcoming";
export type SportKey = "football" | "basketball" | "tennis";

export const IST_OFFSET_MS = 5.5 * 3600 * 1000;
export const FINISHED_WINDOW_MS = 24 * 3600 * 1000;
export const TODAY_UPCOMING_MS = 12 * 3600 * 1000;
export const UPCOMING_WINDOW_MS = 24 * 3600 * 1000;
export const FOOTBALL_DURATION_MS = 2 * 3600 * 1000;
export const BBALL_DURATION_MS = 2.5 * 3600 * 1000;
export const TENNIS_DURATION_MS = 3.5 * 3600 * 1000;
export const POST_GRACE_MS = 5 * 60 * 1000;
export const LIVE_GRACE_AFTER_DURATION_MS = 60 * 60 * 1000;

export type WindowBucket = "finished" | "live" | "today" | "upcoming" | "history" | "future" | "stale";

export interface WindowMatch {
  id: string;
  statusState: string;
  kickoff: string;
  completedAt?: string | null;
  sport?: SportKey;
}

export function istDayOfInstant(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function matchDurationMs(sport: SportKey | undefined): number {
  if (sport === "basketball") return BBALL_DURATION_MS;
  if (sport === "tennis") return TENNIS_DURATION_MS;
  return FOOTBALL_DURATION_MS;
}

/** Official finish time: the stored completion instant, else kickoff plus the sport's playing time. */
export function completionMsOf(match: Pick<WindowMatch, "sport" | "kickoff" | "completedAt">): number | null {
  const kickoff = Date.parse(match.kickoff);
  if (!Number.isFinite(kickoff)) return null;
  if (match.completedAt) {
    const done = Date.parse(match.completedAt);
    if (Number.isFinite(done)) return done;
  }
  return kickoff + matchDurationMs(match.sport);
}

export function classifyMatch(
  match: Pick<WindowMatch, "statusState" | "kickoff" | "completedAt" | "sport">,
  now: Date | number = Date.now(),
): WindowBucket {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const kickoffMs = Date.parse(match.kickoff);
  if (!Number.isFinite(kickoffMs)) return "stale";
  const state = (match.statusState || "").toLowerCase();

  if (state === "post" || state === "final") {
    const done = completionMsOf(match);
    if (done === null) return "stale";
    if (done >= nowMs - FINISHED_WINDOW_MS && done <= nowMs + POST_GRACE_MS) return "finished";
    return "history";
  }

  if (state === "in" || state === "live") {
    if (kickoffMs > nowMs + POST_GRACE_MS) return "stale";
    return "live";
  }

  if (kickoffMs <= nowMs) {
    // Feeds lag a minute or two behind kickoff: a match that has started and is
    // still within its playing time is in progress even before state flips to "in".
    if (nowMs - kickoffMs <= matchDurationMs(match.sport) + LIVE_GRACE_AFTER_DURATION_MS) return "live";
    return "stale";
  }

  const lead = kickoffMs - nowMs;
  if (lead <= TODAY_UPCOMING_MS) return "today";
  if (lead <= UPCOMING_WINDOW_MS) return "upcoming";
  return "future";
}

export interface SplitWindow<T> {
  now: string;
  finished: T[];
  live: T[];
  today: T[];
  upcoming: T[];
  counts: { finished: number; today: number; upcoming: number };
}

const STATUS_RANK: Record<string, number> = { post: 3, final: 3, in: 2, live: 2, pre: 1 };

function dedupe<T extends WindowMatch>(items: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = `${item.sport ?? ""}:${item.id}`;
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, item);
      continue;
    }
    const nextRank = STATUS_RANK[(item.statusState || "").toLowerCase()] ?? 0;
    const curRank = STATUS_RANK[(cur.statusState || "").toLowerCase()] ?? 0;
    if (nextRank > curRank) byKey.set(key, item);
  }
  return [...byKey.values()];
}

/**
 * Split matches into the three dashboard tabs with no duplicates:
 * finished = completed in the previous 24h, live + today = live or kickoff in
 * the next 12h (live listed first), upcoming = kickoff >12h and <=24h ahead.
 */
export function splitDashboardWindow<T extends WindowMatch>(items: T[], now: Date | number = Date.now()): SplitWindow<T> {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const finished: { item: T; done: number }[] = [];
  const live: T[] = [];
  const today: T[] = [];
  const upcoming: T[] = [];

  for (const item of dedupe(items)) {
    const bucket = classifyMatch(item, nowMs);
    if (bucket === "finished") finished.push({ item, done: completionMsOf(item) ?? Date.parse(item.kickoff) });
    else if (bucket === "live") live.push(item);
    else if (bucket === "today") today.push(item);
    else if (bucket === "upcoming") upcoming.push(item);
  }

  const byKickoff = (a: T, b: T) => Date.parse(a.kickoff) - Date.parse(b.kickoff);
  finished.sort((a, b) => b.done - a.done || byKickoff(b.item, a.item));
  live.sort(byKickoff);
  today.sort(byKickoff);
  upcoming.sort(byKickoff);

  const finishedItems = finished.map((f) => f.item);
  return {
    now: new Date(nowMs).toISOString(),
    finished: finishedItems,
    live,
    today,
    upcoming,
    counts: {
      finished: finishedItems.length,
      today: live.length + today.length,
      upcoming: upcoming.length,
    },
  };
}
