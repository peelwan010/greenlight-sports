"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Info, RefreshCw, Wrench, XCircle } from "lucide-react";
import { BOARD_SPORTS } from "@/lib/self-heal";
import { AUTH_REQUIRED_ERROR } from "@/lib/auth-constants";

type Status = "ok" | "info" | "warn" | "error";

interface Check {
  id: string;
  status: Status;
  title: string;
  detail: string;
  action?: string;
  fixLabel?: string;
}

interface Report {
  checkedAt: string;
  storage: "d1" | "memory";
  summary: { ok: number; info: number; warn: number; error: number; fixable: number };
  checks: Check[];
}

interface HealResult {
  ok: boolean;
  action: string;
  title: string;
  detail: string;
  remaining?: number;
}

const PILL_BASE = "inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-[0.08em]";
const PILL_TONE: Record<Status, string> = {
  ok: `${PILL_BASE} border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent)]`,
  info: `${PILL_BASE} border-white/15 bg-white/[0.05] text-[var(--muted)]`,
  warn: `${PILL_BASE} border-[var(--amber)]/40 bg-[var(--amber)]/10 text-[var(--amber)]`,
  error: `${PILL_BASE} border-[var(--red)]/40 bg-[var(--red)]/10 text-[var(--red)]`,
};

const SETTLE_PASS_LIMIT = 8;

const STATUS_STYLE: Record<Status, { pill: string; icon: typeof CheckCircle2; iconClass: string }> = {
  ok: { pill: PILL_TONE.ok, icon: CheckCircle2, iconClass: "text-[var(--accent)]" },
  info: { pill: PILL_TONE.info, icon: Info, iconClass: "text-[var(--muted)]" },
  warn: { pill: PILL_TONE.warn, icon: AlertTriangle, iconClass: "text-[var(--amber)]" },
  error: { pill: PILL_TONE.error, icon: XCircle, iconClass: "text-[var(--red)]" },
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Kolkata" });
}

function ResultLine({ result }: { result: HealResult }) {
  return (
    <div
      className={`rounded-[4px] border px-3 py-2 text-[12px] leading-relaxed ${
        result.ok
          ? "border-[var(--accent)]/35 bg-[var(--accent)]/10 text-[var(--heading)]"
          : "border-[var(--amber)]/40 bg-[var(--amber)]/10 text-[var(--amber)]"
      }`}
      role="status"
    >
      <div className="font-semibold">{result.ok ? "Fixed" : "Could not fix"}: {result.title}.</div>
      <div className="mt-0.5 text-[var(--muted)]">{result.detail}</div>
    </div>
  );
}

export default function SelfHealPanel() {
  const router = useRouter();
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<HealResult[]>([]);

  const load = useCallback(async () => {
    setReloading(true);
    setError(null);
    try {
      const res = await fetch("/api/self-heal", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Health check failed");
      setReport(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Health check failed");
    } finally {
      setReloading(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const start = setTimeout(() => void load(), 0);
    return () => clearTimeout(start);
  }, [load]);

  const postAction = useCallback(async (action: string): Promise<HealResult> => {
    const res = await fetch("/api/self-heal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = await res.json();
    if (json.error === AUTH_REQUIRED_ERROR) {
      router.push(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      throw new Error(AUTH_REQUIRED_ERROR);
    }
    if (!res.ok) throw new Error(json.error ?? "Repair failed");
    if (json.report) setReport(json.report);
    return json.result as HealResult;
  }, [router]);

  const runSequence = useCallback(
    async (key: string, actions: string[]) => {
      setBusy(key);
      setError(null);
      const collected: HealResult[] = [];
      try {
        for (const action of actions) {
          const maxPasses = action === "settle" ? SETTLE_PASS_LIMIT : 1;
          let more = true;
          for (let pass = 1; pass <= maxPasses && more; pass++) {
            setProgress(action === "settle" && pass > 1 ? `Settling… pass ${pass}` : null);
            try {
              const result = await postAction(action);
              collected.unshift(result);
              more = action === "settle" && result.ok && (result.remaining ?? 0) > 0;
            } catch (e) {
              setError(e instanceof Error ? e.message : "Repair failed");
              more = false;
            }
          }
        }
      } finally {
        if (collected.length > 0) setResults((prev) => [...collected, ...prev].slice(0, 12));
        setBusy(null);
        setProgress(null);
      }
    },
    [postAction],
  );

  const runOne = useCallback((action: string) => runSequence(action, [action]), [runSequence]);

  if (loading) {
    return (
      <div className="card p-6 text-[13px] text-[var(--muted)]" role="status" aria-live="polite">
        Checking the system…
      </div>
    );
  }

  const problems = (report?.checks ?? []).filter((c) => c.status !== "ok");
  const healthy = (report?.checks ?? []).filter((c) => c.status === "ok");
  const fixableActions = Array.from(new Set(problems.filter((c) => c.action).map((c) => c.action as string)));
  const anyBusy = busy !== null;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
          {report ? (
            <>
              <span className={report.summary.error > 0 ? PILL_TONE.error : problems.length > 0 ? PILL_TONE.warn : PILL_TONE.ok}>
                {problems.length === 0 ? "All checks pass" : `${problems.length} to review`}
              </span>
              <span>{report.storage === "d1" ? "Shared database connected" : "In-memory ledger"}</span>
            </>
          ) : null}
        </div>
        <button
          type="button"
          className="btn text-[12px]"
          onClick={() => void load()}
          disabled={reloading || anyBusy}
          aria-busy={reloading}
        >
          <RefreshCw size={13} className={reloading ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
          {reloading ? "Re-checking…" : "Re-check now"}
        </button>
      </div>

      {error ? (
        <div className="mb-4 rounded-[4px] border border-[var(--amber)]/40 bg-[var(--amber)]/10 px-4 py-3 text-[12.5px] text-[var(--amber)]" role="alert">
          {error}
        </div>
      ) : null}

      <section aria-label="Problems found">
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Problems &amp; advisories</h2>
        {problems.length === 0 ? (
          <div className="card-soft mt-2 flex items-start gap-2 p-4 text-[13px] text-[var(--muted)]">
            <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            Nothing is wrong right now. Use the refresh buttons below if a page ever looks stale.
          </div>
        ) : (
          <div className="mt-2 grid gap-2.5">
            {problems.map((c) => {
              const meta = STATUS_STYLE[c.status];
              const Icon = meta.icon;
              const isRunning = busy === c.action;
              return (
                <div key={c.id} className="card-soft p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <Icon size={15} className={`mt-0.5 shrink-0 ${meta.iconClass}`} aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-[var(--heading)]">{c.title}</span>
                          <span className={`pill ${meta.pill} capitalize`}>{c.status}</span>
                        </div>
                        <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--muted)]">{c.detail}</p>
                      </div>
                    </div>
                    {c.action ? (
                      <button
                        type="button"
                        className="btn shrink-0 text-[12px]"
                        disabled={anyBusy}
                        aria-busy={isRunning}
                        onClick={() => void runOne(c.action as string)}
                      >
                        <Wrench size={13} className={isRunning ? "motion-safe:animate-pulse" : ""} aria-hidden="true" />
                        {isRunning ? progress ?? "Working…" : c.fixLabel ?? "Fix"}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {fixableActions.length > 0 ? (
        <div className="mt-4">
          <button
            type="button"
            className="btn btn-primary text-[12.5px]"
            disabled={anyBusy}
            aria-busy={busy === "all"}
            onClick={() => void runSequence("all", fixableActions)}
          >
            <Wrench size={13} className={busy === "all" ? "motion-safe:animate-pulse" : ""} aria-hidden="true" />
            {busy === "all" ? "Repairing everything…" : `Fix everything fixable (${fixableActions.length})`}
          </button>
        </div>
      ) : null}

      <section aria-label="Force refresh" className="mt-6">
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Force refresh data sources</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted)]">
          If a board or the Live page looks stale or empty, pull fresh data now. Each press really fetches the provider, writes new predictions to the
          ledger and reports what came back.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primary text-[12px]"
            disabled={anyBusy}
            aria-busy={busy === "refresh-all"}
            onClick={() => void runSequence("refresh-all", BOARD_SPORTS.map((b) => b.action))}
          >
            <RefreshCw size={13} className={busy === "refresh-all" ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
            {busy === "refresh-all" ? "Refreshing everything…" : "Refresh everything now"}
          </button>
          {BOARD_SPORTS.map((b) => (
            <button
              key={b.key}
              type="button"
              className="btn text-[12px]"
              disabled={anyBusy}
              aria-busy={busy === b.action}
              onClick={() => void runOne(b.action)}
            >
              <RefreshCw size={13} className={busy === b.action ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
              {busy === b.action ? `Refreshing ${b.label}…` : b.fixLabel}
            </button>
          ))}
        </div>
      </section>

      {results.length > 0 ? (
        <section aria-label="Repair results" className="mt-6">
          <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Latest results</h2>
          <div className="mt-2 grid gap-2">
            {results.map((r, i) => (
              <ResultLine key={`${r.action}-${i}`} result={r} />
            ))}
          </div>
        </section>
      ) : null}

      {healthy.length > 0 ? (
        <section aria-label="Passing checks" className="mt-6">
          <details className="card-soft p-4">
            <summary className="cursor-pointer text-[13px] font-semibold text-[var(--heading)]">
              Passing checks ({healthy.length})
            </summary>
            <ul className="mt-3 grid gap-2.5">
              {healthy.map((c) => (
                <li key={c.id} className="flex items-start gap-2.5 text-[12.5px]">
                  <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  <div>
                    <div className="font-medium text-[var(--heading)]">{c.title}</div>
                    <div className="text-[var(--muted)]">{c.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}

      {report ? (
        <div className="mt-5 flex items-center gap-2 text-[11.5px] text-[var(--faint)]">
          <RefreshCw size={12} aria-hidden="true" />
          Last checked {formatTime(report.checkedAt)} IST
        </div>
      ) : null}
    </div>
  );
}
