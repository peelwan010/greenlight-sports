import { ESPN_BASE, parseEspnOdds } from "./espn";
import { statmuseMatchScore, statmusePlayerLine } from "./statmuse";
import { applyResults, normalizePlayerName, type MatchResult, type Prediction } from "./ledger";
import {
  countPendingPredictions,
  expireStalePredictionsDetailed,
  markSettledDetailed,
  pendingMatchKeys,
  pendingPredictionsForMatches,
  type D1Like,
} from "./ledger-store";

/** Cap prediction rows settled per run so a backlog settles in batches instead of one large write burst. */
export const SETTLE_MAX_ROWS_PER_RUN = 1000;

export async function collectPendingWithinCap<K extends { sport: string; league: string; matchId: string }>(
  keys: K[],
  fetchKeys: (chunk: K[]) => Promise<Prediction[]>,
  maxRows: number,
  chunkSize = 4,
): Promise<Prediction[]> {
  const accepted: Prediction[] = [];
  for (let i = 0; i < keys.length; i += chunkSize) {
    const chunk = keys.slice(i, i + chunkSize);
    const rows = await fetchKeys(chunk);
    const byMatch = new Map<string, Prediction[]>();
    for (const p of rows) {
      const k = `${p.sport}:${p.league}:${p.matchId}`;
      const g = byMatch.get(k);
      if (g) g.push(p);
      else byMatch.set(k, [p]);
    }
    for (const key of chunk) {
      const group = byMatch.get(`${key.sport}:${key.league}:${key.matchId}`);
      if (!group?.length) continue;
      if (accepted.length && accepted.length + group.length > maxRows) return accepted;
      accepted.push(...group);
      if (accepted.length >= maxRows) return accepted;
    }
  }
  return accepted;
}

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function shiftDate(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

function scoreOf(ev: any): { home: number; away: number; homeHt: number | null; awayHt: number | null; post: boolean } | null {
  const comp = ev?.competitions?.[0];
  const cs: any[] = comp?.competitors ?? [];
  const home = cs.find((c) => c.homeAway === "home");
  const away = cs.find((c) => c.homeAway === "away");
  if (!home || !away) return null;
  const state = ev?.status?.type?.state ?? comp?.status?.type?.state ?? "pre";
  const h = Number(home.score), a = Number(away.score);
  if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
  const htOf = (c: any) => {
    const ls: any[] = c?.linescores ?? [];
    const first = ls?.[0];
    const v = Number(first?.value ?? first?.displayValue ?? first);
    return Number.isFinite(v) && ls.length > 0 ? v : null;
  };
  return { home: h, away: a, homeHt: htOf(home), awayHt: htOf(away), post: state === "post" };
}

export async function footballResult(league: string, matchId: string, matchDate: string, cache: Map<string, any>): Promise<MatchResult | null> {
  for (const offset of [0, -1, 1]) {
    const ymd = shiftDate(matchDate, offset);
    const key = `${league}|${ymd}`;
    let board = cache.get(key);
    if (board === undefined) {
      board = await getJson(`${ESPN_BASE}/soccer/${league}/scoreboard?dates=${ymd}`);
      cache.set(key, board);
    }
    const ev = board?.events?.find((e: any) => String(e.id) === String(matchId));
    if (!ev) continue;
    const sc = scoreOf(ev);
    if (!sc || !sc.post) return null;
    let { homeHt, awayHt } = sc;
    if (homeHt === null || awayHt === null) {
      const sum = await getJson(`${ESPN_BASE}/soccer/${league}/summary?event=${matchId}`);
      const comp = sum?.header?.competitions?.[0];
      const h = comp?.competitors?.find((c: any) => c.homeAway === "home");
      const a = comp?.competitors?.find((c: any) => c.homeAway === "away");
      const first = (c: any) => {
        const ls: any[] = c?.linescores ?? [];
        const v = Number(ls?.[0]?.value ?? ls?.[0]?.displayValue ?? ls?.[0]);
        return Number.isFinite(v) && ls.length > 0 ? v : null;
      };
      homeHt = first(h);
      awayHt = first(a);
    }
    return { sport: "football", matchId, homeScore: sc.home, awayScore: sc.away, homeHtScore: homeHt, awayHtScore: awayHt };
  }
  return null;
}

function parseBoxScore(summary: any): MatchResult["players"] {
  const players: NonNullable<MatchResult["players"]> = {};
  const named: Array<{ key: string; line: NonNullable<MatchResult["players"]>[string] }> = [];
  const groups: any[] = summary?.boxscore?.players ?? [];
  for (const group of groups) {
    for (const statBlock of group?.statistics ?? []) {
      const names: string[] = statBlock?.names ?? [];
      const iPts = names.indexOf("PTS"), iReb = names.indexOf("REB"), iAst = names.indexOf("AST"), iTpm = names.indexOf("3PT");
      if (iPts < 0) continue;
      for (const entry of statBlock?.athletes ?? []) {
        const id = String(entry?.athlete?.id ?? "");
        const stats: string[] = entry?.stats ?? [];
        if (!id || !stats.length) continue;
        const pts = Number(stats[iPts]);
        const reb = iReb >= 0 ? Number(stats[iReb]) : 0;
        const ast = iAst >= 0 ? Number(stats[iAst]) : 0;
        const three = iTpm >= 0 ? String(stats[iTpm] ?? "0-0") : "0-0";
        const tpm = Number(three.split("-")[0]);
        if (![pts, reb, ast, tpm].every(Number.isFinite)) continue;
        const line = { pts, reb, ast, tpm };
        players[id] = line;
        // Board player IDs come from the frozen dataset (NBA.com ids) while ESPN
        // box scores use ESPN ids, so also index by normalized name.
        const name = normalizePlayerName(String(entry?.athlete?.displayName ?? entry?.athlete?.fullName ?? ""));
        if (name) named.push({ key: `name:${name}`, line });
      }
    }
  }
  const counts = new Map<string, number>();
  for (const item of named) counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
  // Only unique names are indexed, so two players sharing a name cannot be confused.
  for (const item of named) if (counts.get(item.key) === 1) players[item.key] = item.line;
  return players;
}

export async function basketballResult(matchId: string, matchDate: string, needPlayers: boolean, cache: Map<string, any>): Promise<MatchResult | null> {
  for (const offset of [0, -1, 1]) {
    const ymd = shiftDate(matchDate, offset);
    const key = `nba|${ymd}`;
    let board = cache.get(key);
    if (board === undefined) {
      board = await getJson(`${ESPN_BASE}/basketball/nba/scoreboard?dates=${ymd}`);
      cache.set(key, board);
    }
    const ev = board?.events?.find((e: any) => String(e.id) === String(matchId));
    if (!ev) continue;
    const sc = scoreOf(ev);
    if (!sc || !sc.post) return null;
    let players: MatchResult["players"];
    if (needPlayers) {
      const sum = await getJson(`${ESPN_BASE}/basketball/nba/summary?event=${matchId}`);
      players = parseBoxScore(sum);
    }
    return { sport: "basketball", matchId, homeScore: sc.home, awayScore: sc.away, players };
  }
  return null;
}

export async function mlbResult(matchId: string, matchDate: string, cache: Map<string, any>): Promise<MatchResult | null> {
  for (const offset of [0, -1, 1]) {
    const ymd = shiftDate(matchDate, offset);
    const key = `mlb|${ymd}`;
    let board = cache.get(key);
    if (board === undefined) {
      board = await getJson(`${ESPN_BASE}/baseball/mlb/scoreboard?dates=${ymd}`);
      cache.set(key, board);
    }
    const ev = board?.events?.find((e: any) => String(e.id) === String(matchId));
    if (!ev) continue;
    const sc = scoreOf(ev);
    if (!sc || !sc.post) return null;
    return { sport: "mlb", matchId, homeScore: sc.home, awayScore: sc.away };
  }
  return null;
}

function tennisCompetitionFromBoard(board: any, matchId: string): any | null {
  for (const ev of board?.events ?? []) {
    for (const grouping of ev?.groupings ?? []) {
      for (const comp of grouping?.competitions ?? []) {
        if (String(comp?.id) === String(matchId)) return comp;
      }
    }
  }
  return null;
}

function tennisSetScore(competitor: any): { sets: number; games: number } {
  const linescores: any[] = Array.isArray(competitor?.linescores) ? competitor.linescores : [];
  let sets = 0;
  let games = 0;
  for (const ls of linescores) {
    const v = Number(ls?.value ?? ls?.displayValue ?? ls);
    if (!Number.isFinite(v)) continue;
    games += v;
    if (ls?.winner === true) sets += 1;
  }
  return { sets, games };
}

export async function tennisResult(matchId: string, matchDate: string, cache: Map<string, any>): Promise<MatchResult | null> {
  for (const tour of ["atp", "wta"]) {
    for (const offset of [0, -1, 1]) {
      const ymd = shiftDate(matchDate, offset);
      const key = `tennis:${tour}|${ymd}`;
      let board = cache.get(key);
      if (board === undefined) {
        board = await getJson(`${ESPN_BASE}/tennis/${tour}/scoreboard?dates=${ymd}`);
        cache.set(key, board);
      }
      const comp = tennisCompetitionFromBoard(board, matchId);
      if (!comp) continue;
      const status = comp?.status?.type;
      const completed = status?.completed === true || status?.state === "post";
      if (!completed) return null;
      const competitors: any[] = comp?.competitors ?? [];
      const home = competitors.find((c) => c?.homeAway === "home") ?? competitors[0];
      const away = competitors.find((c) => c?.homeAway === "away") ?? competitors[1];
      if (!home || !away) return null;
      const hs = tennisSetScore(home);
      const as = tennisSetScore(away);
      let homeScore = hs.sets;
      let awayScore = as.sets;
      const withLinescores = homeScore !== awayScore;
      if (!withLinescores) {
        if (home?.winner === true && away?.winner !== true) { homeScore = 1; awayScore = 0; }
        else if (away?.winner === true && home?.winner !== true) { homeScore = 0; awayScore = 1; }
      }
      const totalGames = hs.games + as.games;
      return {
        sport: "tennis",
        matchId,
        homeScore,
        awayScore,
        totalGames: totalGames > 0 ? totalGames : null,
      };
    }
  }
  return null;
}

const FOOTBALL_TOTAL_KEYS: Record<string, string> = { "1.5": "15", "2.5": "25", "3.5": "35" };

function closingForFootball(closing: NonNullable<ReturnType<typeof parseEspnOdds>>["closing"]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!closing) return out;
  if (closing.home !== null) out.home = closing.home;
  if (closing.draw !== null) out.draw = closing.draw;
  if (closing.away !== null) out.away = closing.away;
  if (closing.totalLine !== null) {
    const suffix = FOOTBALL_TOTAL_KEYS[String(closing.totalLine)];
    if (suffix) {
      if (closing.overOdds !== null) out[`over${suffix}`] = closing.overOdds;
      if (closing.underOdds !== null) out[`under${suffix}`] = closing.underOdds;
    }
  }
  if (closing.spreadHomeLine !== null) {
    const hl = closing.spreadHomeLine;
    if (closing.spreadHomeOdds !== null) out[`hcap_home_${hl > 0 ? "+" : ""}${hl}`] = closing.spreadHomeOdds;
    if (closing.spreadAwayOdds !== null) out[`hcap_away_${-hl > 0 ? "+" : ""}${-hl}`] = closing.spreadAwayOdds;
  }
  return out;
}

function closingForBasketball(closing: NonNullable<ReturnType<typeof parseEspnOdds>>["closing"], rows: Prediction[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!closing) return out;
  if (closing.home !== null) out.ml_home = closing.home;
  if (closing.away !== null) out.ml_away = closing.away;
  if (closing.spreadHomeLine !== null) {
    if (closing.spreadHomeOdds !== null) out.spread_home = closing.spreadHomeOdds;
    if (closing.spreadAwayOdds !== null) out.spread_away = closing.spreadAwayOdds;
  }
  if (closing.totalLine !== null) {
    if (closing.overOdds !== null) out.total_over = closing.overOdds;
    if (closing.underOdds !== null) out.total_under = closing.underOdds;
  }
  void rows;
  return out;
}

function closingPricesByEvent(cache: Map<string, any>, groups: Map<string, Prediction[]>): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const [key, rows] of groups) {
    const first = rows[0];
    if (first.sport !== "football" && first.sport !== "basketball") continue;
    const prefix = first.sport === "football" ? `soccer` : `nba`;
    for (const offset of [0, -1, 1]) {
      const ymd = shiftDate(first.matchDate, offset);
      const board = cache.get(`${prefix}|${ymd}`) ?? cache.get(`${first.league}|${ymd}`);
      const ev = board?.events?.find((e: any) => String(e.id) === String(first.matchId));
      if (!ev) continue;
      const odds = parseEspnOdds(ev.competitions?.[0]);
      if (!odds?.closing) continue;
      const prices = first.sport === "football"
        ? closingForFootball(odds.closing)
        : closingForBasketball(odds.closing, rows);
      if (Object.keys(prices).length > 0) out.set(`${first.sport}:${first.matchId}`, prices);
      break;
    }
  }
  return out;
}

export interface SettleReport {
  checked: number;
  matchesResolved: number;
  settled: number;
  voided: number;
  expired: number;
  remaining: number;
  budgetLimited: boolean;
}

const STALE_EXPIRE_MS = 3 * 24 * 60 * 60 * 1000;
const VOID_GRACE_MS = 6 * 60 * 60 * 1000;

/**
 * Settle due predictions against ESPN final results. Only rows that are still
 * unsettled are touched; grading is deterministic from the final score / box score.
 */
export async function attachPlayerClosingPrices(db: D1Like | null, rows: Prediction[]): Promise<void> {
  const props = rows.filter((p) =>
    p.sport === "basketball" && p.playerId && p.stat && p.side && typeof p.line === "number");
  if (!props.length || !db) return;
  const dates = [...new Set(props.map((p) => String(p.matchDate).slice(0, 10)))];
  let results: any[] = [];
  try {
    const placeholders = dates.map(() => "?").join(",");
    const res = await db.prepare(
      `SELECT event_date, player_id, player_name, stat, line, over_odds, under_odds
       FROM player_closing_lines WHERE sport = 'basketball' AND event_date IN (${placeholders})`,
    ).bind(...dates).all();
    results = (res.results ?? []) as any[];
  } catch (e) {
    console.warn("player closing lines lookup", e);
    return;
  }
  const keyOf = (date: string, id: string, stat: string, line: number) => `${date}|${id}|${stat}|${Number(line).toFixed(2)}`;
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  for (const r of results) {
    const line = Number(r.line);
    if (!Number.isFinite(line)) continue;
    if (r.player_id) byId.set(keyOf(String(r.event_date), String(r.player_id), String(r.stat), line), r);
    if (r.player_name) byName.set(keyOf(String(r.event_date), normalizePlayerName(String(r.player_name)), String(r.stat), line), r);
  }
  for (const p of props) {
    const date = String(p.matchDate).slice(0, 10);
    const line = Number(p.line);
    const name = (p.selectionLabel ?? "").replace(/^(.+?)\s+(?:over|under)\s+.*$/i, "$1").trim();
    const closing = byId.get(keyOf(date, String(p.playerId), String(p.stat), line))
      ?? byName.get(keyOf(date, normalizePlayerName(name), String(p.stat), line));
    if (!closing) continue;
    const over = Number(closing.over_odds);
    const under = Number(closing.under_odds);
    const sideOdds = p.side === "over" ? over : under;
    if (!Number.isFinite(sideOdds) || sideOdds <= 1) continue;
    p.closingOddsDecimal = sideOdds;
    p.closingOddsImplied = 1 / sideOdds;
    if (over > 1 && under > 1) {
      const total = 1 / over + 1 / under;
      p.closingMarketNoVigProb = (p.side === "over" ? 1 / over : 1 / under) / total;
    }
  }
}

export async function settleDuePredictions(db: D1Like | null, now = new Date()): Promise<SettleReport> {
  const cutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  // Rows whose result can no longer be found are closed out so they stop sitting at the
  // head of the queue and blocking newer matches.
  const staleCutoff = new Date(now.getTime() - STALE_EXPIRE_MS).toISOString();
  const expiry = await expireStalePredictionsDetailed(db, staleCutoff, now.toISOString(), { catchUp: true });
  const expired = expiry.changed;
  // Pick matches, not raw rows: one prop-heavy game can hold hundreds of rows and used to
  // consume the whole per-run row cap, leaving other matches unsettled.
  const keys = await pendingMatchKeys(db, cutoff, 60);
  if (!keys.length) {
    const remaining = await countPendingPredictions(db, cutoff);
    return { checked: 0, matchesResolved: 0, settled: 0, voided: 0, expired, remaining, budgetLimited: expiry.limited };
  }
  const pending = await collectPendingWithinCap(
    keys,
    (chunk) => pendingPredictionsForMatches(db, chunk, cutoff),
    SETTLE_MAX_ROWS_PER_RUN,
  );
  if (!pending.length) {
    const remaining = await countPendingPredictions(db, cutoff);
    return { checked: 0, matchesResolved: 0, settled: 0, voided: 0, expired, remaining, budgetLimited: expiry.limited };
  }

  const groups = new Map<string, Prediction[]>();
  for (const p of pending) {
    const k = `${p.sport}:${p.league}:${p.matchId}`;
    const g = groups.get(k);
    if (g) g.push(p);
    else groups.set(k, [p]);
  }

  const cache = new Map<string, any>();
  const results = new Map<string, MatchResult>();
  let checked = 0;
  const maxGroups = 60;
  for (const group of [...groups.values()].slice(0, maxGroups)) {
    const first = group[0];
    checked += group.length;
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
      if (score) {
        res = { sport: first.sport, matchId: first.matchId, homeScore: score.homeScore, awayScore: score.awayScore };
      }
    }
    if (res && first.sport === "basketball" && needPlayers && (!res.players || Object.keys(res.players).length === 0)) {
      const players: NonNullable<MatchResult["players"]> = {};
      const filled = new Set<string>();
      for (const p of group) {
        if (!p.playerId || filled.has(p.playerId)) continue;
        filled.add(p.playerId);
        const name = p.selectionLabel ? p.selectionLabel.replace(/^(.+?)\s+(?:over|under)\s+.*$/i, "$1").trim() : "";
        if (!name) continue;
        const line = (await statmusePlayerLine(name, first.homeTeam, first.matchDate))
          ?? (await statmusePlayerLine(name, first.awayTeam, first.matchDate));
        if (!line) continue;
        players[p.playerId] = { pts: line.pts, reb: line.reb, ast: line.ast, tpm: line.tpm ?? 0 };
      }
      if (Object.keys(players).length) res = { ...res, players };
    }
    if (res) results.set(`${res.sport}:${res.matchId}`, res);
  }

  const updated = applyResults(pending, results, now.toISOString(), "espn");
  // Capture closing prices from the same final-state board so CLV can be measured later.
  const closing = closingPricesByEvent(cache, groups);
  for (const p of updated) {
    const prices = closing.get(`${p.sport}:${p.matchId}`);
    const dec = prices?.[p.selectionKey];
    if (dec && dec > 1) {
      p.closingOddsDecimal = dec;
      p.closingOddsImplied = 1 / dec;
    }
  }
  await attachPlayerClosingPrices(db, updated);
  // Props for players missing from the final box score (DNP, late scratch, parser gap) never
  // grade and used to sit at the head of the queue until the stale cutoff, blocking newer
  // matches. Once a final result has been available past the grace period, void them.
  const voidCutoff = new Date(now.getTime() - VOID_GRACE_MS).toISOString();
  const gradedIds = new Set(updated.map((p) => p.fingerprint));
  const voids: Prediction[] = [];
  for (const p of pending) {
    if (gradedIds.has(p.fingerprint)) continue;
    if (!results.has(`${p.sport}:${p.matchId}`)) continue;
    if (p.matchDate >= voidCutoff) continue;
    voids.push({
      ...p,
      settledAt: now.toISOString(),
      outcome: null,
      actualValue: null,
      settlementDetail: p.playerId ? "void: player not in final box score" : "void: could not be graded from final result",
      settlementSource: "void",
    });
  }
  const settledOutcome = await markSettledDetailed(db, updated, { catchUp: true });
  const voidOutcome = await markSettledDetailed(db, voids, { catchUp: true });
  const remaining = await countPendingPredictions(db, cutoff);
  return {
    checked,
    matchesResolved: results.size,
    settled: settledOutcome.changed,
    voided: voidOutcome.changed,
    expired,
    remaining,
    budgetLimited: expiry.limited || settledOutcome.limited || voidOutcome.limited,
  };
}
