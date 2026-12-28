import type { BasketballBoard, PropPick } from "./basketball";
import type { FootballBoard, Selection } from "./football";
import type { PickRecommendation, SportsBoard, SportsGame } from "./sports/types";
import { isInvalidPrediction } from "./prediction-flags";

export const LEDGER_SCHEMA_VERSION = 2;
export const FOOTBALL_MODEL_VERSION = "football-poisson-elo-v1";
export const BASKETBALL_MODEL_VERSION = "basketball-ratings-v2";
export const MLB_MODEL_VERSION = "mlb-poisson-elo-v1";
export const TENNIS_MODEL_VERSION = "tennis-markov-elo-v1";
export const RULES_VERSION = "verdict-rules-v1";

export type Sport = "football" | "basketball" | "mlb" | "tennis";
/** Settled outcome: 1 win, 0.75 half win, 0.5 push, 0.25 half loss, 0 loss. */
export type Outcome = 0 | 0.25 | 0.5 | 0.75 | 1;

/**
 * Verdicts that carry a signal worth tracking in the ledger. "green" and "lean"
 * are recommendations; "trap" (football only) flags a selection the model is
 * more optimistic about than history supports, so it is tracked to measure
 * whether it should be faded. "neutral" and "avoid" are context only: the board
 * may show them, the ledger never records them.
 */
export const TRACKED_VERDICTS: readonly string[] = ["green", "lean", "trap"];
export function isTrackedVerdict(verdict: string): boolean {
  return TRACKED_VERDICTS.includes(verdict);
}

export interface NewPrediction {
  fingerprint: string;
  predictedAt: string;
  sport: Sport;
  league: string;
  matchId: string;
  matchDate: string;
  homeTeam: string;
  awayTeam: string;
  marketGroup: string;
  selectionKey: string;
  selectionLabel: string;
  line: number | null;
  playerId: string | null;
  stat: string | null;
  side: string | null;
  verdict: string;
  rawProb: number;
  calibratedProb: number | null;
  modelVersion: string;
  ruleVersion: string;
  ratingsThrough: string | null;
  dataGeneratedAt: string | null;
  boardFetchedAt: string | null;
  oddsDecimal: number | null;
  oddsImplied: number | null;
  oddsAmerican: string | null;
  oddsProvider: string | null;
  /** Closing odds, filled when the settlement source provides them. Null = unavailable (no CLV). */
  closingOddsDecimal?: number | null;
  closingOddsImplied?: number | null;
  /** No-vig market probability for the selected side at prediction time. */
  marketNoVigProb?: number | null;
  /** No-vig market probability for the selected side from the closing over/under pair. */
  closingMarketNoVigProb?: number | null;
}

export interface Prediction extends NewPrediction {
  predictionId: string;
  settledAt: string | null;
  outcome: number | null;
  actualValue: number | null;
  settlementDetail: string | null;
  settlementSource: string | null;
  /** Set on rows produced by a broken model and excluded from accuracy, calibration and training. */
  invalidReason?: string | null;
}

const round4 = (x: number) => Math.round(x * 10000) / 10000;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minimum probability move (10 percentage points) or verdict change that warrants a new ledger row. */
export const MATERIAL_PROB_DELTA = 0.1;
/** Maximum prediction rows per match + selection + line + model version per UTC day (original + 2 revisions). */
export const MAX_PREDICTION_ROWS_PER_SELECTION_PER_DAY = 3;

export function probabilityBucket(rawProb: number): number {
  const p = Math.min(1, Math.max(0, Number.isFinite(rawProb) ? rawProb : 0));
  return Math.min(10, Math.max(0, Math.floor((p * 100) / 10)));
}

export function predictionSelectionKey(p: Pick<NewPrediction, "sport" | "matchId" | "selectionKey" | "line" | "modelVersion" | "ruleVersion">): string {
  const line = p.line === null || p.line === undefined ? "-" : Number(p.line).toFixed(3);
  return [p.modelVersion, p.ruleVersion, p.sport, p.matchId, p.selectionKey, line].join("|");
}

export function isMaterialPredictionChange(
  prev: Pick<NewPrediction, "verdict" | "rawProb">,
  next: Pick<NewPrediction, "verdict" | "rawProb">,
): boolean {
  return prev.verdict !== next.verdict || Math.abs(next.rawProb - prev.rawProb) >= MATERIAL_PROB_DELTA - 1e-9;
}

/**
 * Fingerprint = one material prediction state for match + selection + line + model version.
 * Odds and sub-10-point probability moves share a fingerprint, so snapshot rebuilds
 * with tiny changes are ignored and the original pre-match row is never overwritten.
 */
export async function fingerprintOf(p: Omit<NewPrediction, "fingerprint">): Promise<string> {
  const parts = [
    predictionSelectionKey(p),
    p.verdict,
    String(probabilityBucket(p.rawProb)),
  ];
  return sha256Hex(parts.join("|"));
}

async function withFingerprints(rows: Omit<NewPrediction, "fingerprint">[]): Promise<NewPrediction[]> {
  const seen = new Set<string>();
  const out: NewPrediction[] = [];
  for (const r of rows) {
    const fingerprint = await fingerprintOf(r);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push({ ...r, fingerprint });
  }
  return out;
}

export function footballModelVersion(generatedAt: string | null | undefined): string {
  const day = String(generatedAt ?? "unknown").slice(0, 10);
  return `${FOOTBALL_MODEL_VERSION}@${day}`;
}

/** Track record for one sport computed from settled ledger rows (used for recommendation reliability). */
export function reliabilityFromRows(rows: Prediction[], sport: Sport): { level: "validated" | "weak" | "untested"; label: string; n: number | null; hitRate: number | null } {
  const settled = rows.filter((r) => r.sport === sport && r.settledAt !== null && r.outcome !== null);
  const n = settled.length;
  const hitRate = n > 0 ? settled.reduce((sum, r) => sum + (r.outcome ?? 0), 0) / n : null;
  if (n >= 100 && hitRate !== null) {
    return { level: "validated", label: `settled ${sport.toUpperCase()} board picks`, n, hitRate };
  }
  if (n >= 50) {
    return { level: "weak", label: `settled ${sport.toUpperCase()} board picks`, n, hitRate };
  }
  return { level: "untested", label: `settled ${sport.toUpperCase()} board picks`, n: n > 0 ? n : null, hitRate };
}

export function basketballModelVersion(generatedAt: string | null | undefined): string {
  const day = String(generatedAt ?? "unknown").slice(0, 10);
  return `${BASKETBALL_MODEL_VERSION}@${day}`;
}

export function sportsModelVersion(sport: "mlb" | "tennis", generatedAt: string | null | undefined): string {
  const day = String(generatedAt ?? "unknown").slice(0, 10);
  return `${sport === "mlb" ? MLB_MODEL_VERSION : TENNIS_MODEL_VERSION}@${day}`;
}

export type SportsSelectionKey = "ml_home" | "ml_away" | "spread_home" | "spread_away" | "total_over" | "total_under";

/** Map a multi-sport pick onto the shared selection-key vocabulary used for grading and publishing. */
export function sportsSelectionKey(
  game: { home: { name: string; shortName?: string } | null; away: { name: string; shortName?: string } | null },
  pick: { kind: PickRecommendation["kind"]; selection: string },
): SportsSelectionKey | null {
  const sel = pick.selection.trim().toLowerCase();
  if (pick.kind === "total") {
    if (sel.startsWith("over")) return "total_over";
    if (sel.startsWith("under")) return "total_under";
    return null;
  }
  const matches = (team: { name: string; shortName?: string } | null) => {
    if (!team) return false;
    return [team.name, team.shortName ?? ""]
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean)
      .some((n) => sel.startsWith(n));
  };
  if (matches(game.home)) return pick.kind === "moneyline" ? "ml_home" : "spread_home";
  if (matches(game.away)) return pick.kind === "moneyline" ? "ml_away" : "spread_away";
  return null;
}

const SPORTS_MARKET_GROUP: Record<PickRecommendation["kind"], string> = {
  moneyline: "moneyline",
  spread: "spread",
  total: "total",
};

export async function sportsBoardLedgerRows(board: SportsBoard, dataGeneratedAt: string | null): Promise<NewPrediction[]> {
  const modelVersion = sportsModelVersion(board.sport, dataGeneratedAt);
  const topIds = new Set(board.topPicks.map((p) => p.id));
  const rows: Omit<NewPrediction, "fingerprint">[] = [];
  for (const g of board.games) {
    if (g.status.state !== "pre") continue;
    for (const pick of g.picks) {
      if (!topIds.has(pick.id) && !pick.marketBacked) continue;
      const key = sportsSelectionKey(g, pick);
      if (!key) continue;
      const odds = pick.odds !== null && pick.odds > 1 ? pick.odds : null;
      rows.push({
        predictedAt: board.generatedAt,
        sport: board.sport,
        league: g.league || board.league,
        matchId: g.id,
        matchDate: g.date,
        homeTeam: g.home?.name ?? g.name,
        awayTeam: g.away?.name ?? "",
        marketGroup: SPORTS_MARKET_GROUP[pick.kind],
        selectionKey: key,
        selectionLabel: pick.selection,
        line: pick.line,
        playerId: null,
        stat: null,
        side: null,
        verdict: topIds.has(pick.id) ? "green" : "lean",
        rawProb: pick.modelProb,
        calibratedProb: null,
        modelVersion,
        ruleVersion: RULES_VERSION,
        ratingsThrough: null,
        dataGeneratedAt,
        boardFetchedAt: board.generatedAt,
        oddsDecimal: odds,
        oddsImplied: odds !== null ? 1 / odds : null,
        oddsAmerican: null,
        oddsProvider: g.market?.provider ?? null,
        closingOddsDecimal: null,
        closingOddsImplied: null,
        marketNoVigProb: null,
        closingMarketNoVigProb: null,
      });
    }
  }
  return withFingerprints(rows);
}

/** The numeric line a football selection is priced against, when it has one. */
export function footballLine(key: string): number | null {
  const hcap = key.match(/^hcap_(?:home|away)_([+-]?\d+(?:\.\d+)?)$/);
  if (hcap) return Number(hcap[1]);
  const tot = key.match(/^(?:over|under)(15|25|35)$/);
  if (tot) return Number(`${tot[1][0]}.${tot[1][1]}`);
  const teamTot = key.match(/^(?:home|away)_over(05|15|25)$/);
  if (teamTot) return Number(`${teamTot[1][0]}.${teamTot[1][1]}`);
  return null;
}

/**
 * Policy for what the ledger records: a selection is tracked when the board
 * puts it forward (top pick or model-vs-market pick) or when its verdict
 * carries a signal (green, lean, trap). Neutral and avoid selections are
 * shown for context only and never recorded.
 */
export function isLedgerFootballPick(fx: { topPicks: Selection[]; marketGap: Selection | null; markets: Selection[] }, s: Selection): boolean {
  if (fx.topPicks.some((p) => p.key === s.key)) return true;
  if (fx.marketGap && fx.marketGap.key === s.key) return true;
  return isTrackedVerdict(s.verdict);
}

/**
 * Every tracked football prediction the board produces: the top picks, the
 * model-vs-market pick, and every market selection with a tracked verdict
 * (green, lean or trap).
 */
export async function footballLedgerRows(board: FootballBoard, dataGeneratedAt: string | null): Promise<NewPrediction[]> {
  const modelVersion = footballModelVersion(dataGeneratedAt);
  const rows: Omit<NewPrediction, "fingerprint">[] = [];
  for (const fx of board.fixtures) {
    for (const s of fx.markets) {
      if (s.odds === null) continue;
      if (!isLedgerFootballPick(fx, s)) continue;
      rows.push({
        predictedAt: board.fetchedAt,
        sport: "football",
        league: fx.league,
        matchId: fx.id,
        matchDate: fx.kickoff,
        homeTeam: fx.home.name,
        awayTeam: fx.away.name,
        marketGroup: s.group,
        selectionKey: s.key,
        selectionLabel: s.label,
        line: footballLine(s.key),
        playerId: null,
        stat: null,
        side: null,
        verdict: s.verdict,
        rawProb: s.prob,
        calibratedProb: s.calibratedProb,
        modelVersion,
        ruleVersion: RULES_VERSION,
        ratingsThrough: board.ratingsThrough ?? null,
        dataGeneratedAt,
        boardFetchedAt: board.fetchedAt,
        oddsDecimal: s.odds,
        oddsImplied: s.implied,
        oddsAmerican: s.american,
        oddsProvider: fx.odds?.provider ?? null,
        closingOddsDecimal: null,
        closingOddsImplied: null,
        marketNoVigProb: s.marketVerified === true ? (s.bestNoVigProb ?? null) : null,
        closingMarketNoVigProb: null,
      });
    }
  }
  return withFingerprints(rows);
}

/** Only a fresh bookmaker quote is a recordable prop pick; model-only thresholds are analysis. */
export function isVerifiedPropPick(pick: PropPick): boolean {
  return pick.marketVerified === true
    && pick.lineSource === "bookmaker"
    && typeof pick.decimalOdds === "number"
    && Number.isFinite(pick.decimalOdds)
    && pick.decimalOdds > 1;
}

function propLedgerBase(
  player: { id: string; name: string; team?: string; opp?: string },
  pick: PropPick,
  ctx: { game: { id: string; kickoff: string; league?: string; home: { abbr: string; name?: string }; away: { abbr: string; name?: string } }; predictedAt: string; modelVersion: string; ratingsThrough: string | null; dataGeneratedAt: string | null },
): Omit<NewPrediction, "fingerprint"> {
  const odds = isVerifiedPropPick(pick) ? pick.decimalOdds! : null;
  return {
    predictedAt: ctx.predictedAt,
    sport: "basketball",
    league: ctx.game.league ?? "nba",
    matchId: ctx.game.id,
    matchDate: ctx.game.kickoff,
    homeTeam: ctx.game.home.name ?? ctx.game.home.abbr,
    awayTeam: ctx.game.away.name ?? ctx.game.away.abbr,
    marketGroup: `Player props / ${pick.statLabel}`,
    selectionKey: `player:${player.id}:${pick.stat}:${pick.side}:${pick.line}`,
    selectionLabel: `${player.name} ${pick.side} ${pick.line} ${pick.statLabel}`,
    line: pick.line,
    playerId: player.id,
    stat: pick.stat,
    side: pick.side,
    verdict: pick.verdict,
    rawProb: pick.prob,
    calibratedProb: pick.calibratedProb,
    modelVersion: ctx.modelVersion,
    ruleVersion: RULES_VERSION,
    ratingsThrough: ctx.ratingsThrough,
    dataGeneratedAt: ctx.dataGeneratedAt,
    boardFetchedAt: ctx.predictedAt,
    oddsDecimal: odds,
    oddsImplied: odds !== null ? 1 / odds : null,
    oddsAmerican: null,
    oddsProvider: odds !== null ? (pick.bookmaker ?? pick.source ?? null) : null,
    closingOddsDecimal: null,
    closingOddsImplied: null,
    marketNoVigProb: odds !== null ? (pick.noVigProb ?? null) : null,
    closingMarketNoVigProb: null,
  };
}

export function teamLine(key: string, odds: any): number | null {
  if (key === "spread_home") return odds?.spreadHomeLine ?? null;
  if (key === "spread_away") {
    if (odds?.spreadAwayLine !== null && odds?.spreadAwayLine !== undefined) return odds.spreadAwayLine;
    return odds?.spreadHomeLine !== null && odds?.spreadHomeLine !== undefined ? -odds.spreadHomeLine : null;
  }
  if (key === "total_over" || key === "total_under") return odds?.totalLine ?? null;
  return null;
}

/**
 * Every tracked basketball prediction, using the same policy as football: the
 * team picks (top picks and the model-vs-market pick), team markets with a
 * tracked verdict, all recommended player props, and any alt or milestone prop
 * with a tracked verdict. Neutral and avoid rows are never recorded.
 */
export async function basketballLedgerRows(board: BasketballBoard, dataGeneratedAt: string | null): Promise<NewPrediction[]> {
  const modelVersion = basketballModelVersion(dataGeneratedAt);
  const rows: Omit<NewPrediction, "fingerprint">[] = [];
  const games = new Map(board.games.map((g) => [g.id, g]));

  for (const g of board.games) {
    const pickKeys = new Set([...g.topPicks.map((s) => s.key), g.marketGap?.key].filter(Boolean) as string[]);
    for (const s of g.markets) {
      if (!pickKeys.has(s.key) && !isTrackedVerdict(s.verdict)) continue;
      rows.push({
        predictedAt: board.fetchedAt,
        sport: "basketball",
        league: "nba",
        matchId: g.id,
        matchDate: g.kickoff,
        homeTeam: g.home.name,
        awayTeam: g.away.name,
        marketGroup: s.group,
        selectionKey: s.key,
        selectionLabel: s.label,
        line: teamLine(s.key, g.odds),
        playerId: null,
        stat: null,
        side: null,
        verdict: s.verdict,
        rawProb: s.prob,
        calibratedProb: s.calibratedProb,
        modelVersion,
        ruleVersion: RULES_VERSION,
        ratingsThrough: board.ratingsThrough ?? null,
        dataGeneratedAt,
        boardFetchedAt: board.fetchedAt,
        oddsDecimal: s.odds,
        oddsImplied: s.implied,
        oddsAmerican: s.american,
        oddsProvider: g.odds?.provider ?? null,
        closingOddsDecimal: null,
        closingOddsImplied: null,
        marketNoVigProb: s.marketVerified === true ? (s.bestNoVigProb ?? null) : null,
        closingMarketNoVigProb: null,
      });
    }
  }

  for (const player of board.players) {
    const g = games.get(player.gameId);
    if (!g) continue;
    const ctx = {
      game: { id: g.id, kickoff: g.kickoff, league: "nba", home: g.home, away: g.away },
      predictedAt: board.fetchedAt,
      modelVersion,
      ratingsThrough: board.ratingsThrough ?? null,
      dataGeneratedAt,
    };
    // One main real bookmaker line per player and stat, including skipped
    // (neutral/avoid) verdicts; alternate lines are never stored. The pick's
    // original prediction and odds are copied unchanged.
    const storedStats = new Set<string>();
    for (const p of [...player.recommended, ...player.allProps]) {
      if (storedStats.has(p.stat)) continue;
      if (p.isMainLine !== true || !isVerifiedPropPick(p)) continue;
      storedStats.add(p.stat);
      rows.push(propLedgerBase(player, p, ctx));
    }
  }
  return withFingerprints(rows);
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export interface MatchResult {
  sport: Sport;
  /** Total games played (tennis totals settle on this instead of the set score). */
  totalGames?: number | null;
  matchId: string;
  homeScore: number;
  awayScore: number;
  homeHtScore?: number | null;
  awayHtScore?: number | null;
  players?: Record<string, { pts: number; reb: number; ast: number; tpm: number }>;
}

export interface Grade {
  outcome: Outcome;
  actualValue: number | null;
  detail: string;
}

const win = (ok: boolean): 0 | 1 => (ok ? 1 : 0);

/** Human label for a settled outcome. */
export function outcomeLabel(outcome: number): string {
  if (outcome >= 0.875) return "win";
  if (outcome >= 0.625) return "half win";
  if (outcome > 0.375) return "push";
  if (outcome > 0.125) return "half loss";
  return "loss";
}

const roundQuarter = (line: number): number => Math.round(line * 4) / 4;

/**
 * Settle a handicap line: `diff` is the side's score minus the opponent's and
 * `line` is the handicap applied to that side (negative gives points away).
 * Half and whole lines settle to win, push or loss. Quarter lines (x.25, x.75)
 * are two half-stakes on the adjacent half lines, so they settle to 0.75
 * (half win), 0.5 (push) or 0.25 (half loss).
 */
export function settleLine(diff: number, line: number): Outcome {
  const q = roundQuarter(line);
  const half = Math.round(q * 2) / 2;
  if (Math.abs(q - half) > 1e-9) {
    return ((settleLine(diff, q - 0.25) + settleLine(diff, q + 0.25)) / 2) as Outcome;
  }
  const margin = diff + half;
  return margin > 0 ? 1 : margin === 0 ? 0.5 : 0;
}

/**
 * Settle a total (over/under) line with the same quarter-line split as
 * `settleLine`. A whole-number line on the exact total is a push (0.5).
 */
export function settleOverUnder(total: number, line: number, side: "over" | "under"): Outcome {
  const q = roundQuarter(line);
  const half = Math.round(q * 2) / 2;
  if (Math.abs(q - half) > 1e-9) {
    return ((settleOverUnder(total, q - 0.25, side) + settleOverUnder(total, q + 0.25, side)) / 2) as Outcome;
  }
  if (total === half) return 0.5;
  const over = total > half;
  return (side === "over" ? over : !over) ? 1 : 0;
}

/** Stake return per 1 unit staked for a settled bet at decimal odds `odds` (odds <= 1 treated as no price). */
export function stakeReturn(outcome: Outcome, odds: number): number | null {
  if (!Number.isFinite(odds) || odds <= 1) return null;
  if (outcome >= 0.5) return 1 + (outcome - 0.5) * 2 * (odds - 1);
  return outcome * 2;
}

export function gradeFootballMarket(key: string, r: MatchResult): Grade | null {
  const hg = r.homeScore, ag = r.awayScore, tot = hg + ag;
  const hasHt = r.homeHtScore !== undefined && r.homeHtScore !== null && r.awayHtScore !== undefined && r.awayHtScore !== null;
  const detail = `${hg}-${ag}`;

  if (key === "home") return { outcome: win(hg > ag), actualValue: hg - ag, detail };
  if (key === "draw") return { outcome: win(hg === ag), actualValue: hg - ag, detail };
  if (key === "away") return { outcome: win(ag > hg), actualValue: hg - ag, detail };

  const dc: Record<string, boolean> = { dc_home: hg >= ag, dc_12: hg !== ag, dc_away: ag >= hg };
  if (key in dc) return { outcome: win(dc[key]), actualValue: hg - ag, detail };

  if (key === "dnb_home" || key === "dnb_away") {
    if (hg === ag) return { outcome: 0.5, actualValue: 0, detail: "draw, stake returned" };
    return { outcome: win(key === "dnb_home" ? hg > ag : ag > hg), actualValue: hg - ag, detail };
  }

  const hcap = key.match(/^hcap_(home|away)_([+-]?\d+(?:\.\d+)?)$/);
  if (hcap) {
    const side = hcap[1];
    const line = Number(hcap[2]);
    const diff = side === "home" ? hg - ag : ag - hg;
    const outcome = settleLine(diff, line);
    return { outcome, actualValue: diff + line, detail: `${detail} (${side} ${line > 0 ? "+" : ""}${line})` };
  }

  const total = key.match(/^(over|under)(15|25|35)$/);
  if (total) {
    const line = Number(`${total[2][0]}.${total[2][1]}`);
    const outcome = settleOverUnder(tot, line, total[1] as "over" | "under");
    const label = outcomeLabel(outcome);
    return { outcome, actualValue: tot, detail: label === "win" || label === "loss" ? detail : `${detail} (${label})` };
  }

  if (key === "btts") return { outcome: win(hg > 0 && ag > 0), actualValue: tot, detail };
  if (key === "btts_no") return { outcome: win(!(hg > 0 && ag > 0)), actualValue: tot, detail };

  const teamTot = key.match(/^(home|away)_over(05|15|25)$/);
  if (teamTot) {
    const goals = teamTot[1] === "home" ? hg : ag;
    const line = Number(`${teamTot[2][0]}.${teamTot[2][1]}`);
    return { outcome: settleOverUnder(goals, line, "over"), actualValue: goals, detail };
  }

  if (key === "home_cs") return { outcome: win(ag === 0), actualValue: ag, detail };
  if (key === "away_cs") return { outcome: win(hg === 0), actualValue: hg, detail };
  if (key === "home_win_to_nil") return { outcome: win(hg > ag && ag === 0), actualValue: hg - ag, detail };
  if (key === "away_win_to_nil") return { outcome: win(ag > hg && hg === 0), actualValue: ag - hg, detail };
  if (key === "odd") return { outcome: win(tot % 2 === 1), actualValue: tot, detail };
  if (key === "even") return { outcome: win(tot % 2 === 0), actualValue: tot, detail };

  const margin = hg - ag;
  const margins: Record<string, boolean> = {
    margin_home_1: margin === 1, margin_home_2p: margin >= 2, margin_draw: margin === 0,
    margin_away_1: margin === -1, margin_away_2p: margin <= -2,
  };
  if (key in margins) return { outcome: win(margins[key]), actualValue: margin, detail };

  const cs = key.match(/^cs_(\d+)_(\d+)$/);
  if (cs) return { outcome: win(hg === Number(cs[1]) && ag === Number(cs[2])), actualValue: tot, detail };

  if (key.startsWith("ht_") || key.startsWith("htft_")) {
    if (!hasHt) return null;
    const hh = r.homeHtScore as number, ha = r.awayHtScore as number;
    const htResult = hh > ha ? "H" : hh === ha ? "D" : "A";
    const ftResult = hg > ag ? "H" : hg === ag ? "D" : "A";
    const htDetail = `HT ${hh}-${ha}, FT ${hg}-${ag}`;
    if (key === "ht_home") return { outcome: win(hh > ha), actualValue: hh - ha, detail: htDetail };
    if (key === "ht_draw") return { outcome: win(hh === ha), actualValue: hh - ha, detail: htDetail };
    if (key === "ht_away") return { outcome: win(ha > hh), actualValue: hh - ha, detail: htDetail };
    if (key === "ht_over05") return { outcome: win(hh + ha >= 1), actualValue: hh + ha, detail: htDetail };
    if (key === "ht_over15") return { outcome: win(hh + ha >= 2), actualValue: hh + ha, detail: htDetail };
    const htft = key.match(/^htft_([HDA])_([HDA])$/);
    if (htft) return { outcome: win(htResult === htft[1] && ftResult === htft[2]), actualValue: null, detail: htDetail };
  }
  return null;
}

function gradeBasketballMarket(key: string, line: number | null, r: MatchResult): Grade | null {
  const hs = r.homeScore, as = r.awayScore, tot = hs + as;
  const detail = `${hs}-${as}`;
  if (key === "ml_home") return { outcome: win(hs > as), actualValue: hs - as, detail };
  if (key === "ml_away") return { outcome: win(as > hs), actualValue: hs - as, detail };
  if ((key === "spread_home" || key === "spread_away") && line !== null) {
    const diff = key === "spread_home" ? hs - as : as - hs;
    return { outcome: settleLine(diff, line), actualValue: diff + line, detail };
  }
  if ((key === "total_over" || key === "total_under") && line !== null) {
    const outcome = settleOverUnder(tot, line, key === "total_over" ? "over" : "under");
    const label = outcomeLabel(outcome);
    return { outcome, actualValue: tot, detail: label === "win" || label === "loss" ? detail : `${detail} (${label})` };
  }
  return null;
}

/** Lowercase, unaccented letters/digits only, so board and box-score spellings match. */
export function normalizePlayerName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function propPlayerName(label: string | null | undefined): string {
  const m = label?.match(/^(.+?) (?:over|under) /i);
  return m ? normalizePlayerName(m[1]) : "";
}

function gradeProp(
  p: Pick<Prediction, "playerId" | "stat" | "side" | "line"> & { selectionLabel?: string | null },
  r: MatchResult,
): Grade | null {
  if (!p.playerId || !p.stat || !p.side || p.line === null) return null;
  const name = propPlayerName(p.selectionLabel);
  const s = r.players?.[p.playerId] ?? (name ? r.players?.[`name:${name}`] : undefined);
  if (!s) return null;
  const value = p.stat === "pts" ? s.pts : p.stat === "reb" ? s.reb : p.stat === "ast" ? s.ast : p.stat === "tpm" ? s.tpm : s.pts + s.reb + s.ast;
  const outcome = settleOverUnder(value, p.line, p.side as "over" | "under");
  const label = outcomeLabel(outcome);
  if (label === "push") return { outcome, actualValue: value, detail: "push" };
  const suffix = label === "win" || label === "loss" ? "" : ` (${label})`;
  return { outcome, actualValue: value, detail: `${value} vs line ${p.line}${suffix}` };
}

function gradeSportsMarket(key: string, line: number | null, r: MatchResult): Grade | null {
  const hs = r.homeScore, as = r.awayScore;
  const detail = `${hs}-${as}`;
  if (key === "ml_home") return { outcome: win(hs > as), actualValue: hs - as, detail };
  if (key === "ml_away") return { outcome: win(as > hs), actualValue: hs - as, detail };
  if ((key === "spread_home" || key === "spread_away") && line !== null) {
    const diff = key === "spread_home" ? hs - as : as - hs;
    return { outcome: settleLine(diff, line), actualValue: diff + line, detail };
  }
  if ((key === "total_over" || key === "total_under") && line !== null) {
    const tot = r.sport === "tennis" && r.totalGames !== undefined && r.totalGames !== null ? r.totalGames : hs + as;
    const outcome = settleOverUnder(tot, line, key === "total_over" ? "over" : "under");
    const label = outcomeLabel(outcome);
    return { outcome, actualValue: tot, detail: label === "win" || label === "loss" ? detail : `${detail} (${label})` };
  }
  return null;
}

/** Grade one stored prediction against a finished match. Returns null when the data is not enough. */
export function gradePrediction(p: Pick<Prediction, "sport" | "selectionKey" | "line" | "playerId" | "stat" | "side"> & { selectionLabel?: string | null }, r: MatchResult): Grade | null {
  if (p.sport === "football") return gradeFootballMarket(p.selectionKey, r);
  if (p.sport === "basketball") return p.playerId ? gradeProp(p, r) : gradeBasketballMarket(p.selectionKey, p.line, r);
  return p.playerId ? gradeProp(p, r) : gradeSportsMarket(p.selectionKey, p.line, r);
}

/** Apply finished results to unsettled ledger rows. Settled rows are never re-graded. */
export function applyResults(rows: Prediction[], results: Map<string, MatchResult>, settledAt: string, source: string): Prediction[] {
  const out: Prediction[] = [];
  for (const row of rows) {
    if (row.settledAt) continue;
    const r = results.get(`${row.sport}:${row.matchId}`);
    if (!r) continue;
    const g = gradePrediction(row, r);
    if (!g) continue;
    out.push({ ...row, settledAt, outcome: g.outcome, actualValue: g.actualValue, settlementDetail: g.detail, settlementSource: source });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/** One predicted-probability decile: how often that bucket was predicted vs how often it happened. */
export interface CalibrationBin {
  bin: string;
  n: number;
  meanProb: number;
  observed: number;
}

export interface Slice {
  /** Decided predictions (pushes excluded). */
  n: number;
  /**
   * Expected share of wins: a full win counts 1, a half win 0.75, a half loss
   * 0.25 and a full loss 0. `hitRate = hits / n`.
   */
  hits: number;
  hitRate: number | null;
  /** Pushes (stake returned): counted and reported, never silently dropped. */
  pushes: number;
  halfWins: number;
  halfLosses: number;
  meanProb: number | null;
  brier: number | null;
  logLoss: number | null;
  ece: number | null;
  /** Total staked on rows that carry actual bookmaker odds (1 unit per row). */
  stake: number;
  /** Gross return of those stakes; half wins and half losses split the stake across two half-lines. */
  returned: number;
  roi: number | null;
  /** Closing line value where closing odds exist: mean(closing implied prob - implied prob at the odds taken). */
  meanClv: number | null;
  closingN: number;
  /** Share of settled priced picks that took a better price than the closing line. */
  beatCloseRate?: number | null;
  calibration: CalibrationBin[];
}

export type EvalRow = Pick<Prediction, "rawProb" | "outcome" | "oddsDecimal" | "calibratedProb" | "closingOddsDecimal" | "closingOddsImplied">;

const eps = 1e-6;
const clip = (p: number) => Math.min(1 - eps, Math.max(eps, p));

/**
 * Score settled predictions: hit rate, predicted vs observed probability
 * (mean probability and calibration bins), Brier score, log loss, expected
 * calibration error, ROI on actual bookmaker odds, and closing line value
 * where closing odds were recorded. Pushes are counted in `pushes` and left
 * out of the skill scores; half wins and half losses are scored at 0.75/0.25.
 */
/** Additive per-slice totals, shared by the row evaluator and the D1 SQL aggregation. */
export interface EvalStats {
  n: number;
  hits: number;
  pushes: number;
  halfWins: number;
  halfLosses: number;
  sumP: number;
  brier: number;
  logLoss: number;
  stake: number;
  returned: number;
  clvSum: number;
  closingN: number;
  beatClose: number;
  bins: Array<{ n: number; p: number; y: number }>;
}

export function emptyEvalStats(): EvalStats {
  return {
    n: 0,
    hits: 0,
    pushes: 0,
    halfWins: 0,
    halfLosses: 0,
    sumP: 0,
    brier: 0,
    logLoss: 0,
    stake: 0,
    returned: 0,
    clvSum: 0,
    closingN: 0,
    beatClose: 0,
    bins: Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 })),
  };
}

export function addEvalStats(target: EvalStats, add: EvalStats): EvalStats {
  target.n += add.n;
  target.hits += add.hits;
  target.pushes += add.pushes;
  target.halfWins += add.halfWins;
  target.halfLosses += add.halfLosses;
  target.sumP += add.sumP;
  target.brier += add.brier;
  target.logLoss += add.logLoss;
  target.stake += add.stake;
  target.returned += add.returned;
  target.clvSum += add.clvSum;
  target.closingN += add.closingN;
  target.beatClose += add.beatClose;
  for (let i = 0; i < target.bins.length; i++) {
    target.bins[i].n += add.bins[i]?.n ?? 0;
    target.bins[i].p += add.bins[i]?.p ?? 0;
    target.bins[i].y += add.bins[i]?.y ?? 0;
  }
  return target;
}

export function sliceFromStats(s: EvalStats): Slice {
  const calibration: CalibrationBin[] = s.bins
    .map((b, i) => ({ bin: `${i * 10}-${i * 10 + 10}%`, n: b.n, meanProb: b.n ? b.p / b.n : 0, observed: b.n ? b.y / b.n : 0 }))
    .filter((b) => b.n > 0);
  if (!s.n) {
    return {
      n: 0,
      hits: 0,
      hitRate: null,
      pushes: s.pushes,
      halfWins: 0,
      halfLosses: 0,
      meanProb: null,
      brier: null,
      logLoss: null,
      ece: null,
      stake: 0,
      returned: 0,
      roi: null,
      meanClv: null,
      closingN: 0,
      beatCloseRate: null,
      calibration,
    };
  }
  const ece = s.bins.reduce((acc, b) => (b.n ? acc + (b.n / s.n) * Math.abs(b.p / b.n - b.y / b.n) : acc), 0);
  return {
    n: s.n,
    hits: s.hits,
    hitRate: s.hits / s.n,
    pushes: s.pushes,
    halfWins: s.halfWins,
    halfLosses: s.halfLosses,
    meanProb: s.sumP / s.n,
    brier: s.brier / s.n,
    logLoss: s.logLoss / s.n,
    ece,
    stake: s.stake,
    returned: s.returned,
    roi: s.stake > 0 ? s.returned / s.stake - 1 : null,
    meanClv: s.closingN > 0 ? s.clvSum / s.closingN : null,
    closingN: s.closingN,
    beatCloseRate: s.closingN > 0 ? s.beatClose / s.closingN : null,
    calibration,
  };
}

export function evaluateRows(rows: EvalRow[], useCalibrated = false): Slice {
  const stats = emptyEvalStats();
  for (const r of rows) {
    const y = r.outcome as Outcome | null | undefined;
    if (y === null || y === undefined) continue;
    const label = outcomeLabel(y);
    if (label === "push") {
      stats.pushes++;
      continue;
    }
    stats.n++;
    const p = clip(useCalibrated && r.calibratedProb !== null && r.calibratedProb !== undefined ? r.calibratedProb : r.rawProb);
    stats.hits += y;
    if (label === "half win") stats.halfWins++;
    if (label === "half loss") stats.halfLosses++;
    stats.sumP += p;
    stats.brier += (p - y) ** 2;
    stats.logLoss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    const b = Math.min(9, Math.floor(p * 10));
    stats.bins[b].n++;
    stats.bins[b].p += p;
    stats.bins[b].y += y;
    const pay = r.oddsDecimal ? stakeReturn(y, r.oddsDecimal) : null;
    if (pay !== null) {
      stats.stake += 1;
      stats.returned += pay;
      const closingImplied = r.closingOddsImplied ?? (r.closingOddsDecimal && r.closingOddsDecimal > 1 ? 1 / r.closingOddsDecimal : null);
      if (closingImplied !== null && closingImplied !== undefined) {
        stats.clvSum += closingImplied - 1 / r.oddsDecimal!;
        if (1 / r.oddsDecimal! < closingImplied) stats.beatClose++;
        stats.closingN++;
      }
    }
  }
  return sliceFromStats(stats);
}

export function sliceBy<T, K extends string>(rows: T[], keyOf: (r: T) => K): Record<K, T[]> {
  const out = {} as Record<K, T[]>;
  for (const r of rows) {
    const k = keyOf(r);
    (out[k] ??= []).push(r);
  }
  return out;
}

export type MetricGroup = Slice & { total: number; pending: number };

/** Metrics slices the ledger exposes: overall, by sport, market, confidence verdict, model version and sport x market. */
export interface MetricsSummary {
  overall: MetricGroup;
  bySport: Record<string, MetricGroup>;
  byMarket: Record<string, MetricGroup>;
  byConfidence: Record<string, MetricGroup>;
  byModelVersion: Record<string, MetricGroup>;
  bySportMarket: Record<string, MetricGroup>;
}

const isPending = (r: Prediction) => r.outcome === null || r.outcome === undefined;
const isPush = (r: Prediction) => r.outcome !== null && r.outcome !== undefined && outcomeLabel(r.outcome) === "push";

export function summarizeMetrics(input: Prediction[], useCalibrated = false): MetricsSummary {
  const rows = input.filter((r) => !isInvalidPrediction(r));
  const group = (keyOf: (r: Prediction) => string) => {
    const out: Record<string, MetricGroup> = {};
    for (const [k, rs] of Object.entries(sliceBy(rows, keyOf))) {
      out[k] = { ...evaluateRows(rs, useCalibrated), total: rs.length, pending: rs.filter(isPending).length };
    }
    return out;
  };
  return {
    overall: { ...evaluateRows(rows, useCalibrated), total: rows.length, pending: rows.filter(isPending).length },
    bySport: group((r) => r.sport),
    byMarket: group((r) => r.marketGroup),
    byConfidence: group((r) => r.verdict),
    byModelVersion: group((r) => r.modelVersion),
    bySportMarket: group((r) => `${r.sport}:${r.marketGroup}`),
  };
}

/**
 * Ledger summary used by GET /api/ledger and the report. `settled` counts
 * decided rows, `pushes` counts stakes returned and `pending` counts rows
 * awaiting a result, so total = settled + pushes + pending.
 */
export function summarizeLedger(input: Prediction[], useCalibrated = false) {
  const rows = input.filter((r) => !isInvalidPrediction(r));
  const bySportVerdict: Record<string, MetricGroup> = {};
  for (const [sport, sportRows] of Object.entries(sliceBy(rows, (r) => r.sport))) {
    for (const [verdict, vRows] of Object.entries(sliceBy(sportRows, (r) => r.verdict))) {
      bySportVerdict[`${sport}:${verdict}`] = { ...evaluateRows(vRows, useCalibrated), total: vRows.length, pending: vRows.filter(isPending).length };
    }
  }
  return {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    total: rows.length,
    settled: rows.filter((r) => !isPending(r) && !isPush(r)).length,
    pushes: rows.filter(isPush).length,
    pending: rows.filter(isPending).length,
    firstPredictedAt: rows.reduce<string | null>((m, r) => (!m || r.predictedAt < m ? r.predictedAt : m), null),
    lastPredictedAt: rows.reduce<string | null>((m, r) => (!m || r.predictedAt > m ? r.predictedAt : m), null),
    bySportVerdict,
    metrics: summarizeMetrics(rows, useCalibrated),
  };
}
