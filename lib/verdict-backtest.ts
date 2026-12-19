import { recommendPlayerProp, propVerdict, type BballStat, type PropPick } from "./basketball";
import { eloBucket, footballVerdict, histFromProfile, pickScore, rawMarkets, type Selection } from "./football";
import type { Verdict } from "./format";
import { evaluateRows, gradeFootballMarket, outcomeLabel, sliceBy, stakeReturn, type Outcome, type Slice } from "./ledger";

/**
 * Exact-rule backtest. The replay inputs (Ratings/Elos/profiles before kick-off) are
 * produced by scripts/replay_football.py and scripts/replay_basketball.py; every rule
 * decision below is made by calling the production functions themselves
 * (rawMarkets, histFromProfile, footballVerdict, pickScore, recommendPlayerProp, propVerdict).
 */

export const BBALL_FLOORS: Record<BballStat, number> = { pts: 4.5, reb: 2.0, ast: 1.8, tpm: 0.9, pra: 7.0 };
const STAT_KEYS: BballStat[] = ["pts", "reb", "ast", "tpm", "pra"];

function clamp(x: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, x));
}

export interface FootballReplayMatch {
  season: string; date: string; home: string; away: string;
  hg: number; ag: number; hthg: number | null; htag: number | null;
  lh: number; la: number; rho: number; eloDiff: number;
  market: { odds: Record<string, number>; open?: Record<string, number> | null; prob: Record<string, number> } | null;
}

export interface FootballReplay {
  profiles: Record<string, { all: any; buckets: Record<string, any> }>;
  matches: FootballReplayMatch[];
}

export interface BacktestPrediction {
  date: string;
  market: string;
  group: string;
  verdict: Verdict;
  rawProb: number;
  outcome: Outcome | null;
  odds: number | null;
  oddsDecimal: number | null;
  closingOddsDecimal?: number | null;
  closingOddsImplied?: number | null;
  calibratedProb: number | null;
  marketProb: number | null;
  topPick: boolean;
  /** Whether the 3-season history sample backing the verdict was large enough (n >= 40). */
  histN: number;
  stat?: string;
}

export interface FootballBacktestResult {
  predictions: BacktestPrediction[];
  matches: number;
  topPickSummary: Slice;
  byVerdict: Record<string, Slice>;
  byMarket: Record<string, Slice>;
  byGroup: Record<string, Slice>;
  withMarket: number;
}

const MARKET_KEYS = ["home", "draw", "away", "over25", "under25"];

export function runFootballReplay(replay: FootballReplay): FootballBacktestResult {
  const predictions: BacktestPrediction[] = [];
  for (const m of replay.matches) {
    const prof = replay.profiles[m.season];
    if (!prof) continue;
    const bucketProf = prof.buckets[eloBucket(m.eloDiff)] ?? prof.all;
    const { sels: raw } = rawMarkets(m.lh, m.la, m.rho);
    const sels: Selection[] = raw.map((s) => {
      const hist = histFromProfile(bucketProf, s.key);
      return {
        ...s, hist, verdict: footballVerdict(s.prob, hist), odds: null, american: null, implied: null, edge: null, ev: null,
        calibratedProb: s.prob, bestOdds: null, bestAmerican: null, bestProvider: null, bookCount: 0,
        openingOdds: null, closingOdds: null, movementDelta: null,
      };
    });
    const pickPool = sels.filter((s) => s.group !== "Correct score" && s.group !== "Half-time / Full-time");
    const greens = pickPool.filter((s) => s.verdict === "green").sort((a, b) => pickScore(b) - pickScore(a));
    const leans = pickPool.filter((s) => s.verdict === "lean").sort((a, b) => pickScore(b) - pickScore(a));
    const topPicks = [...greens, ...leans].slice(0, 4);
    if (topPicks.length === 0) topPicks.push(...pickPool.sort((a, b) => pickScore(b) - pickScore(a)).slice(0, 2));
    const topKeys = new Set(topPicks.map((s) => s.key));

    const result = { sport: "football" as const, matchId: `${m.date}|${m.home}|${m.away}`, homeScore: m.hg, awayScore: m.ag, homeHtScore: m.hthg, awayHtScore: m.htag };
    for (const s of sels) {
      const g = gradeFootballMarket(s.key, result);
      const hasMarket = m.market && MARKET_KEYS.includes(s.key);
      const closingOdds = hasMarket ? m.market!.odds[s.key] ?? null : null;
      // Price taken: the pre-close market average; falls back to closing when no opening price exists.
      const takenOdds = hasMarket ? m.market!.open?.[s.key] ?? closingOdds : null;
      predictions.push({
        date: m.date,
        market: s.key,
        group: s.group,
        verdict: s.verdict,
        rawProb: s.prob,
        outcome: g ? g.outcome : null,
        odds: takenOdds,
        oddsDecimal: takenOdds,
        closingOddsDecimal: closingOdds,
        closingOddsImplied: hasMarket ? m.market!.prob[s.key] ?? null : null,
        calibratedProb: null,
        marketProb: hasMarket ? m.market!.prob[s.key] : null,
        topPick: topKeys.has(s.key),
        histN: s.hist?.n ?? 0,
      });
    }
  }
  const settled = predictions.filter((p) => p.outcome !== null);
  return {
    predictions,
    matches: replay.matches.length,
    topPickSummary: evaluateRows(settled.filter((p) => p.topPick)),
    byVerdict: Object.fromEntries(Object.entries(sliceBy(settled, (p) => p.verdict)).map(([k, v]) => [k, evaluateRows(v)])),
    byMarket: Object.fromEntries(Object.entries(sliceBy(settled, (p) => p.market)).map(([k, v]) => [k, evaluateRows(v)])),
    byGroup: Object.fromEntries(Object.entries(sliceBy(settled, (p) => p.group)).map(([k, v]) => [k, evaluateRows(v)])),
    withMarket: replay.matches.filter((m) => m.market).length,
  };
}

/** Agreement between the model's pick and the market favourite on 1X2, graded by result. */
export function marketComparison(replay: FootballReplay, predictions: BacktestPrediction[]) {
  let agree = 0, agreeHits = 0, disagree = 0, disagreeHits = 0;
  const marketRows: { rawProb: number; marketProb: number; outcome: Outcome; odds: number | null; closingProb: number }[] = [];
  for (const m of replay.matches) {
    if (!m.market) continue;
    const result = { sport: "football" as const, matchId: "", homeScore: m.hg, awayScore: m.ag };
    const mk = rawMarkets(m.lh, m.la, m.rho);
    for (const key of MARKET_KEYS) {
      const prob = key === "home" ? mk.home : key === "draw" ? mk.draw : key === "away" ? mk.away : mk.sels.find((s) => s.key === key)!.prob;
      const mp = m.market.prob[key];
      const g = gradeFootballMarket(key, result);
      const y = g && outcomeLabel(g.outcome) !== "push" ? g.outcome : null;
      if (y === null) continue;
      // Price taken = opening market average; closing odds/prob are kept for CLV.
      marketRows.push({ rawProb: prob, marketProb: mp, outcome: y, odds: m.market.open?.[key] ?? m.market.odds[key] ?? null, closingProb: mp });
    }
    // 1X2 favourite agreement
    const marketFav = ["home", "draw", "away"].sort((a, b) => m.market!.prob[b] - m.market!.prob[a]);
    const modelPick = mk.home >= mk.draw && mk.home >= mk.away ? "home" : mk.away >= mk.draw ? "away" : "draw";
    const marketPick = marketFav[0];
    const won = (modelPick === "home" && m.hg > m.ag) || (modelPick === "draw" && m.hg === m.ag) || (modelPick === "away" && m.ag > m.hg);
    if (modelPick === marketPick) { agree++; if (won) agreeHits++; } else { disagree++; if (won) disagreeHits++; }
  }
  const n = marketRows.length;
  const meanBrierModel = marketRows.reduce((a, r) => a + (r.rawProb - r.outcome) ** 2, 0) / n;
  const meanBrierMarket = marketRows.reduce((a, r) => a + (r.marketProb - r.outcome) ** 2, 0) / n;
  const eps = 1e-6;
  const ll = (p: number, y: number) => -(y * Math.log(clamp(p, eps, 1 - eps)) + (1 - y) * Math.log(1 - clamp(p, eps, 1 - eps)));
  const meanLLModel = marketRows.reduce((a, r) => a + ll(r.rawProb, r.outcome), 0) / n;
  const meanLLMarket = marketRows.reduce((a, r) => a + ll(r.marketProb, r.outcome), 0) / n;
  // Model edge bets: where the model's prob exceeds the no-vig market prob by >= 4 points at prob >= 40%.
  const edgeBets = marketRows.filter((r) => r.rawProb >= 0.4 && r.rawProb - r.marketProb >= 0.04 && r.odds);
  const edgeStake = edgeBets.length;
  // Stakes settled at the pre-close price taken; CLV compares the closing no-vig
  // probability with the probability implied by the price taken.
  const edgeReturn = edgeBets.reduce((a, r) => a + (stakeReturn(r.outcome, r.odds as number) ?? 0), 0);
  const edgeClv = edgeBets.map((r) => r.closingProb - 1 / (r.odds as number)).filter((x) => Number.isFinite(x));
  return {
    nMarketPredictions: n,
    brier: { model: meanBrierModel, market: meanBrierMarket },
    logLoss: { model: meanLLModel, market: meanLLMarket },
    favouriteAgreement: { agree, agreeHits, agreeRate: agree ? agreeHits / agree : null, disagree, disagreeHits, disagreeRate: disagree ? disagreeHits / disagree : null },
    edgeBets: {
      n: edgeStake,
      roi: edgeStake ? edgeReturn / edgeStake - 1 : null,
      meanClv: edgeClv.length ? edgeClv.reduce((a, b) => a + b, 0) / edgeClv.length : null,
      clvN: edgeClv.length,
    },
  };
}

export interface BasketballReplay {
  factors: Record<string, Record<string, Record<string, number>>>;
  players: {
    id: string; name: string; team: string; pos: string;
    rows: { date: string; opp: string; min: number; pts: number; reb: number; ast: number; tpm: number }[];
    prev: { date: string; opp: string; min: number; pts: number; reb: number; ast: number; tpm: number }[];
  }[];
}

export interface BasketballBacktestResult {
  predictions: BacktestPrediction[];
  byVerdict: Record<string, Slice>;
  byStat: Record<string, Slice>;
  byStatVerdict: Record<string, Slice>;
  topPickSummary: Slice;
  players: number;
}

const statValue = (r: { pts: number; reb: number; ast: number; tpm: number }, stat: BballStat): number =>
  stat === "pts" ? r.pts : stat === "reb" ? r.reb : stat === "ast" ? r.ast : stat === "tpm" ? r.tpm : r.pts + r.reb + r.ast;

export function runBasketballReplay(replay: BasketballReplay): BasketballBacktestResult {
  const predictions: BacktestPrediction[] = [];
  let playersUsed = 0;
  for (const player of replay.players) {
    const rows = player.rows;
    if (rows.length < 8) continue;
    let used = false;
    for (let i = 7; i < rows.length; i++) {
      const game = rows[i];
      const prior = rows.slice(0, i);
      const pp = player.prev;
      if (!prior.length) continue;
      const minutesLast5 = prior.slice(-5).reduce((a, r) => a + r.min, 0) / Math.min(5, prior.length);
      const seasonMin = prior.reduce((a, r) => a + r.min, 0) / prior.length;
      const minRatio = clamp(minutesLast5 / Math.max(seasonMin, 1), 0.85, 1.15);
      const picks: { pick: PropPick; verdict: Verdict; stat: BballStat; value: number }[] = [];
      for (const stat of STAT_KEYS) {
        const series = prior.map((r) => statValue(r, stat));
        const prevSeries = pp.map((r) => statValue(r, stat));
        const oppFactor = replay.factors[stat]?.[game.date]?.[game.opp] ?? 1;
        const { rec } = recommendPlayerProp({ stat, series, prevSeries, oppFactor, gapFactor: 1, minRatio, withoutSeries: [], floors: BBALL_FLOORS });
        const verdict = propVerdict(rec.prob, rec.blendedHit, rec.consistency, "recommended");
        const value = statValue(game, stat);
        const outcome: 0 | 0.5 | 1 = value === rec.line ? 0.5 : ((rec.side === "over") === (value > rec.line) ? 1 : 0);
        picks.push({ pick: rec, verdict, stat, value });
        predictions.push({
          date: game.date, market: `${stat}:${rec.side}`, group: "Player props", verdict, rawProb: rec.prob,
          outcome, odds: null, oddsDecimal: null, calibratedProb: null, marketProb: null, topPick: false, histN: Math.max(rec.hitSeason?.n ?? 0, rec.hitLast10?.n ?? 0), stat,
        });
        used = true;
      }
      // Live "top pick": the single highest-scoring recommended prop of this game.
      const bestIdx = picks.reduce((best, p, idx) => (scoreProp(p.pick) > scoreProp(picks[best].pick) ? idx : best), 0);
      const start = predictions.length - picks.length;
      predictions[start + bestIdx].topPick = true;
    }
    if (used) playersUsed++;
  }
  const settled = predictions.filter((p) => p.outcome !== null);
  const statVerdict: Record<string, Slice> = {};
  for (const [stat, rows] of Object.entries(sliceBy(settled, (p) => p.stat ?? "?"))) {
    for (const [verdict, v] of Object.entries(sliceBy(rows, (p) => p.verdict))) statVerdict[`${stat}:${verdict}`] = evaluateRows(v);
  }
  return {
    predictions,
    byVerdict: Object.fromEntries(Object.entries(sliceBy(settled, (p) => p.verdict)).map(([k, v]) => [k, evaluateRows(v)])),
    byStat: Object.fromEntries(Object.entries(sliceBy(settled, (p) => p.stat ?? "?")).map(([k, v]) => [k, evaluateRows(v)])),
    byStatVerdict: statVerdict,
    topPickSummary: evaluateRows(settled.filter((p) => p.topPick)),
    players: playersUsed,
  };
}

function scoreProp(p: PropPick): number {
  return p.prob * 0.55 + p.blendedHit * 0.3 + (p.consistency / 100) * 0.15;
}
