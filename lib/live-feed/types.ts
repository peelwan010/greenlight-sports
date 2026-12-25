export type LiveSport = "football" | "basketball" | "mlb" | "tennis";

/** Sport-specific in-game state carried from the feed to the live models. */
export interface MatchDetail {
  /** Baseball: current half inning, outs and runners on base. */
  half?: "top" | "bottom";
  outs?: number;
  bases?: { first?: boolean; second?: boolean; third?: boolean };
  balls?: number;
  strikes?: number;
  /** Tennis: set scores of completed sets and games in the current set. */
  sets?: Array<{ a: number; b: number }>;
  gamesA?: number;
  gamesB?: number;
  pointsFirst?: number | null;
  pointsSecond?: number | null;
  serveFirst?: "first" | "second";
}

export interface NormalizedTeam {
  key: string;
  name: string;
  short: string;
  abbr: string;
  score: number;
}

export interface LiveEvent {
  minute: number;
  period: number;
  type: "goal" | "own_goal" | "penalty" | "yellow" | "red" | "sub" | "var" | "other";
  side: "home" | "away" | "neutral";
  text: string;
  player?: string;
  clock?: string;
}

export interface PlayerBox {
  id: string;
  name: string;
  teamAbbr: string;
  side: "home" | "away";
  starter: boolean;
  active: boolean;
  didNotPlay: boolean;
  reason?: string;
  min: number;
  pts: number;
  reb: number;
  ast: number;
  tpm: number;
  fgm: number;
  fga: number;
  ftm: number;
  fta: number;
  tov: number;
  stl: number;
  blk: number;
  oreb: number;
  dreb: number;
  pf: number;
  plusMinus: number;
  /** Baseball box-score line, e.g. "2-4, HR, 2 RBI" or "6.1 IP, 2 ER, 7 K". */
  statLine?: string;
}

export interface PlayEvent {
  period: number;
  clockSec: number;
  clock: string;
  homeScore: number;
  awayScore: number;
  scoring: boolean;
  scoreValue: number;
  teamSide: "home" | "away" | null;
  text: string;
}

export interface NormalizedMatch {
  sport: LiveSport;
  id: string;
  league: string;
  leagueName: string;
  leagueShort: string;
  kickoff: string;
  status: "in";
  clock: string;
  period: number;
  minute: number;
  progress: number;
  home: NormalizedTeam & { stats: Record<string, number> };
  away: NormalizedTeam & { stats: Record<string, number> };
  redHome: number;
  redAway: number;
  events: LiveEvent[];
  plays: PlayEvent[];
  players: PlayerBox[];
  detail?: MatchDetail;
  provider: string;
  priority: number;
  sources: string[];
  updatedAt: number;
  fetchedAt: number;
  conflicts: Array<{ field: string; from: string; value: string; chosen: string }>;
  quality: {
    hasStats: boolean;
    hasBoxscore: boolean;
    hasEvents: boolean;
    completeness: number;
  };
}

export interface ProviderReport {
  name: string;
  sport: LiveSport;
  ok: boolean;
  latencyMs: number;
  matches: number;
  stale: number;
  error?: string;
  /** Honest operational state derived from real request outcomes, not from code existing. */
  status?: "operational" | "degraded" | "unavailable";
  /** ISO time of the most recent failed request. */
  lastFailureAt?: string | null;
  /** ISO time of the last actual network attempt for this provider. */
  lastAttemptAt: string | null;
  /** ISO time of the last successful provider response (never advanced by a failure). */
  lastSuccessAt: string | null;
  /** ISO time when this provider's payload content last changed. */
  lastChangeAt: string | null;
  /** Provider's own newest data timestamp, when supplied. */
  providerUpdatedAt: string | null;
  consecutiveFailures: number;
  /** True when this poll reused a response because the provider's adaptive cadence was not due. */
  throttled?: boolean;
  /** True when a failed provider is showing its retained last-known-good matches. */
  fellBackToLastGood?: boolean;
  pollIntervalMs?: number;
}

export interface LiveFreshness {
  serverTime: string;
  /** Last time any provider was actually contacted. */
  lastAttemptAt: string | null;
  /** Last time any provider request succeeded. */
  lastSuccessAt: string | null;
  /** Last time any provider payload changed. */
  lastChangeAt: string | null;
  /** Latest timestamp reported by a provider for its current data. */
  providerUpdatedAt: string | null;
  /** Age of the last successful update in milliseconds. */
  ageMs: number | null;
  /** True when the response is a cache hit or no successful update has occurred recently. */
  stale: boolean;
  refreshing: boolean;
}

export interface LiveDataResult {
  fetchedAt: string;
  football: NormalizedMatch[];
  basketball: NormalizedMatch[];
  mlb: NormalizedMatch[];
  tennis: NormalizedMatch[];
  providers: ProviderReport[];
  conflicts: Array<{ matchId: string; field: string; sources: string; chosen: string }>;
  ok: boolean;
  cache?: "hit" | "miss";
  freshness: LiveFreshness;
}

export const PROVIDER_PRIORITY = { espn: 1, openligadb: 2, nba_cdn: 2, thesportsdb: 3 };
export const STALE_AFTER_MS = 180_000;
export const CACHE_TTL_MS = 1_000;
export const FETCH_TIMEOUT_MS = 8_000;
export const MAX_FAILURE_BACKOFF_MS = 15_000;
export const STALE_SUCCESS_MS = 60_000;
export const NBA_CDN_SCOREBOARD_URL = "https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json";
export const NBA_CDN_BOXSCORE_URL = "https://cdn.nba.com/static/json/liveData/boxscore/boxscore_";
