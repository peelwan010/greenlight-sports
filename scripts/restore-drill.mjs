#!/usr/bin/env node
// Restore drill: loads a D1 SQL export into an isolated local Wrangler database
// and checks the restored row counts. Usage:
//   node scripts/restore-drill.mjs <backup.sql[.gz]> [--expect-predictions <n>] [--db greenlight-ledger] [--keep]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

function parseArgs(argv) {
  const opts = { file: null, expect: null, db: "greenlight-ledger", keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--expect-predictions") opts.expect = Number(argv[++i]);
    else if (a === "--db") opts.db = argv[++i];
    else if (a === "--keep") opts.keep = true;
    else if (!a.startsWith("--") && !opts.file) opts.file = a;
    else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  if (!opts.file) {
    console.error("Usage: node scripts/restore-drill.mjs <backup.sql[.gz]> [--expect-predictions <n>] [--db <name>] [--keep]");
    process.exit(2);
  }
  if (opts.expect !== null && !Number.isFinite(opts.expect)) {
    console.error("--expect-predictions must be a number");
    process.exit(2);
  }
  return opts;
}

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
}

const MAX_STATEMENT_BYTES = 90000;
const CHUNK_BYTES = 70000;

// Split a SQL dump into individual statements without breaking quoted strings
// or comments. D1 rejects any single statement over 100 KB.
function splitStatements(sql) {
  const statements = [];
  let start = 0;
  let i = 0;
  let single = false;
  let double = false;
  let lineComment = false;
  let blockComment = false;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      i++;
    } else if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 2;
      } else i++;
    } else if (single) {
      if (ch === "'" && next === "'") i += 2;
      else if (ch === "'") {
        single = false;
        i++;
      } else i++;
    } else if (double) {
      if (ch === '"' && next === '"') i += 2;
      else if (ch === '"') {
        double = false;
        i++;
      } else i++;
    } else if (ch === "-" && next === "-") {
      lineComment = true;
      i += 2;
    } else if (ch === "/" && next === "*") {
      blockComment = true;
      i += 2;
    } else if (ch === "'") {
      single = true;
      i++;
    } else if (ch === '"') {
      double = true;
      i++;
    } else if (ch === ";") {
      statements.push(sql.slice(start, i + 1));
      start = i + 1;
      i++;
    } else i++;
  }
  if (start < sql.length) {
    const rest = sql.slice(start);
    if (rest.trim()) statements.push(rest);
  }
  return statements;
}

function splitEncoded(decoded, maxBytes) {
  const chunks = [];
  let current = "";
  let bytes = 0;
  for (const ch of decoded) {
    const encoded = ch === "'" ? "''" : ch;
    const size = Buffer.byteLength(encoded, "utf8");
    if (bytes + size > maxBytes && bytes > 0) {
      chunks.push(current);
      current = "";
      bytes = 0;
    }
    current += encoded;
    bytes += size;
  }
  if (bytes > 0 || chunks.length === 0) chunks.push(current);
  return chunks;
}

function splitSqlList(text) {
  const items = [];
  let start = 0;
  let i = 0;
  let single = false;
  let double = false;
  let depth = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (single) {
      if (ch === "'" && next === "'") i += 2;
      else if (ch === "'") {
        single = false;
        i++;
      } else i++;
    } else if (double) {
      if (ch === '"' && next === '"') i += 2;
      else if (ch === '"') {
        double = false;
        i++;
      } else i++;
    } else if (ch === "'") {
      single = true;
      i++;
    } else if (ch === '"') {
      double = true;
      i++;
    } else if (ch === "(") {
      depth++;
      i++;
    } else if (ch === ")") {
      depth--;
      i++;
    } else if (ch === "," && depth === 0) {
      items.push(text.slice(start, i).trim());
      start = i + 1;
      i++;
    } else i++;
  }
  items.push(text.slice(start).trim());
  return items;
}

function encodeStatement(statement) {
  if (Buffer.byteLength(statement, "utf8") <= MAX_STATEMENT_BYTES) return [statement];
  const match = /^(\s*INSERT\s+INTO\s+)("(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s*\(([^)]*)\)\s*VALUES\s*\(/i.exec(statement);
  if (!match) return [statement];
  const prefix = match[1];
  const table = match[2];
  const columns = splitSqlList(match[3]);
  const valuesStart = match[0].length;
  let i = valuesStart;
  let single = false;
  let double = false;
  let depth = 0;
  let valuesEnd = -1;
  while (i < statement.length) {
    const ch = statement[i];
    const next = statement[i + 1];
    if (single) {
      if (ch === "'" && next === "'") i += 2;
      else if (ch === "'") {
        single = false;
        i++;
      } else i++;
    } else if (double) {
      if (ch === '"' && next === '"') i += 2;
      else if (ch === '"') {
        double = false;
        i++;
      } else i++;
    } else if (ch === "'") {
      single = true;
      i++;
    } else if (ch === '"') {
      double = true;
      i++;
    } else if (ch === "(") {
      depth++;
      i++;
    } else if (ch === ")") {
      if (depth === 0) {
        valuesEnd = i;
        break;
      }
      depth--;
      i++;
    } else i++;
  }
  if (valuesEnd === -1) return [statement];
  const tail = statement.slice(valuesEnd + 1).trim();
  if (tail !== ";" && tail !== "") return [statement];
  const values = splitSqlList(statement.slice(valuesStart, valuesEnd));
  if (values.length !== columns.length) return [statement];

  const literal = (value) => {
    const m = /^'([\s\S]*)'$/.exec(value);
    if (!m) return null;
    // Reject blob literals such as X'...'.
    if (m[1].includes("'") && !/^(?:[^']|'')*$/.test(m[1])) return null;
    return m[1].replace(/''/g, "'");
  };

  const replaced = new Set();
  const buildInsert = () => {
    const parts = values.map((value, idx) => (replaced.has(idx) ? "''" : value));
    return `${prefix}${table} (${columns.join(", ")}) VALUES (${parts.join(", ")});`;
  };
  for (let idx = 0; idx < values.length; idx++) {
    const decoded = literal(values[idx]);
    if (decoded !== null && Buffer.byteLength(values[idx], "utf8") > 5000) replaced.add(idx);
  }
  let insert = buildInsert();
  while (Buffer.byteLength(insert, "utf8") > MAX_STATEMENT_BYTES) {
    let largest = -1;
    let largestBytes = 0;
    for (let idx = 0; idx < values.length; idx++) {
      if (replaced.has(idx)) continue;
      if (literal(values[idx]) === null) continue;
      const bytes = Buffer.byteLength(values[idx], "utf8");
      if (bytes > largestBytes) {
        largest = idx;
        largestBytes = bytes;
      }
    }
    if (largest === -1) return [statement];
    replaced.add(largest);
    insert = buildInsert();
  }

  const out = [insert];
  for (const idx of [...replaced].sort((a, b) => a - b)) {
    const decoded = literal(values[idx]);
    if (decoded === null) continue;
    for (const chunk of splitEncoded(decoded, CHUNK_BYTES)) {
      out.push(
        `UPDATE ${table} SET ${columns[idx]} = ${columns[idx]} || '${chunk}' WHERE rowid = last_insert_rowid();`,
      );
    }
  }
  return out;
}

function prepareSql(sql) {
  return splitStatements(sql).flatMap(encodeStatement).join("\n");
}

const opts = parseArgs(process.argv.slice(2));
const work = mkdtempSync(path.join(tmpdir(), "gl-restore-drill-"));
try {
  const raw = readFileSync(opts.file);
  const sql = opts.file.endsWith(".gz") ? gunzipSync(raw) : raw;
  const sqlPath = path.join(work, "restore.sql");
  writeFileSync(sqlPath, prepareSql(sql.toString("utf8")));
  const persist = path.join(work, "state");

  wrangler(["d1", "execute", opts.db, "--local", "--persist-to", persist, "--file", sqlPath]);

  const out = wrangler([
    "d1",
    "execute",
    opts.db,
    "--local",
    "--persist-to",
    persist,
    "--json",
    "--command",
    "SELECT (SELECT COUNT(*) FROM predictions) AS predictions, (SELECT COUNT(*) FROM d1_migrations) AS migrations",
  ]);
  const parsed = JSON.parse(out.slice(out.indexOf("[")));
  const row = parsed?.[0]?.results?.[0];
  if (!row) throw new Error("restore drill could not read restored tables");
  const predictions = Number(row.predictions);
  const migrations = Number(row.migrations);
  console.log(`restore drill ok: predictions=${predictions} migrations=${migrations}`);
  if (opts.expect !== null && predictions !== opts.expect) {
    console.error(`restore drill failed: expected ${opts.expect} predictions, restored ${predictions}`);
    process.exitCode = 1;
  }
} catch (e) {
  console.error(`restore drill failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  if (!opts.keep) rmSync(work, { recursive: true, force: true });
  else console.log(`kept local restore at ${work}`);
}
