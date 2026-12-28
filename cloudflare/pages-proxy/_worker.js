// Pages proxy in front of the OpenNext Worker.
// The Worker runs on a small CPU budget, so heavy SSR responses can occasionally
// fail with "Worker exceeded CPU time limit". This proxy caches successful GET
// responses at the edge (Workers Cache API), retries failed origin calls a couple
// of times with a hard timeout and serves a stale copy whenever the origin is down.
//
// Requests with ?force=1 (the UI Refresh buttons) bypass the edge cache so the
// response returned is always freshly fetched, and the fresh copy overwrites the
// normal cache entry. API responses are refreshed synchronously when expired so
// the polling client always receives up-to-date data; static pages use
// stale-while-revalidate. Cache keys ignore the client's _cb cache-buster so
// every poll shares the same entry and a failing origin can serve the last copy.
const DEFAULT_TTL_S = 300;
const LIVE_TTL_S = 1;
const API_TTL_S = 15;
const STALE_MAX_MS = 24 * 60 * 60 * 1000;
const ATTEMPTS = 2;
const PAGE_ATTEMPTS = 3;
const ORIGIN_TIMEOUT_MS = 18000;
const PAGE_ORIGIN_TIMEOUT_MS = 12000;
const RETRY_BACKOFF_MS = 400;

function isPageRequest(request, pathname) {
  if (pathname.startsWith("/api/")) return false;
  const accept = request.headers.get("accept") || "";
  return accept.includes("text/html") || request.headers.get("sec-fetch-mode") === "navigate";
}

function retryPage() {
  // Reload with a growing delay (3s, 6s, 12s, 24s, 48s) and stop after five
  // tries: an endless 3-second reload loop hides a real outage and burns
  // the visitor's connection. The count survives reloads in localStorage.
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Retrying — GreenLight Sports</title><style>body{margin:0;background:#05070a;color:#e6edf3;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;display:grid;place-items:center;min-height:100vh;text-align:center;padding:24px}a{color:#3ddc84}</style></head><body><div><p style="letter-spacing:.12em;font-size:12px;color:#8b98a5">RETRYING</p><h1 style="font-size:20px;margin:12px 0">GreenLight is temporarily unavailable</h1><p id="msg" style="font-size:13px;color:#8b98a5">The server is not responding right now. Retrying automatically…</p><p style="font-size:13px"><a href="">Reload now</a></p></div><script>(function(){var K="gl-retry-count",T="gl-retry-at",MAX=5;var n=0,last=0;try{n=parseInt(localStorage.getItem(K)||"0",10)||0;last=parseInt(localStorage.getItem(T)||"0",10)||0}catch(e){}var now=Date.now();if(last&&now-last>600000)n=0;var done=n>=MAX;if(done){try{localStorage.setItem(K,"0")}catch(e){}}else{var wait=Math.min(48,3*Math.pow(2,n))*1000;try{localStorage.setItem(K,String(n+1));localStorage.setItem(T,String(now))}catch(e){}setTimeout(function(){location.reload()},wait);var t=document.getElementById("msg");if(t)t.textContent="The server is not responding right now. Retrying in "+Math.round(wait/1000)+" seconds (try "+(n+1)+" of "+MAX+")…";return}var m=document.getElementById("msg");if(m)m.textContent="The server is still not responding after "+MAX+" tries. It may be down — try again later, or press Reload now."})();</script></body></html>`,
    {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "5",
      },
    },
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ttlFor(pathname) {
  if (pathname.startsWith("/api/live")) return LIVE_TTL_S;
  if (pathname.startsWith("/api/")) return API_TTL_S;
  return DEFAULT_TTL_S;
}

function cachedAgeMs(cached) {
  const at = Number(cached.headers.get("x-gl-cached-at") || 0);
  return Number.isFinite(at) && at > 0 ? Math.max(0, Date.now() - at) : 0;
}

// A cached copy served past its fresh window must never look current: mark it
// stale and carry its age so clients hide old live picks and show how old it is.
function staleCacheHeaders(cached) {
  const cachedAt = Number(cached.headers.get("x-gl-cached-at") || 0);
  const cachedIso = cachedAt > 0 ? new Date(cachedAt).toISOString() : new Date().toISOString();
  const snapshotHeader = cached.headers.get("x-gl-snapshot-at") || "";
  const snapshotMs = Date.parse(snapshotHeader);
  const snapshotAt = Number.isFinite(snapshotMs) ? snapshotHeader : cachedIso;
  const ageMs = Number.isFinite(snapshotMs) ? Math.max(0, Date.now() - snapshotMs) : cachedAgeMs(cached);
  return {
    "x-gl-stale": "1",
    "x-gl-snapshot-at": snapshotAt,
    "x-gl-age-ms": String(Math.round(ageMs)),
    "x-gl-cache-age-ms": String(Math.round(cachedAgeMs(cached))),
  };
}

function present(res, extra = {}) {
  const headers = new Headers(res.headers);
  headers.delete("x-gl-cached-at");
  headers.delete("x-gl-ttl");
  headers.set("cache-control", "no-store");
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function fetchOrigin(request, env, page = false, diag = null) {
  const headers = new Headers(request.headers);
  headers.delete("host");
  const retryable = request.method === "GET" || request.method === "HEAD";
  const attempts = retryable ? (page ? PAGE_ATTEMPTS : ATTEMPTS) : 1;
  const timeoutMs = page ? PAGE_ORIGIN_TIMEOUT_MS : ORIGIN_TIMEOUT_MS;
  const init = { method: request.method, headers, redirect: "manual", duplex: "half" };

  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
      const r = await env.GREENLIGHT.fetch(new Request(request.url, { ...init, signal: controller.signal }));
      if (r.status < 500) return r;
      const contentType = r.headers.get("content-type") || "";
      if (request.method !== "GET" && request.method !== "HEAD" && contentType.includes("application/json")) return r;
      if (diag) {
        diag.status = r.status;
        try { diag.body = (await r.clone().text()).slice(0, 300); } catch {}
      }
      try { await r.arrayBuffer(); } catch {}
    } catch (e) {
      if (diag) diag.error = String((e && e.name) || e) + ":" + String((e && e.message) || "").slice(0, 200);
      // Timeout or network failure: retry for idempotent requests.
    } finally {
      clearTimeout(timer);
    }
    if (i < attempts - 1) await sleep(RETRY_BACKOFF_MS);
  }
  return null;
}

function stripHeaders(res) {
  const out = new Headers(res.headers);
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");
  return out;
}

function storeResponse(res, cache, key, ctx) {
  const out = stripHeaders(res);
  const store = new Headers(out);
  // Cloudflare's Cache API refuses to store responses that carry Set-Cookie
  // (auth middleware refreshes/clears the session cookie on every page), which
  // silently left stale pages cached; keep the cookie only on the live response.
  store.delete("set-cookie");
  store.set("x-gl-cached-at", String(Date.now()));
  store.set("cache-control", `public, max-age=${Math.floor(STALE_MAX_MS / 1000)}`);
  // Tee the stream: no buffering, so large responses cost almost no proxy CPU.
  const copy = res.clone();
  const put = cache.put(key, new Response(copy.body, { status: res.status, statusText: res.statusText, headers: store }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(put.catch(() => null));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

function freshEnough(cached, ttl) {
  const at = Number(cached.headers.get("x-gl-cached-at") || 0);
  const age = Date.now() - at;
  return age >= 0 && age < ttl * 1000;
}

function withinStaleWindow(cached) {
  const at = Number(cached.headers.get("x-gl-cached-at") || 0);
  const age = Date.now() - at;
  return age >= 0 && age < STALE_MAX_MS;
}

const worker = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const force = url.searchParams.get("force") === "1";
    const page = isPageRequest(request, url.pathname);
    // Live discovery must always hit the Worker fresh (never served from proxy cache).
    const noCache = url.pathname === "/api/live-discovery";
    const cacheable = request.method === "GET" && !url.pathname.startsWith("/_next/") && !noCache;
    const cache = cacheable && typeof caches !== "undefined" && caches.default ? caches.default : null;

    // Forced refreshes target the canonical (force-less) cache key so the fresh
    // response also refreshes what normal polls read.
    const keyUrl = new URL(url.href);
    keyUrl.searchParams.delete("force");
    keyUrl.searchParams.delete("_cb");
    const key = cacheable ? new Request(keyUrl.toString(), { method: "GET" }) : null;
    const ttl = ttlFor(url.pathname);

    const diag = {};
    const diagHeaders = () => ({ "x-gl-origin": diag.error ? diag.error : diag.status ? `${diag.status} ${diag.body || ""}`.trim().slice(0, 300) : "unknown" });
    const refresh = async () => {
      const r = await fetchOrigin(request, env, page, diag);
      if (!r) return null;
      if (cache && key && r.status >= 200 && r.status < 300) {
        try {
          return storeResponse(r, cache, key, ctx);
        } catch {
          return r;
        }
      }
      return r;
    };

    if (!cacheable) {
      const pass = await fetchOrigin(request, env, page, diag);
      if (pass) return present(pass);
      return page ? retryPage() : new Response("Upstream temporarily unavailable", { status: 503, headers: { "retry-after": "2" } });
    }

    let cached = null;
    if (cache && key && !force) {
      try { cached = await cache.match(key); } catch { cached = null; }
    }

    if (!force && cached) {
      if (freshEnough(cached, ttl)) return present(cached, { "x-gl-cache": "HIT" });
      if (withinStaleWindow(cached)) {
        // API polls (live scores, boards) refresh synchronously on expiry so the
        // client never receives an old snapshot; pages keep stale-while-revalidate.
        if (page) {
          if (ctx && ctx.waitUntil) ctx.waitUntil(refresh().catch(() => null));
          else refresh().catch(() => null);
          return present(cached, { "x-gl-cache": "STALE", ...staleCacheHeaders(cached) });
        }
        const updated = await refresh();
        if (updated) return present(updated, { "x-gl-cache": "REFRESHED" });
        return present(cached, { "x-gl-cache": "STALE", ...staleCacheHeaders(cached), ...diagHeaders() });
      }
    }

    // A forced refresh never reads the cache: it always fetches fresh first.
    const fresh = await refresh();
    if (fresh) return present(fresh, { "x-gl-cache": force ? "FORCED" : "MISS" });

    // Origin failed: fall back to the closest cached copy (canonical key first,
    // then the bare path) instead of failing the request with a 503.
    if (cache) {
      const fallbacks = [];
      if (key) fallbacks.push(key.url);
      const bare = `${url.origin}${url.pathname}`;
      if (bare !== keyUrl.href) fallbacks.push(bare);
      for (const href of fallbacks) {
        try {
          const alt = await cache.match(new Request(href, { method: "GET" }));
          if (alt && (withinStaleWindow(alt) || page)) return present(alt, { "x-gl-cache": "FALLBACK", ...staleCacheHeaders(alt), ...diagHeaders() });
        } catch {
          // Ignore and try the next fallback.
        }
      }
    }
    // For static page shells, try the Pages assets binding before giving up: the
    // prerendered HTML is identical to the origin shell and avoids the retry page.
    if (page && env.ASSETS && request.method === "GET") {
      try {
        const assetUrl = new URL(url.origin + url.pathname);
        const asset = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
        if (asset && asset.status === 200) return present(asset, { "x-gl-cache": "ASSET" });
      } catch {
        // Fall through to the retry page.
      }
    }
    if (page) return retryPage();
    return new Response("Upstream temporarily unavailable", { status: 503, headers: { "retry-after": "2" } });
  },
};

export default worker;
