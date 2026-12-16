"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { ANALYTICS_CHOICE_KEY, analyticsAllowed, setGa4Consent, syncGa4Page } from "@/lib/client/ga4";

import { PUBLIC_ROUTES } from "@/lib/domain/public-routes";

const CLARITY_CHOICE = "brostco:public-clarity-consent-v1";
const CHOICE_KEY = ANALYTICS_CHOICE_KEY;
const OPEN_PREFERENCES = "brostco:analytics-preferences";
type Choice = "granted" | "denied" | null;
type Clarity = ((...args: unknown[]) => void) & { q?: unknown[][] };
declare global { interface Window { clarity?: Clarity } }

/** In-flow entry point, shared by Settings and public privacy/footer links. */
export function AnalyticsPreferencesButton({ inheritColor = false }: { inheritColor?: boolean }) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => setAllowed(analyticsAllowed()), []);
  return <button type="button" disabled={!allowed}
    title={allowed ? undefined : "Browser privacy settings disable optional analytics."}
    onClick={() => window.dispatchEvent(new Event(OPEN_PREFERENCES))}
    className={`inline-flex min-h-11 items-center rounded px-2 py-2 text-left text-xs underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-default ${inheritColor ? "text-inherit focus-visible:outline-current" : "text-muted-foreground focus-visible:outline-accent"}`}>
    Analytics preferences
  </button>;
}

/** Start optional replay on public information pages only. */
export function ClarityAnalytics() {
  const pathname = usePathname();
  const [choice, setChoice] = useState<Choice>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => {
    setSlot(document.querySelector("[data-analytics-slot]"));
  }, [pathname]);
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const decline = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!analyticsAllowed()) return;
    try {
      const saved = localStorage.getItem(CHOICE_KEY);
      if (saved === "denied" || (saved === "granted" && localStorage.getItem(CLARITY_CHOICE) === "granted")) setChoice(saved);
    } catch { /* Storage may be disabled; keep the choice in memory. */ }
    setReady(true);
  }, []);
  useEffect(() => {
    const open = () => {
      if (!analyticsAllowed()) return;
      opener.current = document.activeElement as HTMLElement | null;
      setSettings(true);
    };
    window.addEventListener(OPEN_PREFERENCES, open);
    return () => window.removeEventListener(OPEN_PREFERENCES, open);
  }, []);
  useEffect(() => {
    if (!settings) return;
    decline.current?.focus({ preventScroll: true });
    return () => { if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); };
  }, [settings]);

  useEffect(() => {
    setGa4Consent(ready && choice === "granted");
    if (ready && choice === "granted") syncGa4Page(pathname);
  }, [choice, ready, pathname]);

  useEffect(() => {
    const eligible = PUBLIC_ROUTES.some(route => route.path === pathname)
      && !/^\/(?:signup|contact|tools|checkout|login|affiliate|register)(?:\/|$)/.test(pathname)
      && !window.location?.search && !window.location?.hash;
    if (!ready || choice !== "granted" || !analyticsAllowed() || !eligible) {
      if (ready && window.clarity) {
        window.clarity("consentv2", { analytics_Storage: "denied", ad_Storage: "denied" });
        window.clarity("stop");
      }
      return;
    }
    if (!window.clarity) {
      const enqueue: Clarity = (...args) => { (enqueue.q ??= []).push(args); };
      window.clarity = enqueue;
      const script = document.createElement("script");
      script.id = "microsoft-clarity";
      script.async = true;
      script.src = "https://www.clarity.ms/tag/ypg5p3oq1h";
      document.head.appendChild(script);
    }
    window.clarity("consentv2", { analytics_Storage: "granted", ad_Storage: "denied" });
  }, [choice, ready, pathname]);

  function choose(value: Exclude<Choice, null>) {
    try { localStorage.setItem(CLARITY_CHOICE, value); localStorage.setItem(CHOICE_KEY, value); } catch { /* Session-only choice. */ }
    setGa4Consent(value === "granted");
    if (value === "denied" && window.clarity) {
      window.clarity("consentv2", { analytics_Storage: "denied", ad_Storage: "denied" });
      window.clarity("stop");
    }
    setChoice(value);
    setSettings(false);
    // A fresh document unloads the tracker after withdrawal and restarts it
    // correctly if a visitor changes a previous decision.
    const clarityTag = document.querySelector('script[src*="clarity.ms/tag/"]');
    if (choice !== null && (clarityTag || document.getElementById("brostco-ga4"))) location.reload();
  }

  if (!ready) return null;
  if (choice !== null && !settings) return null;
  // First visits use document flow. Only an explicit preferences request
  // opens a floating panel, so the visitor can reach it from any scroll depth.
  const panel = (
    <section aria-label="Optional analytics"
      onKeyDown={event => { if (settings && event.key === "Escape") setSettings(false); }}
      className={`mx-auto max-w-xl rounded-xl border border-border-strong bg-surface p-4 text-sm text-foreground ${settings ? "fixed bottom-3 left-3 right-3 z-50 max-h-[90dvh] overflow-y-auto shadow-lg" : "my-4"}`}>
      <p>Allow Google Analytics to measure visits and signups and Microsoft Clarity to record masked sessions on public information pages? Both use optional cookies. <a className="underline" href="/privacy">Privacy details</a></p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button ref={decline} type="button" className="min-h-11 rounded border border-border-strong bg-surface px-4 py-2 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => choose("denied")}>Decline</button>
        <button type="button" className="min-h-11 rounded bg-accent px-4 py-2 text-on-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => choose("granted")}>Allow analytics</button>
        {settings && <button type="button" className="min-h-11 px-3 underline" onClick={() => setSettings(false)}>Close</button>}
      </div>
    </section>
  );
  return !settings && slot?.isConnected ? createPortal(panel, slot) : panel;
}
