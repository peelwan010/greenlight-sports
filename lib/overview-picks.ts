import type { OverviewDashboard } from "./dashboard-window";
import type { FootballBoard } from "./football";
import type { BasketballBoard } from "./basketball";
import type { OpportunitySport } from "./decision";
import type { SportsBoard } from "./sports/types";
import { gradePrediction, footballLine, outcomeLabel, sportsSelectionKey, stakeReturn, type MatchResult } from "./ledger";
import { resolveLedgerDb, type D1Like } from "./ledger-store";
import { OVERVIEW_PICK_WRITE_ESTIMATE, reconcileD1WritesBudget, reserveD1WritesBudget, rowsWrittenSum } from "./d1-budget";
import { basketballResult, footballResult, mlbResult, tennisResult } from "./ledger-settle";
import { statmuseMatchScore } from "./statmuse";

export interface OverviewPick {
  pickId: string;
  fingerprint: string;
  publishedAt: string;
  sport: OpportunitySport;
  league: string;
  matchId: string;
  matchDate: string;
  homeTeam: string;
  awayTeam: string;
  playerId: string | null;
  marketGroup: string;
  selectionKey: string;
  selectionLabel: string;
  line: number | null;
  stat: string | null;
  side: string | null;
  modelProb: number;
  fairOdds: number | null;
  oddsDecimal: number | null;
  oddsImplied: number | null;
  edge: number | null;
  ev: number | null;
  decision: string;
  modelVersion: string | null;
  settledAt: string | null;
  outcome: number | null;
  actualValue: number | null;
  settlementDetail: string | null;
  settlementSource: string | null;
}

export interface OverviewPickSummary {
  total: number;
  pending: number;
  settled: number;
  won: number;
  lost: number;
  pushed: number;
  hitRate: number | null;
  avgModelProb: number | null;
  roi: number | null;
  profit: number;
  staked: number;
  recent: OverviewPick[];
}

function hashString(input: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

function lineFromBasketballLabel(group: string, label: string): number | null {
  if (group !== "Spread" && group !== "Total") return null;
  const m = label.match(/([+-]?\d+(?:\.\d+)?)\s*$/);
  return m ? Number(m[1]) : null;
}

function pickFingerprint(p: { sport: string; matchId: string; selectionKey: string; playerId: string | null; stat: string | null; side: string | null; line: number | null }): string {
  return hashString([p.sport, p.matchId, p.selectionKey, p.playerId ?? "", p.stat ?? "", p.side ?? "", p.line ?? ""].join("|"));
}

const COLUMNS = [
  "pick_id", "fingerprint", "published_at", "sport", "league", "match_id", "match_date", "home_team", "away_team",
  "player_id", "market_group", "selection_key", "selection_label", "line", "stat", "side", "model_prob",
  "fair_odds", "odds_decimal", "odds_implied", "edge", "ev", "decision", "model_version",
] as const;

const INSERT_SQL = `INSERT OR IGNORE INTO overview_picks (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`;

type MemoryOverview = { rows: Map<string, OverviewPick> };
const memKey = "__greenlightOverviewPicksMemory";
function mem(): MemoryOverview {
  const g = globalThis as any;
  if (!g[memKey]) g[memKey] = { rows: new Map() };
  return g[memKey] as MemoryOverview;
}
export function resetMemoryOverviewPicks(): void {
  mem().rows.clear();
}

/** Build immutable draft records from the currently published BET/LEAN Overview picks. */
export function overviewPickDrafts(args: {
  overview: OverviewDashboard;
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  sports?: SportsBoard[] | null;
  now?: Date;
}): OverviewPick[] {
  const now = args.now ?? new Date();
  const publishedAt = now.toISOString();
  const out: OverviewPick[] = [];
  for (const o of args.overview.opportunities) {
    if (o.decision !== "STRONG" && o.decision !== "POTENTIAL") continue;
    if (!(o.odds !== null && o.odds > 1)) continue;
    let sport: OpportunitySport;
    let league = "";
    let matchId = "";
    let matchDate = "";
    let homeTeam = "";
    let awayTeam = "";
    let selectionKey = "";
    let line: number | null = null;
    let playerId: string | null = null;
    let stat: string | null = null;
    let side: string | null = null;
    let marketGroup = "";

    if (o.sport === "mlb" || o.sport === "tennis") {
      const board = args.sports?.find((b) => b.sport === o.sport);
      const g = board?.games.find((gm) => o.id.startsWith(`sp:${gm.id}:`));
      if (!board || !g) continue;
      const key = o.id.slice(`sp:${g.id}:`.length);
      const pick = g.picks.find((p) => sportsSelectionKey(g, p) === key);
      if (!pick) continue;
      sport = o.sport;
      league = g.league || board.league;
      matchId = g.id;
      matchDate = g.date;
      homeTeam = g.home?.name ?? g.name;
      awayTeam = g.away?.name ?? "";
      selectionKey = key;
      marketGroup = o.market ?? "Market";
      line = pick.line;
    } else if (o.sport === "football") {
      sport = "football";
      const fx = args.football?.fixtures.find((f) => o.id.startsWith(`fb:${f.id}:`) && (f.home.name === o.match || `${f.home.name} vs ${f.away.name}` === o.match));
      if (!fx) continue;
      league = fx.league;
      matchId = fx.id;
      matchDate = fx.kickoff;
      homeTeam = fx.home.name;
      awayTeam = fx.away.name;
      selectionKey = o.id.slice(`fb:${fx.id}:`.length);
      const sel = fx.markets.find((s) => s.key === selectionKey);
      marketGroup = sel?.group ?? o.market ?? "Market";
      line = footballLine(selectionKey);
    } else if (o.id.startsWith("bb:")) {
      sport = "basketball";
      const g = args.basketball?.games.find((gm) => o.id.startsWith(`bb:${gm.id}:`));
      if (!g) continue;
      league = "nba";
      matchId = g.id;
      matchDate = g.kickoff;
      homeTeam = g.home.name;
      awayTeam = g.away.name;
      selectionKey = o.id.slice(`bb:${g.id}:`.length);
      marketGroup = o.market ?? "Market";
      line = lineFromBasketballLabel(marketGroup, o.selection);
    } else if (o.id.startsWith("prop:")) {
      sport = "basketball";
      const parts = o.id.split(":");
      const p = parts[1] ?? "";
      const s = parts[2] ?? "";
      const l = Number(parts[3]);
      const sd = parts[4] ?? "";
      // Props only persist when they can be linked to a game and player.
      const g = args.basketball?.games.find((gm) => `${o.match}`.includes(gm.home.short) && `${o.match}`.includes(gm.away.short));
      const player = args.basketball?.players.find((pl) => pl.id === p || pl.name === o.player);
      if (!g || !player || !Number.isFinite(l)) continue;
      league = "nba";
      matchId = g.id;
      matchDate = g.kickoff;
      homeTeam = g.home.name;
      awayTeam = g.away.name;
      selectionKey = `prop:${s}:${sd}`;
      marketGroup = "Player prop";
      line = l;
      playerId = player.id || null;
      stat = s;
      side = sd;
    } else {
      continue;
    }
    if (!Number.isFinite(Date.parse(matchDate)) || Date.parse(matchDate) <= now.getTime()) continue;
    if (!playerId && !selectionKey) continue;
    const fingerprint = pickFingerprint({ sport, matchId, selectionKey, playerId, stat, side, line });
    out.push({
      pickId: `op_${fingerprint}`,
      fingerprint,
      publishedAt,
      sport,
      league,
      matchId,
      matchDate,
      homeTeam,
      awayTeam,
      playerId,
      marketGroup,
      selectionKey,
      selectionLabel: o.selection,
      line,
      stat,
      side,
      modelProb: o.calibratedProb,
      fairOdds: o.fairOdds,
      oddsDecimal: o.odds,
      oddsImplied: o.implied,
      edge: o.edge,
      ev: o.ev,
      decision: o.decision,
      modelVersion: args.overview.models[sport] ?? null,
      settledAt: null,
      outcome: null,
      actualValue: null,
      settlementDetail: null,
      settlementSource: null,
    });
  }
  return out;
}

function rowValues(p: OverviewPick): any[] {
  return [
    p.pickId, p.fingerprint, p.publishedAt, p.sport, p.league, p.matchId, p.matchDate, p.homeTeam, p.awayTeam,
    p.playerId, p.marketGroup, p.selectionKey, p.selectionLabel, p.line, p.stat, p.side, p.modelProb,
    p.fairOdds, p.oddsDecimal, p.oddsImplied, p.edge, p.ev, p.decision, p.modelVersion,
  ];
}

/** Persist published picks once. Existing fingerprints are never updated, so history is immutable. */
export async function recordOverviewPicks(db: D1Like | null, picks: OverviewPick[]): Promise<number> {
  if (!picks.length) return 0;
  if (!db) {
    const store = mem();
    let n = 0;
    for (const p of picks) {
      if (store.rows.has(p.fingerprint)) continue;
      store.rows.set(p.fingerprint, p);
      n++;
    }
    return n;
  }
  let inserted = 0;
  for (let i = 0; i < picks.length; i += 30) {
    const chunk = picks.slice(i, i + 30);
    const estimated = chunk.length * OVERVIEW_PICK_WRITE_ESTIMATE;
    const budget = await reserveD1WritesBudget(db, estimated, { live: false });
    if (!budget.allowed) break;
    const results = await db.batch(chunk.map((p) => db.prepare(INSERT_SQL).bind(...rowValues(p))));
    const changed = results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
    inserted += changed;
    await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenSum(results), live: false });
  }
  return inserted;
}

function fromDbRow(r: any): OverviewPick {
  return {
    pickId: r.pick_id,
    fingerprint: r.fingerprint,
    publishedAt: r.published_at,
    sport: r.sport,
    league: r.league,
    matchId: r.match_id,
    matchDate: r.match_date,
    homeTeam: r.home_team,
    awayTeam: r.away_team,
    playerId: r.player_id ?? null,
    marketGroup: r.market_group,
    selectionKey: r.selection_key,
    selectionLabel: r.selection_label,
    line: r.line ?? null,
    stat: r.stat ?? null,
    side: r.side ?? null,
    modelProb: r.model_prob,
    fairOdds: r.fair_odds ?? null,
    oddsDecimal: r.odds_decimal ?? null,
    oddsImplied: r.odds_implied ?? null,
    edge: r.edge ?? null,
    ev: r.ev ?? null,
    decision: r.decision,
    modelVersion: r.model_version ?? null,
    settledAt: r.settled_at ?? null,
    outcome: r.outcome ?? null,
    actualValue: r.actual_value ?? null,
    settlementDetail: r.settlement_detail ?? null,
    settlementSource: r.settlement_source ?? null,
  };
}

export async function listOverviewPicks(db: D1Like | null, limit = 500): Promise<OverviewPick[]> {
  if (!db) {
    return [...mem().rows.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit);
  }
  const res = await db.prepare(`SELECT * FROM overview_picks ORDER BY published_at DESC LIMIT ?`).bind(limit).all();
  return (res.results ?? []).map(fromDbRow);
}

async function pendingOverviewPicks(db: D1Like | null, beforeIso: string): Promise<OverviewPick[]> {
  if (!db) {
    return [...mem().rows.values()].filter((p) => p.settledAt === null && p.matchDate < beforeIso);
  }
  const res = await db.prepare(`SELECT * FROM overview_picks WHERE settled_at IS NULL AND match_date < ? ORDER BY match_date ASC LIMIT 200`).bind(beforeIso).all();
  return (res.results ?? []).map(fromDbRow);
}

async function markOverviewSettled(db: D1Like | null, rows: OverviewPick[], settledAt: string, source: string): Promise<number> {
  if (!rows.length) return 0;
  if (!db) {
    const store = mem();
    let n = 0;
    for (const r of rows) {
      const cur = [...store.rows.values()].find((p) => p.pickId === r.pickId && p.settledAt === null);
      if (!cur) continue;
      store.rows.set(cur.fingerprint, { ...cur, settledAt, outcome: r.outcome, actualValue: r.actualValue, settlementDetail: r.settlementDetail, settlementSource: source });
      n++;
    }
    return n;
  }
  const estimated = rows.length * OVERVIEW_PICK_WRITE_ESTIMATE;
  const budget = await reserveD1WritesBudget(db, estimated, { live: false, reserve: true });
  if (!budget.allowed) return 0;
  const results = await db.batch(
    rows.map((r) =>
      db.prepare(`UPDATE overview_picks SET settled_at = ?, outcome = ?, actual_value = ?, settlement_detail = ?, settlement_source = ?
        WHERE pick_id = ? AND settled_at IS NULL`).bind(settledAt, r.outcome, r.actualValue, r.settlementDetail, source, r.pickId),
    ),
  );
  const changed = results.reduce((acc, r) => acc + (r?.meta?.changes ?? 0), 0);
  await reconcileD1WritesBudget(db, { reserved: estimated, actual: rowsWrittenSum(results), live: false, reserve: true });
  return changed;
}

export interface OverviewSettleReport {
  checked: number;
  settled: number;
  remaining: number;
}

/** Settle published Overview picks once final scores are available. Settled rows are never re-graded. */
export async function settleOverviewPicks(db: D1Like | null, now = new Date()): Promise<OverviewSettleReport> {
  const cutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const pending = await pendingOverviewPicks(db, cutoff);
  if (!pending.length) return { checked: 0, settled: 0, remaining: 0 };
  const cache = new Map<string, any>();
  const results = new Map<string, MatchResult>();
  const groups = new Map<string, OverviewPick[]>();
  for (const p of pending) {
    if (now.getTime() - new Date(p.matchDate).getTime() > 14 * 24 * 3600 * 1000) continue;
    const k = `${p.sport}:${p.league}:${p.matchId}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  for (const group of [...groups.values()].slice(0, 25)) {
    const first = group[0];
    const needPlayers = group.some((p) => p.playerId !== null);
    let res: MatchResult | null = first.sport === "football"
      ? await footballResult(first.league, first.matchId, first.matchDate, cache)
      : first.sport === "basketball"
        ? await basketballResult(first.matchId, first.matchDate, needPlayers, cache)
        : first.sport === "mlb"
          ? await mlbResult(first.matchId, first.matchDate, cache)
          : await tennisResult(first.matchId, first.matchDate, cache);
    if (!res && (first.sport === "football" || first.sport === "basketball")) {
      const score = await statmuseMatchScore(first.sport, first.homeTeam, first.awayTeam, first.matchDate);
      if (score) res = { sport: first.sport, matchId: first.matchId, homeScore: score.homeScore, awayScore: score.awayScore };
    }
    if (res) results.set(`${res.sport}:${res.matchId}`, res);
  }
  const settledAt = now.toISOString();
  const updated: OverviewPick[] = [];
  for (const p of pending) {
    const res = results.get(`${p.sport}:${p.matchId}`);
    if (!res) continue;
    const g = gradePrediction(
      { sport: p.sport, selectionKey: p.selectionKey, line: p.line, playerId: p.playerId, stat: p.stat, side: p.side, selectionLabel: p.selectionLabel },
      res,
    );
    if (!g) continue;
    updated.push({ ...p, settledAt, outcome: g.outcome, actualValue: g.actualValue, settlementDetail: g.detail, settlementSource: "espn" });
  }
  const settled = await markOverviewSettled(db, updated, settledAt, "espn");
  return { checked: pending.length, settled, remaining: pending.length - updated.length };
}

export function summarizeOverviewPicks(picks: OverviewPick[]): OverviewPickSummary {
  const settled = picks.filter((p) => p.settledAt !== null && p.outcome !== null);
  const won = settled.filter((p) => (p.outcome as number) > 0.5).length;
  const lost = settled.filter((p) => (p.outcome as number) < 0.5).length;
  const pushed = settled.filter((p) => (p.outcome as number) === 0.5).length;
  let profit = 0;
  let staked = 0;
  for (const p of settled) {
    if (p.oddsDecimal === null || p.oddsDecimal <= 1) continue;
    const ret = stakeReturn(p.outcome as any, p.oddsDecimal);
    if (ret === null) continue;
    staked += 1;
    profit += ret - 1;
  }
  const decisive = won + lost;
  return {
    total: picks.length,
    pending: picks.filter((p) => p.settledAt === null).length,
    settled: settled.length,
    won,
    lost,
    pushed,
    hitRate: decisive > 0 ? won / decisive : null,
    avgModelProb: picks.length ? picks.reduce((a, p) => a + p.modelProb, 0) / picks.length : null,
    roi: staked > 0 ? profit / staked : null,
    profit,
    staked,
    recent: picks.slice(0, 20),
  };
}

export async function overviewPicksOverview(db: D1Like | null, opts: { settle?: boolean; now?: Date } = {}): Promise<{ summary: OverviewPickSummary; settle: OverviewSettleReport | null; fallback: boolean }> {
  let settle: OverviewSettleReport | null = null;
  try {
    if (opts.settle) settle = await settleOverviewPicks(db, opts.now ?? new Date());
    const picks = await listOverviewPicks(db);
    return { summary: summarizeOverviewPicks(picks), settle, fallback: false };
  } catch {
    const picks = await listOverviewPicks(null);
    return { summary: summarizeOverviewPicks(picks), settle: null, fallback: true };
  }
}

/** Record the currently published Overview picks and settle any due history (safe to call after every refresh). */
export async function syncOverviewPicks(args: {
  overview: OverviewDashboard;
  football: FootballBoard | null;
  basketball: BasketballBoard | null;
  sports?: SportsBoard[] | null;
  now?: Date;
}): Promise<void> {
  try {
    const db = await resolveLedgerDb();
    const drafts = overviewPickDrafts(args);
    await recordOverviewPicks(db, drafts);
    await settleOverviewPicks(db, args.now ?? new Date());
  } catch (e) {
    if (!(e instanceof Error && /no such table/i.test(e.message))) console.error("overview picks", e);
  }
}

export { outcomeLabel };
