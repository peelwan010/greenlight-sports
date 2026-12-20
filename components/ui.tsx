import type { Verdict } from "@/lib/format";
import { pct } from "@/lib/format";

const PALETTE = [
  ["#12291c", "var(--accent)"],
  ["#1e2f4a", "#8fd0ff"],
  ["#3a2c14", "var(--amber)"],
  ["#3a1e2a", "#ff9db0"],
  ["#2b2440", "#c9b3ff"],
  ["#1f3b3b", "#7de3d4"],
  ["#37404e", "var(--ink)"],
  ["#1a3324", "var(--accent)"],
];

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function TeamBadge({ abbr, name, size = 34 }: { abbr?: string; name?: string; size?: number }) {
  const label = (abbr || name || "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "?";
  const [bg, fg] = PALETTE[hashStr(abbr || name || "?") % PALETTE.length];
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-[4px] font-mono font-bold tracking-tight"
      style={{ width: size, height: size, background: bg, color: fg, fontSize: Math.max(9, size * 0.3), boxShadow: `inset 0 0 0 1px ${fg}33` }}
    >
      {label}
    </span>
  );
}

export function VerdictPill({ verdict, small = false }: { verdict: Verdict; small?: boolean }) {
  const map: Record<Verdict, { cls: string; label: string }> = {
    green: { cls: "pill-green", label: "Strong tip" },
    lean: { cls: "pill-lean", label: "Good tip" },
    trap: { cls: "pill-trap", label: "Risky" },
    avoid: { cls: "pill-avoid", label: "Unlikely" },
    neutral: { cls: "pill-neutral", label: "Maybe" },
  };
  const m = map[verdict];
  return (
    <span className={`pill ${m.cls}`} style={small ? { fontSize: 10, padding: "2px 7px" } : undefined}>
      {verdict === "green" && <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />}
      {m.label}
    </span>
  );
}

export function ProbBar({
  parts,
  height = 8,
}: {
  parts: { label: string; value: number; color: string }[];
  height?: number;
}) {
  return (
    <div className="flex w-full overflow-hidden rounded-full bg-white/[0.06]" style={{ height }} role="img" aria-label={parts.map((p) => `${p.label} ${pct(p.value)}`).join(", ")}>
      {parts.map((p, i) => (
        <div key={i} style={{ width: `${Math.max(1.5, p.value * 100)}%`, background: p.color }} className="h-full transition-[width] duration-500" />
      ))}
    </div>
  );
}

export function ConsistencyBar({ value, showValue = true }: { value: number; showValue?: boolean }) {
  const v = Math.max(0, Math.min(100, value));
  const color = v >= 65 ? "var(--accent)" : v >= 52 ? "#8fd0ff" : "var(--amber)";
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-white/[0.08]">
        <div className="h-full rounded-full" style={{ width: `${v}%`, background: color }} />
      </div>
      {showValue && <span className="mono text-[11px] text-[var(--muted)]">{Math.round(v)}</span>}
    </div>
  );
}

export function Stat({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  accent?: "lime" | "blue" | "amber" | "red" | "none";
}) {
  const color =
    accent === "lime" ? "var(--accent)" : accent === "blue" ? "#8fd0ff" : accent === "amber" ? "var(--amber)" : accent === "red" ? "var(--red)" : undefined;
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className="mono mt-1 text-[20px] font-semibold leading-none sm:text-[22px]" style={{ color }}>
        {value}
      </div>
      {sub ? <div className="mt-1.5 text-[12px] leading-snug text-[var(--faint)]">{sub}</div> : null}
    </div>
  );
}

export function Sparkbars({ values, line, height = 44 }: { values: number[]; line: number; height?: number }) {
  if (!values.length) return null;
  const max = Math.max(...values, line * 1.15, 1);
  const w = 100;
  const bw = w / values.length;
  const lineY = height - (line / max) * (height - 4) - 2;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none" aria-label="Recent games versus line">
      <line x1="0" x2={w} y1={lineY} y2={lineY} stroke="var(--amber)" strokeWidth="0.8" strokeDasharray="3 2.5" opacity="0.85" />
      {values.map((v, i) => {
        const h = Math.max(2, (v / max) * (height - 6));
        return (
          <rect
            key={i}
            x={i * bw + bw * 0.18}
            width={bw * 0.64}
            y={height - h - 1}
            height={h}
            rx="1.2"
            fill={v > line ? "var(--accent)" : "var(--faint)"}
            opacity={v > line ? 0.95 : 0.85}
          />
        );
      })}
    </svg>
  );
}

export function SectionHead({
  eyebrow,
  title,
  sub,
  right,
}: {
  eyebrow?: string;
  title: string;
  sub?: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow ? <div className="label mb-1.5">{eyebrow}</div> : null}
        <h2 className="text-[19px] font-bold tracking-tight text-[var(--heading)] sm:text-[22px]">{title}</h2>
        {sub ? <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-[var(--muted)]">{sub}</p> : null}
      </div>
      {right}
    </div>
  );
}

export function EdgePill({ edge }: { edge: number | null | undefined }) {
  if (edge === null || edge === undefined) return null;
  const pts = edge * 100;
  return (
    <span
      className="mono inline-flex items-center rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold"
      style={{ color: "var(--ink)", background: "rgba(255,255,255,0.06)" }}
      title="Model probability minus the market-implied probability. Disagreement with the market is not a proven betting edge."
    >
      {pts >= 0 ? "+" : ""}
      {pts.toFixed(1)} vs mkt
    </span>
  );
}

export function DotList({ items, tone = "lime" }: { items: string[]; tone?: "lime" | "amber" }) {
  const c = tone === "amber" ? "var(--amber)" : "var(--accent)";
  return (
    <ul className="space-y-2.5">
      {items.map((t, i) => (
        <li key={i} className="flex gap-2.5 text-[13px] leading-relaxed text-[var(--ink)]">
          <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c }} />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}
