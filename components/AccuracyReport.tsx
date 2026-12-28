"use client";

import { useEffect, useState } from "react";
import type { AccuracyReport } from "@/lib/accuracy-report";

const pct = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;
const num = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(digits);

export default function AccuracyReportPanel() {
  const [report, setReport] = useState<AccuracyReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/accuracy", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: AccuracyReport & { error?: string }) => {
        if (!live) return;
        if (data.error) setError(data.error);
        else setReport(data);
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : "Could not load accuracy report.");
      });
    return () => {
      live = false;
    };
  }, []);

  const entries = report ? Object.values(report.bySport) : [];

  return (
    <section className="rounded-[var(--radius)] border border-[var(--line)] bg-white/[0.025] p-4 sm:p-5" aria-labelledby="accuracy-heading">
      <p className="label">Model report</p>
      <h2 id="accuracy-heading" className="mt-1 text-[15px] font-semibold text-[var(--heading)]">
        Accuracy, calibration and closing-line value by sport
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted)]">
        Recommended picks only (green and lean). Accuracy is hit rate on decided picks; calibration compares predicted probability with observed hit rate (lower
        error is better); closing-line value is the average edge over the closing price where closing odds were recorded. Fewer than{" "}
        {entries[0]?.closingLineValue.minimumSample ?? 30} settled picks with closing odds is shown as insufficient data, not as evidence.
      </p>
      {error ? <p className="mt-3 text-[12.5px] text-[var(--red)]">{error}</p> : null}
      {!report && !error ? <p className="mt-3 text-[12.5px] text-[var(--muted)]">Loading report…</p> : null}
      {report && !entries.length ? <p className="mt-3 text-[12.5px] text-[var(--muted)]">No settled predictions yet.</p> : null}
      {entries.length ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-[12px]">
            <thead>
              <tr className="text-[10.5px] uppercase tracking-wide text-[var(--muted)]">
                <th className="py-2 pr-3 font-medium">Sport</th>
                <th className="py-2 pr-3 font-medium">Decided</th>
                <th className="py-2 pr-3 font-medium">Accuracy</th>
                <th className="py-2 pr-3 font-medium">Mean prob</th>
                <th className="py-2 pr-3 font-medium">ECE</th>
                <th className="py-2 pr-3 font-medium">Brier</th>
                <th className="py-2 pr-3 font-medium">CLV n</th>
                <th className="py-2 pr-3 font-medium">Mean CLV</th>
                <th className="py-2 pr-3 font-medium">Beat close</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((s) => (
                <tr key={s.sport} className="border-t border-white/[0.07]">
                  <td className="py-2 pr-3 font-semibold capitalize text-[var(--heading)]">{s.sport}</td>
                  <td className="py-2 pr-3 text-[var(--muted)]">{s.accuracy.decided}</td>
                  <td className="py-2 pr-3 text-[var(--heading)]">{pct(s.accuracy.hitRate)}</td>
                  <td className="py-2 pr-3 text-[var(--muted)]">{pct(s.calibration.meanProb)}</td>
                  <td className="py-2 pr-3 text-[var(--muted)]">{num(s.calibration.ece)}</td>
                  <td className="py-2 pr-3 text-[var(--muted)]">{num(s.accuracy.brier)}</td>
                  <td className="py-2 pr-3 text-[var(--muted)] tabular-nums">{s.closingLineValue.n}</td>
                  <td className="py-2 pr-3 text-[var(--heading)] tabular-nums">
                    {s.closingLineValue.status === "ok" ? pct(s.closingLineValue.meanClv, 2) : <span className="text-[var(--muted)]">Insufficient data</span>}
                  </td>
                  <td className="py-2 pr-3 text-[var(--muted)] tabular-nums">
                    {s.closingLineValue.status === "ok" ? pct(s.closingLineValue.beatCloseRate) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {entries.some((s) => s.closingLineValue.status !== "ok") ? (
            <ul className="mt-3 space-y-1 text-[11.5px] leading-relaxed text-[var(--muted)]">
              {entries
                .filter((s) => s.closingLineValue.status !== "ok")
                .map((s) => (
                  <li key={s.sport}>
                    <span className="font-semibold capitalize text-[var(--heading)]">{s.sport}</span>: closing-line value insufficient data —{" "}
                    {s.closingLineValue.note}.
                  </li>
                ))}
            </ul>
          ) : null}
          {entries.some((s) => (s.byVerdict.trap?.n ?? 0) > 0 || (s.byVerdict.neutral?.n ?? 0) > 0) ? (
            <ul className="mt-3 space-y-1 text-[11.5px] leading-relaxed text-[var(--muted)]">
              {entries.map((s) => {
                const parts: string[] = [];
                const trap = s.byVerdict.trap;
                const neutral = s.byVerdict.neutral;
                if (trap?.n) parts.push(`${trap.n} trap at ${pct(trap.hitRate)}`);
                if (neutral?.n) parts.push(`${neutral.n} neutral at ${pct(neutral.hitRate)}`);
                if (!parts.length) return null;
                return (
                  <li key={`excluded-${s.sport}`}>
                    <span className="font-semibold capitalize text-[var(--heading)]">{s.sport}</span>: not counted in accuracy — {parts.join(", ")}.
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
