#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_DAILY_WRITE_LIMIT = 100_000;
export const MIGRATION_BOOKKEEPING_WRITES = 1;
const D1_DATABASE = process.env.D1_DATABASE_NAME || "greenlight-ledger";

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

export function splitSqlStatements(sql) {
  const clean = stripSqlComments(sql);
  const statements = [];
  let current = "";
  let quote = null;
  for (const ch of clean) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";") {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

function tableName(raw) {
  const cleaned = String(raw || "").replace(/[;"']/g, "").trim();
  const withoutSchema = cleaned.includes(".") ? cleaned.split(".").pop() : cleaned;
  return withoutSchema.replace(/^[`"[]|[`"\]]$/g, "");
}

function rowsFor(tableRows, table) {
  const n = Number(tableRows?.[table] ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function indexesFor(tableIndexes, table) {
  const n = Number(tableIndexes?.[table] ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Estimate how many D1 rows a migration writes.
 *
 * D1 counts one written row per affected table row plus one per index entry.
 * Creating an index writes 2x the table row count (row rewrite + index entry),
 * matching the observed 48,418-row predictions index build at 96,836 writes.
 */
export function estimateMigrationWrites(sql, tableRows = {}, tableIndexes = {}, opts = {}) {
  const items = [];
  let total = 0;
  const add = (item) => {
    items.push(item);
    total += item.writes;
  };

  for (const rawStatement of splitSqlStatements(sql)) {
    const statement = rawStatement.replace(/\s+/g, " ").trim();
    if (!statement) continue;

    let match = statement.match(/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+([^\s(]+)/i);
    if (match) {
      const table = tableName(match[1]);
      const rows = rowsFor(tableRows, table);
      add({
        kind: "create-index",
        table,
        rows,
        writes: rows * 2,
        detail: `${rows} rows × 2 (row rewrite + index entry)`,
      });
      continue;
    }

    match = statement.match(/^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s+AS\s+SELECT\b.*?\bFROM\s+([^\s;]+)/i);
    if (match) {
      const source = tableName(match[2]);
      const rows = rowsFor(tableRows, source);
      const indexes = indexesFor(tableIndexes, source);
      add({
        kind: "create-table-as-select",
        table: source,
        rows,
        writes: rows * (1 + indexes),
        detail: `${rows} rows × ${1 + indexes} (row + ${indexes} existing indexes)`,
      });
      continue;
    }

    if (/^CREATE\s+(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|TRIGGER)\b/i.test(statement)) {
      const matchTable = statement.match(/^CREATE\s+(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)/i);
      add({
        kind: "create-schema",
        table: matchTable ? tableName(matchTable[1]) : "",
        rows: 0,
        writes: 0,
        detail: "schema only, no rows",
      });
      continue;
    }

    match = statement.match(/^ALTER\s+TABLE\s+([^\s]+)\s+ADD\s+COLUMN\b/i);
    if (match) {
      const table = tableName(match[1]);
      add({
        kind: "add-column",
        table,
        rows: rowsFor(tableRows, table),
        writes: 0,
        detail: "metadata-only ADD COLUMN",
      });
      continue;
    }

    match = statement.match(/^(?:UPDATE|DELETE\s+FROM)\s+([^\s]+)/i);
    if (match) {
      const table = tableName(match[1]);
      const rows = rowsFor(tableRows, table);
      const indexes = indexesFor(tableIndexes, table);
      add({
        kind: /^UPDATE/i.test(statement) ? "update" : "delete",
        table,
        rows,
        writes: rows * (1 + indexes),
        detail: `${rows} rows × ${1 + indexes} (row + ${indexes} indexes)`,
      });
      continue;
    }

    match = statement.match(/^INSERT\s+(?:OR\s+\w+\s+)?(?:REPLACE\s+)?INTO\s+([^\s(]+)/i);
    if (match) {
      const target = tableName(match[1]);
      const from = statement.match(/\bFROM\s+([^\s;]+)/i);
      if (from) {
        const source = tableName(from[1]);
        const rows = rowsFor(tableRows, source);
        const indexes = indexesFor(tableIndexes, source);
        add({
          kind: "insert-select",
          table: source,
          rows,
          writes: rows * (1 + indexes),
          detail: `${rows} rows × ${1 + indexes} (row + ${indexes} indexes)`,
        });
      } else {
        const tuples = (statement.match(/\)\s*,\s*\(/g) ?? []).length + 1;
        add({
          kind: "insert-values",
          table: target,
          rows: tuples,
          writes: tuples,
          detail: `${tuples} literal row${tuples === 1 ? "" : "s"}`,
        });
      }
      continue;
    }

    match = statement.match(/^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?([^\s;]+)/i);
    if (match) {
      const index = tableName(match[1]);
      add({
        kind: "drop-index",
        index,
        rows: 0,
        writes: 1,
        detail: "index metadata only",
      });
      continue;
    }

    match = statement.match(/^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^\s;]+)/i);
    if (match) {
      const table = tableName(match[1]);
      const rows = rowsFor(tableRows, table);
      const indexes = indexesFor(tableIndexes, table);
      add({
        kind: "drop-table",
        table,
        rows,
        writes: rows * (1 + indexes),
        detail: `${rows} rows × ${1 + indexes} (row + ${indexes} indexes)`,
      });
      continue;
    }
  }

  if (opts.includeBookkeeping !== false) {
    add({
      kind: "bookkeeping",
      table: "d1_migrations",
      rows: 1,
      writes: MIGRATION_BOOKKEEPING_WRITES,
      detail: "d1_migrations row",
    });
  }

  return { total, items };
}

export function tablesReferenced(sql) {
  const tables = new Set();
  for (const statement of splitSqlStatements(sql)) {
    const patterns = [
      /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+([^\s(]+)/i,
      /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s+AS\s+SELECT\b.*?\bFROM\s+([^\s;]+)/i,
      /^ALTER\s+TABLE\s+([^\s]+)/i,
      /^(?:UPDATE|DELETE\s+FROM)\s+([^\s]+)/i,
      /^INSERT\s+(?:OR\s+\w+\s+)?(?:REPLACE\s+)?INTO\s+[^\s(]+\s*\([^)]*\)\s*SELECT\b.*?\bFROM\s+([^\s;]+)/i,
      /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^\s;]+)/i,
    ];
    for (const pattern of patterns) {
      const match = statement.replace(/\s+/g, " ").trim().match(pattern);
      if (match) tables.add(tableName(match[match.length - 1]));
    }
  }
  return [...tables].filter(Boolean);
}

function wranglerJson(args) {
  const out = execFileSync("npx", ["wrangler", ...args, "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024,
  });
  const start = out.indexOf("[");
  if (start === -1) throw new Error(`Unexpected wrangler output: ${out.slice(0, 200)}`);
  return JSON.parse(out.slice(start));
}

function readAppliedMigrations() {
  try {
    const parsed = wranglerJson([
      "d1", "execute", D1_DATABASE, "--remote",
      "--command", "SELECT name FROM d1_migrations ORDER BY id",
    ]);
    return new Set((parsed[0]?.results ?? []).map((r) => String(r.name)));
  } catch (e) {
    const text = String(e?.stderr ?? e?.message ?? e);
    if (/no such table/i.test(text)) return new Set();
    throw e;
  }
}

function readTableStats(tables) {
  const rows = {};
  const indexes = {};
  for (const table of tables) {
    if (!/^[A-Za-z0-9_]+$/.test(table)) continue;
    try {
      const count = wranglerJson([
        "d1", "execute", D1_DATABASE, "--remote",
        "--command", `SELECT COUNT(*) AS n FROM ${table}`,
      ]);
      rows[table] = Number(count[0]?.results?.[0]?.n ?? 0);
    } catch {
      rows[table] = 0;
    }
    try {
      const idx = wranglerJson([
        "d1", "execute", D1_DATABASE, "--remote",
        "--command", `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}'`,
      ]);
      indexes[table] = Number(idx[0]?.results?.[0]?.n ?? 0);
    } catch {
      indexes[table] = 0;
    }
  }
  return { rows, indexes };
}

export async function fetchD1WritesToday({ accountId, token, date, fetchImpl = fetch }) {
  const query = `query($accountTag:String!,$date:Date!){
    viewer { accounts(filter:{accountTag:$accountTag}) {
      d1AnalyticsAdaptiveGroups(filter:{date:$date}, limit:100) {
        dimensions { databaseId }
        sum { rowsWritten }
      }
    } }
  }`;
  const res = await fetchImpl("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { accountTag: accountId, date } }),
  });
  if (!res.ok) throw new Error(`Cloudflare GraphQL HTTP ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`Cloudflare GraphQL: ${body.errors[0].message}`);
  const groups = body.data?.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups;
  if (!Array.isArray(groups)) throw new Error("Cloudflare GraphQL returned no D1 analytics");
  return groups.reduce((sum, g) => sum + Number(g.sum?.rowsWritten ?? 0), 0);
}

export function evaluateGuard({ estimate, usedToday, dailyLimit }) {
  const remaining = Math.max(0, dailyLimit - usedToday);
  return {
    remaining,
    allowed: estimate <= remaining,
  };
}

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(here, "..", "migrations");
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const applied = readAppliedMigrations();
  const pending = files.filter((f) => !applied.has(f));
  if (!pending.length) {
    console.log("Migration guard: no pending migrations (latest recorded: " + [...applied].sort().pop() + ").");
    return;
  }

  const migrations = pending.map((name) => ({
    name,
    sql: readFileSync(path.join(migrationsDir, name), "utf8"),
  }));
  const tables = [...new Set(migrations.flatMap((m) => tablesReferenced(m.sql)))];
  const { rows, indexes } = readTableStats(tables);
  const estimates = migrations.map((m) => ({
    name: m.name,
    ...estimateMigrationWrites(m.sql, rows, indexes),
  }));
  const estimate = estimates.reduce((sum, e) => sum + e.total, 0);
  const limit = Math.max(0, Number(process.env.D1_DAILY_WRITE_LIMIT || DEFAULT_DAILY_WRITE_LIMIT));
  const date = process.env.D1_GUARD_DATE || new Date().toISOString().slice(0, 10);

  let usedToday;
  if (process.env.D1_WRITES_USED_TODAY !== undefined) {
    usedToday = Number(process.env.D1_WRITES_USED_TODAY);
  } else {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !token) {
      throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required to estimate today's D1 write usage");
    }
    usedToday = await fetchD1WritesToday({ accountId, token, date });
  }
  if (!Number.isFinite(usedToday)) throw new Error("Today's D1 write usage is not a number");

  console.log(`Migration guard: ${pending.length} pending migration${pending.length === 1 ? "" : "s"} (${pending.join(", ")})`);
  for (const e of estimates) {
    console.log(`  ${e.name}: ${e.total.toLocaleString("en-US")} estimated writes`);
    for (const item of e.items) {
      if (item.writes === 0) continue;
      console.log(`    - ${item.kind} on ${item.table || "(none)"}: ${item.writes.toLocaleString("en-US")} (${item.detail})`);
    }
  }
  console.log(`Estimated total: ${estimate.toLocaleString("en-US")} D1 row writes`);
  console.log(`Today's D1 writes (${date} UTC): ${usedToday.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}`);
  const verdict = evaluateGuard({ estimate, usedToday, dailyLimit: limit });
  if (!verdict.allowed) {
    console.error(
      `STOP: estimated migration writes (${estimate.toLocaleString("en-US")}) exceed remaining daily D1 limit (${verdict.remaining.toLocaleString("en-US")}). Deploy stopped before applying migrations.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`OK: ${verdict.remaining.toLocaleString("en-US")} writes remaining; migration fits.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Migration guard failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
