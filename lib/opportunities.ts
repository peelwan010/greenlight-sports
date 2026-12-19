import type { FootballBoard, Selection } from "./football";
import type { BasketballBoard, BballGame, PropPick } from "./basketball";
import { evaluateOpportunity, rankOpportunities, type Opportunity, type Reliability } from "./decision";

const FOOTBALL_MAIN_GROUPS = new Set(["Match result", "Total goals", "Both teams to score", "Handicap", "Double chance"]);
const FOOTBALL_VALIDATED = new Set(["home", "draw", "away"]);
const FOOTBALL_WEAK = new Set(["over25", "under25"]);

function footballReliability(s: Selection): Reliability {
  const n = s.hist?.n ?? null;
  const rate = s.hist?.rate ?? null;
  if (FOOTBALL_VALIDATED.has(s.key)) {
    return { level: "validated", label: "Elo/Poisson history, market-anchored price", n, hitRate: rate };
  }
  if (FOOTBALL_WEAK.has(s.key)) {
    return { level: "weak", label: "goals model, walk-forward Platt calibrated", n, hitRate: rate };
  }
  return { level: "untested", label: "no out-of-sample record for this market", n, hitRate: rate };
}

function footballOpp(board: FootballBoard, fixture: FootballBoard["fixtures"][number], s: Selection): Opportunity {
  const hasRatings = !fixture.home.missing && !fixture.away.missing;
  const flags: string[] = [];
  if (!FOOTBALL_VALIDATED.has(s.key) && !FOOTBALL_WEAK.has(s.key)) flags.push("untested-market");
  if (!hasRatings) flags.push("missing-ratings");
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, opening: s.openingOdds } : null);
  const dataQuality = hasRatings ? 1 : 0.6;
  return evaluateOpportunity({
    id: `fb:${fixture.id}:${s.key}`,
    sport: "football",
    league: fixture.league,
    kickoff: fixture.kickoff,
    match: `${fixture.home.name} vs ${fixture.away.name}`,
    market: s.group,
    selection: s.label,
    rawProb: s.prob,
    calibratedProb: s.calibratedProb,
    quote,
    reliability: footballReliability(s),
    dataQuality,
    flags,
  });
}

function basketballMarketOpp(
  game: BballGame,
  s: Selection,
  reliability: Reliability,
  flags: string[] = [],
  dataQuality = 1,
): Opportunity {
  const quote = s.bestOdds !== null
    ? { best: s.bestOdds, american: s.bestAmerican, provider: s.bestProvider, opening: s.openingOdds, bookCount: s.bookCount }
    : (s.odds !== null ? { best: s.odds, american: s.american, provider: null, opening: s.openingOdds } : null);
  return evaluateOpportunity({
    id: `bb:${game.id}:${s.key}`,
    sport: "basketball",
    league: "NBA",
    kickoff: game.kickoff,
    match: `${game.home.short} vs ${game.away.short}`,
    market: s.group,
    selection: s.label,
    rawProb: s.prob,
    calibratedProb: s.calibratedProb,
    quote,
    reliability,
    dataQuality,
    flags,
  });
}

const PROP_BACKTEST_N: Record<string, number> = { pts: 25705, reb: 20564, ast: 20564, pra: 20564, tpm: 20564 };

function propOpp(board: BasketballBoard, pick: PropPick, index: number): Opportunity {
  const playerName = pick.playerName ?? board.players.find((p) => p.id === pick.playerId)?.name ?? "Player";
  const team = pick.team ?? "";
  const opp = pick.opp ?? "";
  const flags = ["gap-unvalidated", "no-odds"];
  if (pick.gapApplied || pick.gapLift) flags.push("gap-unvalidated");
  const n = PROP_BACKTEST_N[pick.stat] ?? null;
  return evaluateOpportunity({
    id: `prop:${pick.playerId ?? playerName}:${pick.stat}:${pick.line}:${pick.side}:${index}`,
    sport: "basketball",
    league: "NBA",
    kickoff: "",
    match: `${team}${opp ? ` vs ${opp}` : ""}`.trim(),
    player: playerName,
    market: `${pick.statLabel} ${pick.side === "over" ? "over" : "under"} ${pick.line}`,
    selection: `${playerName} ${pick.side} ${pick.line} ${pick.statLabel}`,
    rawProb: pick.prob,
    calibratedProb: pick.calibratedProb,
    quote: null,
    reliability: { level: "weak", label: "walk-forward prop backtest", n, hitRate: null },
    dataQuality: 0.8,
    flags,
    injuryStatus: null,
    gapLift: pick.gapLift ?? null,
  });
}

export function buildOpportunities(args: { football: FootballBoard | null; basketball: BasketballBoard | null; now?: Date; horizonDays?: number }): Opportunity[] {
  const now = args.now ?? new Date();
  const horizon = (args.horizonDays ?? 2) * 24 * 3600 * 1000;
  const list: Opportunity[] = [];

  if (args.football) {
    for (const fx of args.football.fixtures) {
      const t = Date.parse(fx.kickoff);
      if (Number.isFinite(t) && (t <= now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
      for (const s of fx.markets) {
        if (!FOOTBALL_MAIN_GROUPS.has(s.group)) continue;
        if (s.odds === null) continue;
        list.push(footballOpp(args.football, fx, s));
      }
    }
  }

  if (args.basketball) {
    for (const g of args.basketball.games) {
      if (g.statusState === "post" || g.statusState === "in") continue;
      const t = Date.parse(g.kickoff);
      if (Number.isFinite(t) && (t < now.getTime() - 2 * 3600 * 1000 || t > now.getTime() + horizon)) continue;
      for (const s of g.markets) {
        if ((s.group === "Moneyline" || s.group === "Spread" || s.group === "Total") && s.odds !== null) {
          list.push(basketballMarketOpp(g, s, { level: "untested", label: "no out-of-sample team-market record", n: null, hitRate: null }, ["untested-market"]));
        }
      }
    }
    for (const [i, p] of args.basketball.topPicks.slice(0, 12).entries()) list.push(propOpp(args.basketball, p, i));
  }

  return rankOpportunities(list);
}
