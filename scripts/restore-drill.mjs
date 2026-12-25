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

const opts = parseArgs(process.argv.slice(2));
const work = mkdtempSync(path.join(tmpdir(), "gl-restore-drill-"));
try {
  const raw = readFileSync(opts.file);
  const sql = opts.file.endsWith(".gz") ? gunzipSync(raw) : raw;
  const sqlPath = path.join(work, "restore.sql");
  writeFileSync(sqlPath, sql);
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
