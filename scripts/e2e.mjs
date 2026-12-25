#!/usr/bin/env node
/**
 * End-to-end HTTP checks against a production build (`next start`).
 * Run after `npm run build`: starts the server on a spare port with throwaway
 * test-only secrets generated at runtime, exercises the public board, login
 * gate, authenticated settings page and the API routes, then stops the server.
 */

import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.E2E_PORT || 3311);
const BASE = `http://127.0.0.1:${PORT}`;
const CODE = process.env.E2E_ACCESS_CODE || String(randomInt(100000, 1000000));
const SECRET = process.env.E2E_SESSION_SECRET || randomUUID();
const API_SECRET = process.env.E2E_API_SECRET || randomUUID();

const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`ok - ${name}`);
  } else {
    console.error(`FAIL - ${name}${detail ? `: ${detail}` : ""}`);
    failures.push(name);
  }
}

async function waitForServer(server, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  server.on("exit", () => {
    exited = true;
  });
  while (Date.now() < deadline) {
    if (exited) throw new Error("next start exited before becoming ready");
    try {
      const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(3000) });
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await delay(500);
  }
  throw new Error("timed out waiting for next start");
}

async function main() {
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      ACCESS_CODE: CODE,
      SESSION_SECRET: SECRET,
      API_SECRET,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", (d) => (logs += d.toString()));
  server.stderr.on("data", (d) => (logs += d.toString()));

  try {
    await waitForServer(server);

    const home = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(10_000) });
    const homeHtml = await home.text();
    check("home page renders", home.status === 200 && /GreenLight/i.test(homeHtml), `status ${home.status}`);

    const loginPage = await fetch(`${BASE}/login`, { signal: AbortSignal.timeout(10_000) });
    const loginHtml = await loginPage.text();
    check("login page renders the code form", loginPage.status === 200 && /access-code/.test(loginHtml), `status ${loginPage.status}`);

    const guarded = await fetch(`${BASE}/settings/sports`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    check(
      "settings is protected without a session",
      [302, 303, 307, 308].includes(guarded.status) && /\/login/.test(guarded.headers.get("location") || ""),
      `status ${guarded.status} location ${guarded.headers.get("location")}`,
    );

    const wrongCode = CODE === "000000" ? "111111" : "000000";
    const wrong = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: wrongCode }),
      signal: AbortSignal.timeout(10_000),
    });
    check("wrong code is rejected", wrong.status === 401 || wrong.status === 429, `status ${wrong.status}`);

    const right = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: CODE }),
      signal: AbortSignal.timeout(10_000),
    });
    const setCookie = right.headers.get("set-cookie") || "";
    check(
      "correct code sets the signed HttpOnly cookie",
      right.status === 200 && /gl_auth=/.test(setCookie) && /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie),
      `status ${right.status}`,
    );
    const cookie = setCookie.split(";")[0];

    const settings = await fetch(`${BASE}/settings/sports`, {
      headers: { cookie },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const settingsHtml = await settings.text();
    check("settings opens with the session cookie", settings.status === 200 && /Tennis|NBA/.test(settingsHtml), `status ${settings.status}`);

    const accuracy = await fetch(`${BASE}/api/accuracy`, { signal: AbortSignal.timeout(15_000) });
    const accuracyJson = await accuracy.json().catch(() => null);
    check(
      "accuracy report API returns per-sport report",
      accuracy.status === 200 && accuracyJson && typeof accuracyJson === "object" && "overall" in accuracyJson && "bySport" in accuracyJson,
      `status ${accuracy.status}`,
    );

    const health = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(10_000) });
    const healthJson = await health.json().catch(() => null);
    check(
      "health API reports ok",
      health.status === 200 && healthJson?.ok === true && typeof healthJson.storage === "string",
      `status ${health.status}`,
    );

    check(
      "security headers are set on pages and APIs",
      home.headers.get("x-content-type-options") === "nosniff" &&
        home.headers.get("x-frame-options") === "DENY" &&
        /frame-ancestors 'none'/.test(home.headers.get("content-security-policy") || "") &&
        accuracy.headers.get("x-content-type-options") === "nosniff",
      `page ctype ${home.headers.get("x-content-type-options")} frame ${home.headers.get("x-frame-options")}`,
    );

    const ledger = await fetch(`${BASE}/api/ledger`, { signal: AbortSignal.timeout(15_000) });
    const ledgerJson = await ledger.json().catch(() => null);
    check("ledger summary API responds", ledger.status === 200 && ledgerJson && typeof ledgerJson === "object", `status ${ledger.status}`);

    const denied = await fetch(`${BASE}/api/self-heal`, { method: "POST", signal: AbortSignal.timeout(10_000) });
    check("write endpoints reject anonymous POST", [401, 403].includes(denied.status), `status ${denied.status}`);
  } catch (e) {
    console.error(`e2e error: ${e instanceof Error ? e.message : String(e)}`);
    if (logs) console.error(logs.slice(-2000));
    failures.push("e2e run");
  } finally {
    server.kill("SIGTERM");
    await delay(300);
    if (!server.killed) server.kill("SIGKILL");
  }

  if (failures.length) {
    console.error(`e2e failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("e2e passed");
}

main();
