"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2 } from "lucide-react";
import { ACCESS_CODE_LENGTH } from "@/lib/auth-constants";

export default function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || code.length !== ACCESS_CODE_LENGTH) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not sign in. Try again.");
        setBusy(false);
        return;
      }
      router.replace(next);
    } catch {
      setError("Network error. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto flex min-h-[78vh] w-full max-w-md flex-col justify-center px-4 py-10">
      <div className="card p-5 sm:p-7">
        <p className="label">Private access</p>
        <h1 className="mt-2 flex items-center gap-2.5 text-2xl font-bold tracking-tight text-[var(--heading)] sm:text-3xl">
          <KeyRound size={22} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          Sign in to settings
        </h1>
        <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--muted)]">
          Enter the 6-digit code once on this device. It is remembered for 400 days, and the boards stay open without signing in.
        </p>
        <form onSubmit={onSubmit} className="mt-6 grid gap-4" noValidate>
          <div>
            <label className="field-label" htmlFor="access-code">
              6-digit access code
            </label>
            <input
              id="access-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={ACCESS_CODE_LENGTH}
              value={code}
              onChange={(event) => {
                setCode(event.target.value.replace(/\D/g, "").slice(0, ACCESS_CODE_LENGTH));
                if (error) setError(null);
              }}
              placeholder="••••••"
              autoFocus
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "access-code-error" : undefined}
              className="field-input code-input mt-2 w-full placeholder:text-[var(--faint)]/60"
            />
          </div>
          {error ? (
            <p id="access-code-error" role="alert" className="text-[13px] font-medium text-[var(--red)]">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary w-full" disabled={busy || code.length !== ACCESS_CODE_LENGTH}>
            {busy ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
            {busy ? "Checking code…" : "Sign in on this device"}
          </button>
        </form>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--muted)]">
          <Link href="/" prefetch={false} className="font-semibold text-[var(--accent)] hover:underline">
            Back to boards
          </Link>
          <span>5 wrong tries locks entry for 15 minutes.</span>
        </div>
      </div>
    </section>
  );
}
