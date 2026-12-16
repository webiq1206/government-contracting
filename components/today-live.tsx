"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { subscribeWorkspacePulse } from "@/lib/workspace-pulse";

/** Keep the current list in place while someone is working. */
export function TodayLive() {
  const router = useRouter();
  const [stale, setStale] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const baseline = useRef<string | null>(null);

  useEffect(() => subscribeWorkspacePulse((value, resumed) => {
    setUnavailable(value === null);
    if (value === null) return;
    const changed = baseline.current !== null && baseline.current !== value;
    if (changed || (resumed && baseline.current === null)) setStale(true);
    baseline.current = value;
  }), []);

  if (!stale && !unavailable) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-2 text-sm">
      <span>{unavailable ? "Live updates are unavailable. This list may be out of date." : "New activity is available."}</span>
      <button type="button" className="btn-ghost min-h-11" onClick={() => {
        setStale(false);
        router.refresh();
      }}>Refresh Today</button>
    </div>
  );
}
