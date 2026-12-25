import type { RefreshStatus } from "../refresh";

export type LeagueKey = "mlb" | "tennis";

export interface SportsTeam {
  id: string;
  name: string;
  shortName: string;
  abbreviation: string;
  logo: string | null;
  score: number | null;
  record: string | null;
  winner: boolean;
}

export interface SportsGameStatus {
  state: "pre" | "in" | "post";
  detail: string;
  completed: boolean;
}

export interface SimulationDetail {
  runs: number;
  homeWinPct: number;
  awayWinPct: number;
  drawPct: number | null;
  meanHome: number;
  meanAway: number;
  meanTotal: number;
  p10Total: number;
  p90Total: number;
  p10Margin: number;
  p90Margin: number;
  /** Probability that the total lands on exactly this line (e.g. whole-number totals). */
  pushProb: number | null;
  probabilities: Record<string, number>;
}

export interface SportsModel {
  method: string;
  homeWinProb: number;
  awayWinProb: number;
  drawProb: number | null;
  expectedHome: number;
  expectedAway: number;
  fairSpreadHome: number;
  fairTotal: number;
  confidence: number;
  uncertainty: string;
  simulation: SimulationDetail;
  inputs: string[];
}

export interface MarketQuote {
  provider: string;
  bookCount: number;
  moneyline: { home: number | null; away: number | null; draw: number | null };
  spread: { homeLine: number | null; home: number | null; awayLine: number | null; away: number | null };
  total: { line: number | null; over: number | null; under: number | null };
  noVig: { home: number | null; draw: number | null; away: number | null; over: number | null; under: number | null };
  noVigSpread?: { home: number | null; away: number | null };
}

export interface PickRecommendation {
  id: string;
  gameId: string;
  sport: LeagueKey;
  league: string;
  gameName: string;
  startsAt: string;
  kind: "moneyline" | "spread" | "total";
  label: string;
  selection: string;
  line: number | null;
  odds: number | null;
  /** Probability of winning given the bet does not push. */
  modelProb: number;
  marketProb: number | null;
  /** Chance the stake is returned on a whole-number line, when the model can compute it. */
  pushProb?: number | null;
  edgePct: number | null;
  confidence: number;
  reason: string;
  marketBacked: boolean;
}

export interface PlayerProjection {
  player: string;
  team: string;
  stat: string;
  projection: number;
  unit: string;
  confidence: number;
  source: string;
}

export interface SportsGame {
  id: string;
  sport: LeagueKey;
  league: string;
  name: string;
  shortName: string;
  date: string;
  status: SportsGameStatus;
  venue: string | null;
  round: string | null;
  home: SportsTeam | null;
  away: SportsTeam | null;
  model: SportsModel;
  market: MarketQuote | null;
  picks: PickRecommendation[];
  players: PlayerProjection[];
  explanation: string[];
}

export interface SportsRefresh {
  status: RefreshStatus;
  attemptedAt: string;
  sources: { name: string; ok: boolean; detail?: string }[];
}

export interface SportsBoard {
  sport: LeagueKey;
  league: string;
  label: string;
  generatedAt: string;
  season: string | null;
  seasonPhase: string | null;
  refresh: SportsRefresh;
  games: SportsGame[];
  topPicks: PickRecommendation[];
  methods: string[];
  dataNotes: string[];
  /** True when the sport is disabled in settings and no provider data was fetched. */
  disabled?: boolean;
}

export function emptyMarket(): MarketQuote | null {
  return null;
}
