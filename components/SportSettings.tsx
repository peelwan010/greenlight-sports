"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import type { ResolvedSportSetting, SwitchableSport } from "@/lib/sport-settings";
import { AUTH_REQUIRED_ERROR } from "@/lib/auth-constants";

interface FixedSport {
  key: string;
  label: string;
  league: string;
  boardPath: string;
  alwaysOn: boolean;
  enabled: boolean;
  source: string;
}

interface Payload {
  now: string;
  sports: ResolvedSportSetting[];
  fixed: FixedSport[];
}

async function readJson<T extends object>(res: Response): Promise<T & { error?: string }> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as T & { error?: string }) : ({} as T & { error?: string });
  } catch {
    return {
      error:
        res.status >= 500
          ? "Saving is temporarily unavailable right now. Please try again shortly."
          : "Unexpected response from the server.",
    } as unknown as T & { error?: string };
  }
}

function Switch({
  setting,
  busy,
  onToggle,
  onAuto,
}: {
  setting: ResolvedSportSetting;
  busy: boolean;
  onToggle: (sport: SwitchableSport, enabled: boolean) => void;
  onAuto: (sport: SwitchableSport) => void;
}) {
  return (
    <div className="card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold text-[var(--heading)]">{setting.league}</span>
            <span className="text-[12px] text-[var(--muted)]">{setting.label}</span>
            <span className={`pill ${setting.enabled ? "pill-green" : "pill-neutral"}`}>{setting.enabled ? "Active" : "Off"}</span>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted)]">{setting.scheduleNote}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={setting.enabled}
          aria-label={`${setting.league}: enable collection and predictions`}
          disabled={busy}
          onClick={() => onToggle(setting.key, !setting.enabled)}
          className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
            setting.enabled ? "border-[var(--accent)] bg-[var(--accent)]/80" : "border-white/15 bg-white/[0.06]"
          } disabled:opacity-60`}
        >
          <span
            className={`inline-block h-5 w-5 rounded-full bg-[var(--heading)] transition-transform ${setting.enabled ? "translate-x-6" : "translate-x-1"}`}
            aria-hidden="true"
          />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[11.5px] text-[var(--faint)]">
        <span>
          {setting.inSeason ? "In season window" : "Off-season window"} · {setting.seasonWindow}
        </span>
        <span>·</span>
        <span className="text-[var(--muted)]">{setting.source}</span>
        {setting.mode !== "auto" ? (
          <button type="button" className="btn btn-ghost !min-h-7 !px-2 !py-1 text-[11px]" disabled={busy} onClick={() => onAuto(setting.key)}>
            Follow season schedule
          </button>
        ) : null}
        {setting.enabled ? (
          <Link href={setting.boardPath} prefetch={false} className="ml-auto text-[var(--accent)] underline-offset-2 hover:underline">
            Open {setting.league} →
          </Link>
        ) : null}
      </div>
    </div>
  );
}

export default function SportSettings() {
  const router = useRouter();
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    setReloading(true);
    try {
      const res = await fetch("/api/settings/sports", { cache: "no-store" });
      const json = await readJson<Payload>(res);
      if (!res.ok) throw new Error(json.error ?? "Could not load sport settings");
      setData(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load sport settings");
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    const start = setTimeout(() => void load(), 0);
    return () => clearTimeout(start);
  }, [load]);

  const update = useCallback(
    async (sport: SwitchableSport, body: { enabled?: boolean; mode?: string }) => {
      setBusy(sport);
      setError(null);
      try {
        const res = await fetch("/api/settings/sports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sport, ...body }),
        });
        const json = await readJson<Payload>(res);
        if (json.error === AUTH_REQUIRED_ERROR) {
          router.push(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        if (!res.ok) throw new Error(json.error ?? "Could not save sport setting");
        setData(json);
        const updated = (json.sports as ResolvedSportSetting[] | undefined)?.find((s) => s.key === sport);
        if (updated) {
          setSaved(
            body.mode === "auto"
              ? `Saved: ${updated.league} follows its season schedule — ${updated.enabled ? "Active" : "Off"}.`
              : `Saved: ${updated.league} is ${updated.enabled ? "active" : "off"}.`,
          );
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save sport setting");
      } finally {
        setBusy(null);
      }
    },
    [router],
  );

  if (!data && !error) {
    return (
      <div className="card p-6 text-[13px] text-[var(--muted)]" role="status" aria-live="polite">
        Loading sport settings…
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] leading-relaxed text-[var(--muted)]">Saved changes apply to the next refresh.</p>
        <button
          type="button"
          className="btn text-[12px]"
          onClick={() => void load()}
          disabled={reloading || busy !== null}
          aria-busy={reloading}
        >
          <RefreshCw size={13} className={reloading ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
          {reloading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {saved ? (
        <div className="mb-4 rounded-[4px] border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-4 py-3 text-[12.5px] text-[var(--heading)]" role="status" aria-live="polite">
          {saved}
        </div>
      ) : null}
      {error ? (
        <div className="mb-4 rounded-[4px] border border-[var(--amber)]/40 bg-[var(--amber)]/10 px-4 py-3 text-[12.5px] text-[var(--amber)]" role="alert">
          {error}
        </div>
      ) : null}
      <div className="grid gap-3">
        {(data?.sports ?? []).filter((s) => s.key !== "mlb").map((s) => (
          <Switch
            key={s.key}
            setting={s}
            busy={busy === s.key}
            onToggle={(sport, enabled) => void update(sport, { enabled })}
            onAuto={(sport) => void update(sport, { mode: "auto" })}
          />
        ))}
      </div>
      <div className="mt-6">
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">Always on</h2>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          {(data?.fixed ?? []).map((s) => (
            <div key={s.key} className="card-soft p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold text-[var(--heading)]">{s.label}</span>
                <span className="pill pill-green">Always available</span>
              </div>
              <p className="mt-1 text-[12px] text-[var(--muted)]">
                {s.key === "tennis"
                  ? "Tennis runs year-round across ATP and WTA events, so it is not tied to a seasonal switch."
                  : "Football keeps its existing activation behaviour across competitions."}
              </p>
              <Link href={s.boardPath} prefetch={false} className="mt-2 inline-block text-[12px] text-[var(--accent)] underline-offset-2 hover:underline">
                Open {s.label} →
              </Link>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-6 flex items-center gap-3 text-[11.5px] text-[var(--faint)]">
        <RefreshCw size={12} aria-hidden="true" />
        {data ? `Checked ${new Date(data.now).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} IST` : null}
      </div>
    </div>
  );
}
