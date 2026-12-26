#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_OVERDUE_MS = 75 * 60 * 1000;
export const DEFAULT_CPU_ERROR_ALERT = 25;

export function evaluateHealth({
  nowMs = Date.now(),
  lastBoardAt,
  meta,
  overdueMs = DEFAULT_OVERDUE_MS,
  cpuCurrent = 0,
  cpuPrevious = 0,
  cpuAlert = DEFAULT_CPU_ERROR_ALERT,
}) {
  const issues = [];
  const lastAt = Date.parse(lastBoardAt ?? "");
  const metaLastAt = Date.parse(meta?.snapshotAt ?? meta?.generatedAt ?? "");
  const effectiveLast = Number.isFinite(lastAt) ? lastAt : metaLastAt;
  const ageMs = Number.isFinite(effectiveLast) ? Math.max(0, nowMs - effectiveLast) : Infinity;
  const overdueAt = Date.parse(meta?.overdueAt ?? "");
  const overdue = !Number.isFinite(ageMs) || ageMs > overdueMs || (Number.isFinite(overdueAt) && nowMs > overdueAt);
  if (overdue) {
    const ageText = Number.isFinite(ageMs) ? `${Math.round(ageMs / 60000)} min old` : "missing";
    const failures = Number(meta?.failures ?? 0);
    issues.push(
      `Board snapshots are overdue (last update ${lastBoardAt ?? meta?.snapshotAt ?? "unknown"}, ${ageText}${failures ? `, last build reported ${failures} failure(s)` : ""}).`,
    );
  }
  const cpuRising = cpuCurrent >= cpuAlert || (cpuCurrent >= 10 && cpuCurrent >= Math.max(10, cpuPrevious * 2));
  if (cpuRising) {
    issues.push(
      `Worker CPU limit errors are rising: ${cpuCurrent} exceededResources invocations in the last hour (previous hour: ${cpuPrevious}).`,
    );
  }
  return {
    ok: issues.length === 0,
    overdue,
    cpuRising,
    ageMs,
    issues,
  };
}

async function d1Query({ accountId, token, dbId, sql, params = [] }) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  if (!res.ok) throw new Error(`D1 HTTP ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`D1: ${body.errors[0].message}`);
  return body.result?.[0]?.results ?? [];
}

async function cpuErrorsInWindow({ accountId, token, since, until }) {
  const query = `query($accountTag:String!,$since:Time!,$until:Time!){
    viewer { accounts(filter:{accountTag:$accountTag}) {
      workersInvocationsAdaptive(limit:100, filter:{datetime_geq:$since, datetime_leq:$until, scriptName:"greenlight-sports"}) {
        dimensions { status }
        sum { requests errors }
      }
    } }
  }`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { accountTag: accountId, since, until } }),
  });
  if (!res.ok) throw new Error(`Cloudflare GraphQL HTTP ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`Cloudflare GraphQL: ${body.errors[0].message}`);
  const groups = body.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
  return groups
    .filter((g) => g.dimensions?.status === "exceededResources")
    .reduce((sum, g) => sum + Number(g.sum?.requests ?? g.sum?.errors ?? 0), 0);
}

function loadDbId() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const raw = readFileSync(path.resolve(here, "..", "wrangler.jsonc"), "utf8");
  const match = raw.match(/"database_id"\s*:\s*"([^"]+)"/);
  if (!match) throw new Error("No database_id in wrangler.jsonc");
  return match[1];
}

async function main() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    console.log("[health] Cloudflare credentials not configured; skipping remote check");
    return;
  }
  const dbId = loadDbId();
  const nowMs = Date.now();
  const rows = await d1Query({
    accountId,
    token,
    dbId,
    sql: "SELECT MAX(fetched_at) AS last_board_at FROM feed_snapshots WHERE url LIKE 'gl-board:%'",
  });
  const metaRows = await d1Query({
    accountId,
    token,
    dbId,
    sql: "SELECT payload FROM feed_snapshots WHERE url = 'gl-schedule:board-snapshots'",
  });
  let meta = null;
  try {
    meta = metaRows[0]?.payload ? JSON.parse(metaRows[0].payload) : null;
  } catch {}
  const since = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const until = new Date(nowMs).toISOString();
  const prevSince = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
  let cpuCurrent = 0;
  let cpuPrevious = 0;
  try {
    cpuCurrent = await cpuErrorsInWindow({ accountId, token, since, until });
    cpuPrevious = await cpuErrorsInWindow({ accountId, token, since: prevSince, until: since });
  } catch (e) {
    console.error("[health] CPU metrics query failed:", e instanceof Error ? e.message : e);
  }
  const result = evaluateHealth({
    nowMs,
    lastBoardAt: rows[0]?.last_board_at ?? null,
    meta,
    overdueMs: Number(process.env.SNAPSHOT_OVERDUE_MS || DEFAULT_OVERDUE_MS),
    cpuCurrent,
    cpuPrevious,
    cpuAlert: Number(process.env.CPU_ERROR_ALERT_THRESHOLD || DEFAULT_CPU_ERROR_ALERT),
  });
  console.log(
    `[health] ok=${result.ok} overdue=${result.overdue} cpuRising=${result.cpuRising} cpuErrorsLastHour=${cpuCurrent} cpuErrorsPrevHour=${cpuPrevious} lastBoardAt=${rows[0]?.last_board_at ?? "none"}`,
  );
  if (!result.ok) {
    const title = `GreenLight alert: ${result.overdue ? "board snapshots overdue" : "Worker CPU errors rising"}`;
    const runUrl = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${process.env.GITHUB_REPOSITORY || ""}/actions/runs/${process.env.GITHUB_RUN_ID || ""}`;
    const body = `${result.issues.join("\n")}\nRun: ${runUrl}`;
    console.error(body);
    try {
      execFileSync("bash", [path.resolve(path.dirname(fileURLToPath(import.meta.url)), "ci-alert.sh")], {
        env: { ...process.env, ALERT_TITLE: title, ALERT_BODY: body },
        stdio: "inherit",
      });
    } catch (e) {
      console.error("[health] alert delivery failed:", e instanceof Error ? e.message : e);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error("[health] failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
