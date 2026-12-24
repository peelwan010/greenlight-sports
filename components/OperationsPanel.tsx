"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleAlert, Info, RefreshCw } from "lucide-react";
import type { OperationsSnapshot } from "@/lib/operations";
import type { HealthReport } from "@/lib/self-heal";
import { cleanKeyDates, emptyKeyDates, expiryStatus, KEY_LABELS, type KeyDates } from "@/lib/runbook";

type Tone = "ok" | "warn" | "error" | "info";

const STORAGE_KEY = "greenlight.key-expiry.v1";

const TONE_CLASS: Record<Tone, string> = {
  ok: "text-[var(--lime)]",
  warn: "text-[var(--amber)]",
  error: "text-[var(--red)]",
  info: "text-[var(--accent)]",
};

const DOT_CLASS: Record<Tone, string> = {
  ok: "bg-[var(--lime)]",
  warn: "bg-[var(--amber)]",
  error: "bg-[var(--red)]",
  info: "bg-[var(--accent)]",
};

const ACTION_CLASS =
  "inline-flex min-h-11 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--line)] bg-white/[0.035] px-3 text-[11.5px] font-semibold text-[var(--heading)] transition-colors hover:border-[var(--gold-line)] hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

function ToneIcon({ tone }: { tone: Tone }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "error" ? CircleAlert : tone === "warn" ? AlertTriangle : Info;
  return <Icon size={16} className={`shrink-0 ${TONE_CLASS[tone]}`} aria-hidden="true" />;
}

function Row({
  n,
  title,
  detail,
  tone,
  action,
}: {
  n: number;
  title: string;
  detail: string;
  tone: Tone;
  action: React.ReactNode;
}) {
  return (
    <li className="runbook-row grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-[var(--line)] px-3 last:border-b-0 sm:gap-3 sm:px-4">
      <ToneIcon tone={tone} />
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--faint)]">{String(n).padStart(2, "0")}</span>
          <h3 className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--heading)]">{title}</h3>
        </div>
        <p className="runbook-copy mt-0.5 text-[11.5px] leading-4 text-[var(--muted)]">{detail}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}

export default function OperationsPanel() {
  const [snapshot, setSnapshot] = useState<OperationsSnapshot | null>(null);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<KeyDates | null>(null);
  const [draft, setDraft] = useState<KeyDates>(emptyKeyDates);
  const [editing, setEditing] = useState(false);
  const [dateMessage, setDateMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [opsRes, healthRes] = await Promise.all([
        fetch("/api/operations", { cache: "no-store" }),
        fetch("/api/self-heal", { cache: "no-store" }),
      ]);
      const opsJson = await opsRes.json();
      const healthJson = await healthRes.json();
      if (!opsRes.ok) throw new Error(opsJson.error ?? "Could not load operations status");
      if (!healthRes.ok) throw new Error(healthJson.error ?? "Could not load health status");
      setSnapshot(opsJson as OperationsSnapshot);
      setHealth(healthJson as HealthReport);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load operations status");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const parsed = cleanKeyDates(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}"));
        setStored(parsed);
        setDraft(parsed);
      } catch {
        setStored(emptyKeyDates());
      }
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const expiry = expiryStatus(stored ?? emptyKeyDates(), snapshot ? Date.parse(snapshot.generatedAt) : 0);

  const migrationCheck = health?.checks.find((c) => c.id === "budget-migration");
  const pendingCheck = health?.checks.find((c) => c.id === "pending-settlements");
  const keyCheck = health?.checks.find((c) => c.id === "propline-key");
  const budget = snapshot?.budget;
  const github = snapshot?.github;

  function saveDates(next: KeyDates, message: string) {
    try {
      const clean = cleanKeyDates(next);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      setStored(clean);
      setDraft(clean);
      setEditing(false);
      setDateMessage(message);
    } catch {
      setDateMessage("This browser blocked local storage; dates were not saved.");
    }
  }

  const rows: { n: number; title: string; detail: string; tone: Tone; action: React.ReactNode }[] = [];
  if (snapshot && health) {
    const writesPaused = Boolean(budget?.d1NewWritesPaused || budget?.d1BacklogPaused);
    const budgetTone: Tone = budget && snapshot.migrationReady ? (writesPaused ? "warn" : "ok") : "error";
    const pausedNote = budget?.d1NewWritesPaused
      ? " New prediction writes are paused until 00:00 UTC."
      : budget?.d1BacklogPaused
        ? " Backlog settlement is paused until 00:00 UTC."
        : "";
    rows.push({
      n: 1,
      title: "Daily budget split",
      detail:
        budget && snapshot.migrationReady
          ? `PropLine ${budget.proplineUsed}/${budget.proplineLimit} · D1 ${budget.d1Used.toLocaleString()}/${budget.d1Limit.toLocaleString()} today (regular ${budget.d1RegularUsed.toLocaleString()}/${budget.d1RegularLimit.toLocaleString()}; split auto-sizes daily).${pausedNote}`
          : "Budget migration is not active; guarded writes are refused.",
      tone: budgetTone,
      action:
        budgetTone === "ok" ? (
          <Link href="/settings/health" prefetch={false} className={ACTION_CLASS}>
            Health
          </Link>
        ) : (
          <Link href="/settings/health" prefetch={false} className={ACTION_CLASS}>
            Health
          </Link>
        ),
    });

    rows.push({
      n: 2,
      title: "Settlement queue",
      detail: pendingCheck ? pendingCheck.detail : "No finished-game backlog detected.",
      tone: pendingCheck ? pendingCheck.status : "ok",
      action: (
        <Link href="/settings/health" prefetch={false} className={ACTION_CLASS}>
          Health
        </Link>
      ),
    });

    rows.push({
      n: 3,
      title: "PropLine key",
      detail: keyCheck ? keyCheck.detail : "Key status is unavailable in this report.",
      tone: keyCheck ? keyCheck.status : "info",
      action: (
        <Link href="/settings/health" prefetch={false} className={ACTION_CLASS}>
          Health
        </Link>
      ),
    });

    const visibility = github?.visibility ?? "unknown";
    rows.push({
      n: 4,
      title: "Actions minutes",
      detail:
        visibility === "public"
          ? "Public repo: scheduled minutes are free. No billing cap risk."
          : visibility === "private"
            ? "Private repo: the 15-min cron can exceed 2,000 free minutes. Check billing."
            : "Confirm repo visibility and billing in GitHub.",
      tone: visibility === "public" ? "ok" : "warn",
      action: (
        <a href={github?.billingUrl ?? "https://github.com/settings/billing"} target="_blank" rel="noreferrer" className={ACTION_CLASS}>
          Billing
        </a>
      ),
    });

    const age = github?.daysSinceCommit;
    const scheduleTone: Tone = age === null || age === undefined ? "info" : age >= 60 ? "error" : age >= 45 ? "warn" : "ok";
    rows.push({
      n: 5,
      title: "60-day schedule rule",
      detail:
        age === null || age === undefined
          ? "Last commit date unavailable. Open Actions to confirm the schedule."
          : age >= 60
            ? `No repo activity for ${age}d. The schedule may be paused; check Actions.`
            : age >= 45
              ? `${age}d since last repo activity. A 60-day idle spell pauses schedules.`
              : `Last repo activity ${age === 0 ? "today" : `${age}d ago`}. Schedule stays active.`,
      tone: scheduleTone,
      action: (
        <a href={github?.actionsUrl ?? "https://github.com/peelwan010/greenlight-sports/actions"} target="_blank" rel="noreferrer" className={ACTION_CLASS}>
          Actions
        </a>
      ),
    });

    rows.push({
      n: 6,
      title: "Key expiry reminders",
      detail: stored ? expiry.label : "Loading saved reminders…",
      tone: stored ? expiry.tone : "info",
      action: (
        <button type="button" onClick={() => setEditing((v) => !v)} aria-expanded={editing} className={ACTION_CLASS}>
          {editing ? "Close" : stored && (stored.cloudflare || stored.propline) ? "Edit" : "Add dates"}
        </button>
      ),
    });
  }

  const attention = rows.filter((r) => r.tone === "warn" || r.tone === "error").length;

  return (
    <section aria-labelledby="runbook-title" className="card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--line)] px-4 py-3">
        <div className="min-w-0">
          <p className="label">Operations</p>
          <h2 id="runbook-title" className="mt-0.5 font-display text-[17px] font-semibold tracking-[-0.02em] text-[var(--heading)]">
            Six checks that keep it running
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!loading && !error ? (
            <span className="hidden font-mono text-[10.5px] tabular-nums text-[var(--muted)] sm:inline">
              {attention} need{attention === 1 ? "s" : ""} attention
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            aria-label="Refresh operations status"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--line)] text-[var(--muted)] transition-colors hover:border-[var(--gold-line)] hover:text-[var(--heading)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-wait disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />
          </button>
        </div>
      </div>

      {loading && !snapshot ? (
        <div aria-label="Loading operations status" className="divide-y divide-[var(--line)]">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="runbook-row flex items-center gap-3 px-4">
              <span className="h-4 w-4 shrink-0 animate-pulse rounded-full bg-white/[0.08] motion-reduce:animate-none" />
              <span className="min-w-0 flex-1">
                <span className="block h-3 w-32 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
                <span className="mt-2 block h-2.5 w-3/4 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
              </span>
              <span className="h-11 w-16 shrink-0 animate-pulse rounded-[var(--radius-sm)] bg-white/[0.05] motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      ) : error && !snapshot ? (
        <div className="flex flex-col items-start gap-3 px-4 py-6" role="alert">
          <p className="text-[13px] font-semibold text-[var(--heading)]">Operations status could not be loaded.</p>
          <p className="text-[12px] text-[var(--muted)]">{error}</p>
          <button type="button" onClick={() => void load()} className={ACTION_CLASS}>
            Retry
          </button>
        </div>
      ) : (
        <>
          {error ? (
            <div role="alert" className="flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--red)]/[0.08] px-4 py-2">
              <p className="min-w-0 truncate text-[11.5px] text-[var(--red)]">Refresh failed: {error}</p>
              <button type="button" onClick={() => void load()} className="shrink-0 text-[11.5px] font-semibold text-[var(--heading)] underline underline-offset-2">
                Retry
              </button>
            </div>
          ) : null}
          <ol aria-label="Operations checklist">{rows.map((row) => <Row key={row.n} {...row} />)}</ol>
        </>
      )}

      {editing ? (
        <div className="border-t border-[var(--line)] bg-white/[0.02] px-4 py-4">
          <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
            Dates stay in this browser only; no key or token is stored. A reminder turns amber within 14 days.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {(Object.keys(KEY_LABELS) as (keyof KeyDates)[]).map((key) => (
              <label key={key} className="min-w-0 text-[11.5px] font-semibold text-[var(--heading)]">
                {KEY_LABELS[key]} expiry
                <input
                  type="date"
                  value={draft[key]}
                  onChange={(e) => setDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                  className="mt-1.5 block min-h-11 w-full min-w-0 rounded-[var(--radius-sm)] border border-[var(--line)] bg-[var(--bg)] px-3 text-[13px] font-normal text-[var(--heading)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                />
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => saveDates(draft, "Dates saved in this browser.")} className={`${ACTION_CLASS} border-[var(--gold-line)] bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent)] hover:opacity-90`}>
              Save dates
            </button>
            <button type="button" onClick={() => saveDates(emptyKeyDates(), "Reminders cleared.")} className={ACTION_CLASS}>
              Clear
            </button>
            <p aria-live="polite" className="min-w-0 text-[11.5px] text-[var(--muted)]">{dateMessage ?? ""}</p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] px-4 py-2.5 text-[10.5px] text-[var(--faint)]">
        <span>Checked {snapshot ? new Date(snapshot.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</span>
        <span className="font-mono tabular-nums">{github?.repo ?? "peelwan010/greenlight-sports"}</span>
      </div>
    </section>
  );
}
