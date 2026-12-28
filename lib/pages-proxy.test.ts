import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../cloudflare/pages-proxy/_worker.js";

type CachedEntry = { status: number; headers: Headers; body: string };

class MemoryCache {
  store = new Map<string, CachedEntry>();

  async match(req: Request): Promise<Response | null> {
    const hit = this.store.get(req.url);
    if (!hit) return null;
    return new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
  }

  async put(req: Request, res: Response): Promise<void> {
    const body = await res.text();
    // Cloudflare's Cache API never stores responses that carry Set-Cookie.
    if (res.headers.has("set-cookie")) return;
    this.store.set(req.url, { status: res.status, headers: new Headers(res.headers), body });
  }

  expire(url: string, ageMs: number): void {
    const hit = this.store.get(url);
    if (!hit) throw new Error(`missing cache entry ${url}`);
    hit.headers.set("x-gl-cached-at", String(Date.now() - ageMs));
  }
}

function makeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    async flush() {
      await Promise.allSettled(pending);
    },
  };
}

function makeEnv(handler: (url: string, attempt: number) => Response | Promise<Response>) {
  const calls: string[] = [];
  let attempt = 0;
  return {
    calls,
    env: {
      GREENLIGHT: {
        async fetch(req: Request) {
          attempt += 1;
          calls.push(req.url);
          return handler(req.url, attempt);
        },
      },
    },
  };
}

async function run(url: string, env: unknown, ctx: ReturnType<typeof makeCtx>) {
  const res = await worker.fetch(new Request(url), env, ctx);
  const body = await res.json().catch(() => null);
  return { res, body };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pages proxy caching", () => {
  it("serves fresh hits from cache, and force=1 fetches fresh and overwrites the cache", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let n = 0;
    const { env, calls } = makeEnv(() => {
      n += 1;
      return new Response(JSON.stringify({ n }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const base = "https://greenlight-sports.pages.dev/api/dashboard?sport=basketball";

    const first = await run(base, env, ctx);
    await ctx.flush();
    expect(first.res.headers.get("x-gl-cache")).toBe("MISS");
    expect(first.body).toEqual({ n: 1 });

    const second = await run(base, env, ctx);
    expect(second.res.headers.get("x-gl-cache")).toBe("HIT");
    expect(second.body).toEqual({ n: 1 });
    expect(calls.length).toBe(1);

    const forced = await run(`${base}&force=1`, env, ctx);
    await ctx.flush();
    expect(forced.res.headers.get("x-gl-cache")).toBe("FORCED");
    expect(forced.body).toEqual({ n: 2 });

    const afterForce = await run(base, env, ctx);
    expect(afterForce.res.headers.get("x-gl-cache")).toBe("HIT");
    expect(afterForce.body).toEqual({ n: 2 });
  });

  it("refreshes an expired API entry synchronously so polling clients get current live games", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let n = 0;
    const { env } = makeEnv(() => {
      n += 1;
      return new Response(JSON.stringify({ n }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/api/live";

    await run(url, env, ctx);
    await ctx.flush();
    cache.expire(url, 5_000);

    const refreshed = await run(url, env, ctx);
    expect(refreshed.res.headers.get("x-gl-cache")).toBe("REFRESHED");
    expect(refreshed.body).toEqual({ n: 2 });
    await ctx.flush();

    const fresh = await run(url, env, ctx);
    expect(fresh.res.headers.get("x-gl-cache")).toBe("HIT");
    expect(fresh.body).toEqual({ n: 2 });
  });

  it("retries a failing origin only once and falls back to stale data", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let n = 0;
    let fail = false;
    const { env, calls } = makeEnv(() => {
      if (fail) return new Response("origin down", { status: 500 });
      n += 1;
      return new Response(JSON.stringify({ n }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/api/dashboard?sport=basketball";

    await run(url, env, ctx);
    await ctx.flush();
    cache.expire(url, 30_000);
    fail = true;
    const before = calls.length;

    const fallback = await run(url, env, ctx);
    expect(fallback.res.headers.get("x-gl-cache")).toBe("STALE");
    expect(fallback.body).toEqual({ n: 1 });
    await ctx.flush();
    expect(calls.length - before).toBe(2);

    const forced = await run(`${url}&force=1`, env, ctx);
    expect(forced.res.headers.get("x-gl-cache")).toBe("FALLBACK");
    expect(forced.body).toEqual({ n: 1 });
    expect(calls.length - before).toBe(4);
  });

  it("marks an old cached copy served after a failed refresh as stale with its age", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let fail = false;
    const snapshotAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    const { env } = makeEnv(() => {
      if (fail) return new Response("origin down", { status: 500 });
      return new Response(JSON.stringify({ live: [{ id: "old" }] }), {
        status: 200,
        headers: { "content-type": "application/json", "x-gl-stale": "0", "x-gl-snapshot-at": snapshotAt },
      });
    });
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/api/live";

    const first = await run(url, env, ctx);
    await ctx.flush();
    expect(first.res.headers.get("x-gl-stale")).toBe("0");
    cache.expire(url, 30_000);
    fail = true;

    const stale = await run(url, env, ctx);
    expect(stale.res.headers.get("x-gl-cache")).toBe("STALE");
    expect(stale.res.headers.get("x-gl-stale")).toBe("1");
    expect(stale.res.headers.get("x-gl-snapshot-at")).toBe(snapshotAt);
    expect(Number(stale.res.headers.get("x-gl-age-ms"))).toBeGreaterThanOrEqual(90 * 60 * 1000);
    expect(Number(stale.res.headers.get("x-gl-cache-age-ms"))).toBeGreaterThanOrEqual(30_000);
  });

  it("gives a stale fallback an age header even when the origin sent no snapshot time", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let fail = false;
    const { env } = makeEnv(() => {
      if (fail) return new Response("origin down", { status: 500 });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/api/dashboard?sport=basketball";
    await run(url, env, ctx);
    await ctx.flush();
    cache.expire(url, 45_000);
    fail = true;
    const stale = await run(url, env, ctx);
    expect(stale.res.headers.get("x-gl-cache")).toBe("STALE");
    expect(stale.res.headers.get("x-gl-stale")).toBe("1");
    expect(Date.parse(stale.res.headers.get("x-gl-snapshot-at") || "")).toBeGreaterThan(0);
    expect(Number(stale.res.headers.get("x-gl-age-ms"))).toBeGreaterThanOrEqual(45_000);
  });

  it("returns a self-refreshing HTML page instead of plain text when a page load fails with no cache", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    const { env, calls } = makeEnv(() => new Response("origin down", { status: 503 }));
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request("https://greenlight-sports.pages.dev/live", { headers: { accept: "text/html" } }),
      env,
      ctx,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("GreenLight is temporarily unavailable");
    expect(html).toContain("location.reload");
    expect(html).toContain("MAX=5");
    expect(html).toContain("Math.pow(2,n)");
    expect(calls.length).toBe(3);
  });

  it("serves an old cached page as a fallback when the origin is down", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let fail = false;
    const { env } = makeEnv(() =>
      fail
        ? new Response("origin down", { status: 503 })
        : new Response("<html><body>live page</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
    );
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/live";
    const req = () => new Request(url, { headers: { accept: "text/html" } });

    const first = await worker.fetch(req(), env, ctx);
    await ctx.flush();
    expect(first.status).toBe(200);

    cache.expire(url, 3 * 24 * 60 * 60 * 1000);
    fail = true;
    const fallback = await worker.fetch(req(), env, ctx);
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("x-gl-cache")).toBe("FALLBACK");
    expect(await fallback.text()).toContain("live page");
  });

  it("serves the static page shell from ASSETS when the origin is down", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    const { env: base } = makeEnv(() => new Response("origin down", { status: 503 }));
    const env = {
      ...base,
      ASSETS: {
        fetch: vi.fn(async () => new Response("<html><body>static basketball shell</body></html>", { status: 200, headers: { "content-type": "text/html" } })),
      },
    };
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request("https://greenlight-sports.pages.dev/basketball", { headers: { accept: "text/html" } }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-gl-cache")).toBe("ASSET");
    expect(await res.text()).toContain("static basketball shell");
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
  });

  it("shares one cache entry across different _cb polling keys", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let calls = 0;
    const { env, calls: callLog } = makeEnv(() => {
      calls += 1;
      return new Response(JSON.stringify({ n: calls }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const base = "https://greenlight-sports.pages.dev/api/overview";

    const first = await run(`${base}?_cb=100`, env, ctx);
    await ctx.flush();
    const second = await run(`${base}?_cb=110`, env, ctx);
    expect(first.res.headers.get("x-gl-cache")).toBe("MISS");
    expect(second.res.headers.get("x-gl-cache")).toBe("HIT");
    expect(second.body).toEqual({ n: 1 });
    expect(callLog.length).toBe(1);
  });

  it("passes through JSON error bodies for failed POST requests instead of generic plain text", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    const { env } = makeEnv(
      () =>
        new Response(JSON.stringify({ error: "The daily database write limit is reached" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    );
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request("https://greenlight-sports.pages.dev/api/settings/sports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sport: "tennis", mode: "off" }),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "The daily database write limit is reached" });
  });

  it("never serves cached data for /api/live-discovery, even when an old cache entry exists", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    let n = 0;
    let fail = false;
    const { env, calls } = makeEnv(() => {
      if (fail) return new Response("origin down", { status: 500 });
      n += 1;
      return new Response(JSON.stringify({ live: n }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/api/live-discovery";

    const first = await run(url, env, ctx);
    await ctx.flush();
    expect(first.body).toEqual({ live: 1 });
    expect(cache.store.size).toBe(0);

    const second = await run(url, env, ctx);
    await ctx.flush();
    expect(second.body).toEqual({ live: 2 });
    expect(second.res.headers.get("x-gl-cache")).toBeNull();
    expect(calls.length).toBe(2);

    // A pre-existing cached copy must be ignored: no HIT and no fallback on failure.
    await cache.put(new Request(url), new Response(JSON.stringify({ live: 99 }), { status: 200 }));
    fail = true;
    const failed = await run(url, env, ctx);
    expect(failed.res.status).toBe(503);
    expect(failed.body).not.toEqual({ live: 99 });
  });

  it("caches a page response carrying Set-Cookie without the cookie, keeping it on the live response", async () => {
    const cache = new MemoryCache();
    vi.stubGlobal("caches", { default: cache });
    const { env, calls } = makeEnv(
      () =>
        new Response("<html><body>page</body></html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "set-cookie": "gl_auth=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
          },
        }),
    );
    const ctx = makeCtx();
    const url = "https://greenlight-sports.pages.dev/";
    const req = () => new Request(url, { headers: { accept: "text/html" } });

    const first = await worker.fetch(req(), env, ctx);
    await ctx.flush();
    expect(first.headers.get("x-gl-cache")).toBe("MISS");
    expect(first.headers.get("set-cookie")).toContain("gl_auth=");

    const second = await worker.fetch(req(), env, ctx);
    expect(second.headers.get("x-gl-cache")).toBe("HIT");
    expect(second.headers.get("set-cookie")).toBeNull();
    expect(calls.length).toBe(1);
  });
});
