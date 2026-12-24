"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { RefreshCw } from "lucide-react";

export default function RefreshButton({ label = "Refresh" }: { label?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
      aria-label="Refresh data"
    >
      <RefreshCw size={14} className={pending ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
      {pending ? "Refreshing…" : label}
    </button>
  );
}
