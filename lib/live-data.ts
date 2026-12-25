import { isSportEnabled } from "./sport-settings";
import {
  CACHE_TTL_MS,
  MAX_FAILURE_BACKOFF_MS,
  PROVIDER_PRIORITY,
  STALE_SUCCESS_MS,
  type LiveDataResult,
  type LiveFreshness,
  type LiveSport,
  type NormalizedMatch,
  type ProviderReport,
} from "./live-feed/types";
import {
  clearKickoffHints,
  fetchEspnBasketball,
  fetchEspnFootball,
  fetchEspnMlbLive,
  fetchEspnTennisLive,
  fetchNbaCdnBasketball,
  fetchOpenLigaFootball,
  fetchTheSportsDbBasketball,
  fetchTheSportsDbFootball,
  hasNearMatch,
  isStale,
  mergeProviderMatches,
} from "./live-feed/providers";

export * from "./live-feed/types";
export * from "./live-feed/providers";

let cache: { at: number; data: LiveDataResult } | null = null;

interface ProviderConfig {
  name: string;
  sport: LiveSport;
  priority: number;
  fn: () => Promise<NormalizedMatch[]>;
  /** Polling interval while the provider reports live matches. */
  liveIntervalMs: number;
  /** Faster cadence near a kickoff or just after a match ends. */
  idleIntervalMs: number;
  /** Slow cadence when nothing is live or starting soon. */
  quietIntervalMs: number;
}

const PROVIDERS: ProviderConfig[] = [
  { name: "espn", sport: "football", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnFootball, liveIntervalMs: 3_000, idleIntervalMs: 12_000, quietIntervalMs: 600_000 },
  { name: "openligadb", sport: "football", priority: PROVIDER_PRIORITY.openligadb, fn: fetchOpenLigaFootball, liveIntervalMs: 8_000, idleIntervalMs: 30_000, quietIntervalMs: 1_200_000 },
  { name: "thesportsdb", sport: "football", priority: PROVIDER_PRIORITY.thesportsdb, fn: fetchTheSportsDbFootball, liveIntervalMs: 45_000, idleIntervalMs: 180_000, quietIntervalMs: 3_600_000 },
  { name: "espn", sport: "basketball", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnBasketball, liveIntervalMs: 3_000, idleIntervalMs: 12_000, quietIntervalMs: 600_000 },
  { name: "nba_cdn", sport: "basketball", priority: PROVIDER_PRIORITY.nba_cdn, fn: fetchNbaCdnBasketball, liveIntervalMs: 2_500, idleIntervalMs: 15_000, quietIntervalMs: 600_000 },
  { name: "thesportsdb", sport: "basketball", priority: PROVIDER_PRIORITY.thesportsdb, fn: fetchTheSportsDbBasketball, liveIntervalMs: 45_000, idleIntervalMs: 180_000, quietIntervalMs: 3_600_000 },
  { name: "espn", sport: "mlb", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnMlbLive, liveIntervalMs: 10_000, idleIntervalMs: 60_000, quietIntervalMs: 900_000 },
  { name: "espn", sport: "tennis", priority: PROVIDER_PRIORITY.espn, fn: fetchEspnTennisLive, liveIntervalMs: 12_000, idleIntervalMs: 90_000, quietIntervalMs: 1_200_000 },
];

interface ProviderState {
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastChangeAt: number | null;
  providerUpdatedAt: number | null;
  lastHash: string | null;
  lastMatches: NormalizedMatch[];
  lastReport: ProviderReport | null;
  nextDueAt: number;
  consecutiveFailures: number;
  pollIntervalMs: number;
}

const providerStates = new Map<string, ProviderState>();
const providerKey = (c: { name: string; sport: LiveSport }) => `${c.name}:${c.sport}`;

function providerState(c: { name: string; sport: LiveSport }): ProviderState {
  const key = providerKey(c);
  let st = providerStates.get(key);
  if (!st) {
    st = {
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastChangeAt: null,
      providerUpdatedAt: null,
      lastHash: null,
      lastMatches: [],
      lastReport: null,
      nextDueAt: 0,
      consecutiveFailures: 0,
      pollIntervalMs: 0,
    };
    providerStates.set(key, st);
  }
  return st;
}

function matchesHash(matches: NormalizedMatch[]): string {
  return JSON.stringify(
    [...matches]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((m) => [m.id, m.home.score, m.away.score, m.clock, m.period, m.minute, m.redHome, m.redAway, m.players.length, m.events.length, m.plays.length, m.home.stats, m.away.stats]),
  );
}

function iso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

function freshnessOf(reports: ProviderReport[], now: number, cacheMode: "hit" | "miss"): LiveFreshness {
  const attempts = reports.map((r) => (r.lastAttemptAt ? Date.parse(r.lastAttemptAt) : NaN)).filter(Number.isFinite);
  const successes = reports.map((r) => (r.lastSuccessAt ? Date.parse(r.lastSuccessAt) : NaN)).filter(Number.isFinite);
  const changes = reports.map((r) => (r.lastChangeAt ? Date.parse(r.lastChangeAt) : NaN)).filter(Number.isFinite);
  const updates = reports.map((r) => (r.providerUpdatedAt ? Date.parse(r.providerUpdatedAt) : NaN)).filter(Number.isFinite);
  const lastSuccessAt = successes.length ? Math.max(...successes) : null;
  const ageMs = lastSuccessAt == null ? null : Math.max(0, now - lastSuccessAt);
  return {
    serverTime: new Date(now).toISOString(),
    lastAttemptAt: iso(attempts.length ? Math.max(...attempts) : null),
    lastSuccessAt: iso(lastSuccessAt),
    lastChangeAt: iso(changes.length ? Math.max(...changes) : null),
    providerUpdatedAt: iso(updates.length ? Math.max(...updates) : null),
    ageMs,
    stale: cacheMode === "hit" || lastSuccessAt == null || (ageMs ?? Infinity) > STALE_SUCCESS_MS,
    refreshing: false,
  };
}

export async function getLiveData(opts: { force?: boolean; now?: number } = {}): Promise<LiveDataResult> {
  const now = opts.now ?? Date.now();
  if (!opts.force && cache && now - cache.at < CACHE_TTL_MS) {
    const cached = cache.data;
    return { ...cached, cache: "hit", freshness: { ...cached.freshness, serverTime: new Date(now).toISOString(), stale: true } };
  }
  const nbaEnabled = await isSportEnabled("nba");
  const mlbEnabled = await isSportEnabled("mlb");
  const tennisEnabled = await isSportEnabled("tennis");
  const activeProviders = PROVIDERS.filter((cfg) => {
    if (cfg.sport === "basketball") return nbaEnabled;
    if (cfg.sport === "mlb") return mlbEnabled;
    if (cfg.sport === "tennis") return tennisEnabled;
    return true;
  });
  const settled = await Promise.all(activeProviders.map((cfg) => runProvider(cfg, now, Boolean(opts.force))));
  const reports = settled.map((s) => s.report);
  const inputsFor = (sport: LiveSport) =>
    settled
      .filter((s) => s.report.sport === sport)
      .map((s) => ({ provider: s.report.name, priority: s.priority, matches: s.returned }));
  const fb = mergeProviderMatches(inputsFor("football"), now);
  const bb = mergeProviderMatches(inputsFor("basketball"), now);
  const mlb = mergeProviderMatches(inputsFor("mlb"), now);
  const tennis = mergeProviderMatches(inputsFor("tennis"), now);
  const ok = reports.some((r) => r.ok);
  const freshness = freshnessOf(reports, now, "miss");
  freshness.refreshing = reports.some((r) => r.throttled);
  const data: LiveDataResult = {
    fetchedAt: new Date(now).toISOString(),
    football: fb.matches,
    basketball: bb.matches,
    mlb: mlb.matches,
    tennis: tennis.matches,
    providers: reports,
    conflicts: [...fb.conflicts, ...bb.conflicts, ...mlb.conflicts, ...tennis.conflicts],
    ok,
    cache: "miss",
    freshness,
  };
  cache = { at: now, data };
  return data;
}

async function runProvider(
  cfg: ProviderConfig,
  now: number,
  force: boolean,
): Promise<{ report: ProviderReport; returned: NormalizedMatch[]; priority: number }> {
  const st = providerState(cfg);
  if (!force && now < st.nextDueAt && st.lastReport) {
    return {
      report: { ...st.lastReport, throttled: true },
      returned: st.lastMatches,
      priority: cfg.priority,
    };
  }
  const t0 = Date.now();
  const prev = st.lastReport;
  try {
    const matches = await fnInternal(cfg.fn);
    const attemptAt = t0;
    const doneAt = Date.now();
    const providerKey = `${cfg.name}:${cfg.sport}`;
    let intervalMs = cfg.quietIntervalMs;
    if (matches.length > 0) intervalMs = cfg.liveIntervalMs;
    else if (hasNearMatch(providerKey, doneAt)) intervalMs = cfg.idleIntervalMs;
    const hash = matchesHash(matches);
    if (hash !== st.lastHash) {
      st.lastChangeAt = doneAt;
      st.lastHash = hash;
    }
    st.lastMatches = matches;
    st.lastSuccessAt = doneAt;
    st.consecutiveFailures = 0;
    const providerTime = matches.reduce((max, m) => Math.max(max, m.updatedAt || 0), 0);
    if (providerTime > 0) st.providerUpdatedAt = Math.min(doneAt, providerTime);
    st.pollIntervalMs = intervalMs;
    st.nextDueAt = doneAt + intervalMs;
    const report: ProviderReport = {
      name: cfg.name,
      sport: cfg.sport,
      ok: true,
      latencyMs: doneAt - t0,
      matches: matches.length,
      stale: matches.filter((m) => isStale(m, doneAt)).length,
      lastAttemptAt: iso(attemptAt),
      lastSuccessAt: iso(st.lastSuccessAt),
      lastChangeAt: iso(st.lastChangeAt),
      providerUpdatedAt: iso(st.providerUpdatedAt ?? st.lastSuccessAt),
      consecutiveFailures: 0,
      pollIntervalMs: intervalMs,
      status: "operational",
      lastFailureAt: st.lastReport?.ok === false ? st.lastReport.lastAttemptAt : prev?.lastFailureAt ?? null,
    };
    st.lastAttemptAt = attemptAt;
    st.lastReport = report;
    return { report, returned: matches, priority: cfg.priority };
  } catch (e) {
    st.lastAttemptAt = t0;
    st.consecutiveFailures += 1;
    const retryAfterMs = typeof (e as { retryAfterMs?: unknown })?.retryAfterMs === "number" ? (e as { retryAfterMs: number }).retryAfterMs : 0;
    const backoff = Math.min(
      Math.max(MAX_FAILURE_BACKOFF_MS, retryAfterMs ? 300_000 : 0),
      Math.max(Math.max(cfg.liveIntervalMs * 2, cfg.idleIntervalMs) * st.consecutiveFailures, retryAfterMs),
    );
    st.pollIntervalMs = backoff;
    st.nextDueAt = Date.now() + backoff;
    const report: ProviderReport = {
      name: cfg.name,
      sport: cfg.sport,
      ok: false,
      latencyMs: Date.now() - t0,
      matches: 0,
      stale: st.lastMatches.length,
      error: e instanceof Error ? e.message : "provider failed",
      lastAttemptAt: iso(t0),
      // A failure never advances lastSuccessAt; last-known-good data stays available.
      lastSuccessAt: iso(st.lastSuccessAt ?? (prev?.lastSuccessAt ? Date.parse(prev.lastSuccessAt) : null)),
      lastChangeAt: iso(st.lastChangeAt ?? (prev?.lastChangeAt ? Date.parse(prev.lastChangeAt) : null)),
      providerUpdatedAt: iso(st.providerUpdatedAt ?? st.lastSuccessAt),
      consecutiveFailures: st.consecutiveFailures,
      fellBackToLastGood: st.lastMatches.length > 0,
      pollIntervalMs: backoff,
      status: "unavailable",
      lastFailureAt: iso(t0),
    };
    st.lastReport = report;
    return { report, returned: st.lastMatches, priority: cfg.priority };
  }
}

async function fnInternal(fn: () => Promise<NormalizedMatch[]>): Promise<NormalizedMatch[]> {
  const res = await fn();
  // fetchJson returns null on HTTP/network failure; providers that found nothing return [].
  // A null feed is a failure, not an empty success, so lastSuccessAt does not advance.
  if (res == null) throw new Error("provider request failed");
  return res;
}

export function resetLiveDataCache(): void {
  cache = null;
  providerStates.clear();
  clearKickoffHints();
}
