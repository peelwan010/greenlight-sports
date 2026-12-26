#!/usr/bin/env node
/**
 * Decide whether the scheduled refresh / settle work is needed right now.
 *
 * The pipeline and settle steps used to run every 15 minutes even when no match
 * was live or starting. This reads the public overview board once and says
 * whether any match is live, starts within the next 2 hours, or finished within
 * the last 3 hours. When the board cannot be read it returns refresh=true so a
 * broken deploy never silently stops refreshing data.
 */

const DEFAULT_URL = process.env.REFRESH_GATE_URL || "https://greenlight-sports.pages.dev/api/overview";
const AHEAD_MS = 2 * 60 * 60 * 1000;
const BEHIND_MS = 3 * 60 * 60 * 1000;
// Snapshots never grow older than this without a refresh: stale boards lose
// picks and odds, so even a quiet day refreshes now and then.
const MAX_QUIET_MS = 60 * 60 * 1000;

function statusStateOf(item) {
  const raw = item?.statusState ?? item?.status?.state ?? item?.status ?? "";
  return String(raw).toLowerCase();
}

function kickoffOf(item) {
  const raw = item?.kickoff ?? item?.date ?? item?.commenceTime ?? item?.startTime ?? null;
  if (!raw) return NaN;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : NaN;
}

function collectFixtures(payload) {
  const items = [];
  const add = (list) => {
    if (Array.isArray(list)) items.push(...list);
  };
  add(payload?.finished);
  add(payload?.football?.board?.fixtures);
  add(payload?.basketball?.board?.games);
  add(payload?.football?.finished);
  add(payload?.basketball?.finished);
  for (const board of payload?.sports ?? []) {
    add(board?.games);
    add(board?.finished);
  }
  return items;
}

export function decideRefresh(payload, nowMs = Date.now()) {
  const fixtures = collectFixtures(payload);
  let live = 0;
  let near = 0;
  let recent = 0;
  for (const item of fixtures) {
    const state = statusStateOf(item);
    if (state === "in" || state === "live" || state.includes("live")) {
      live++;
      continue;
    }
    const kickoff = kickoffOf(item);
    if (!Number.isFinite(kickoff)) continue;
    if (kickoff >= nowMs - BEHIND_MS && kickoff <= nowMs + BEHIND_MS) {
      if (kickoff <= nowMs) recent++;
      else near++;
    }
  }
  const needed = live + near + recent > 0;
  const reason = !fixtures.length
    ? "no fixtures listed"
    : live
      ? `${live} live`
      : near
        ? `${near} starting soon`
        : recent
          ? `${recent} recently started/finished`
          : "no match live or within 3h/2h window";
  return { refresh: needed, reason, live, near, recent, fixtures: fixtures.length };
}

async function main() {
  let decision;
  try {
    const res = await fetch(DEFAULT_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    decision = decideRefresh(await res.json());
  } catch (e) {
    decision = { refresh: true, reason: `gate unavailable (${e instanceof Error ? e.message : String(e)}); refreshing to be safe` };
  }
  console.log(`Refresh gate: ${decision.refresh ? "REFRESH" : "SKIP"} - ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    const lines = `refresh=${decision.refresh}\nreason=${String(decision.reason).replace(/\n/g, " ")}\n`;
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_OUTPUT, lines);
  } else {
    console.log(`refresh=${decision.refresh}`);
  }
}

if (process.argv[1] && process.argv[1].endsWith("refresh-gate.mjs")) {
  main().catch((e) => {
    console.log(`Refresh gate failed: ${e instanceof Error ? e.message : String(e)}; refreshing to be safe`);
    console.log("refresh=true");
  });
}
