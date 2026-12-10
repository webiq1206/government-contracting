"use client";

import { useState, useEffect, useRef } from "react";

// Sensitive company details stay in memory unless the visitor explicitly
// requests tab-local recovery. Persist data and position together.
export function useWorksheet<T>(
  name: string,
  initial: T,
  validate: (value: unknown) => boolean,
) {
  const key = "brostco:worksheet:v1:" + name;
  const [values, setValues] = useState(initial);
  const [step, setStep] = useState(0);
  // Scorecard stores only the seven multiple-choice answers. Free text
  // (including company details and bid requirements) always needs opt-in.
  const [remember, setRemember] = useState(name === "scorecard");
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const session = useRef(0);
  const valid = useRef(validate);
  useEffect(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) || "null");
      if (
        draft &&
        valid.current(draft.values) &&
        Number.isInteger(draft.step) &&
        draft.step >= -2 &&
        draft.step < 200
      ) {
        const previous = window.history?.state?.brostcoWorksheet;
        if (
          previous?.key === key &&
          previous.step === draft.step &&
          Number.isSafeInteger(previous.session)
        ) {
          session.current = previous.session;
        }
        setValues(draft.values);
        setStep(draft.step);
        setRemember(true);
      }
    } catch {
      /* Storage may be disabled. */
    }
    setLoaded(true);
  }, [key]);
  useEffect(() => {
    if (!loaded || !remember) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({ values, step }));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [loaded, remember, step, values, key]);
  // Navigation records only a position, never company or solicitation details.
  useEffect(() => {
    if (!window.history) return;
    const onBack = (event: PopStateEvent) => {
      const saved = event.state?.brostcoWorksheet;
      if (saved?.key !== key || saved.session !== session.current) return;
      moved.current = true;
      setStep(saved.step);
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [key]);
  function go(n: number, record = true) {
    if (record && window.history && n !== step) {
      try {
        if (!session.current) session.current = Date.now();
        const state = (position: number) => ({
          brostcoWorksheet: { key, session: session.current, step: position },
        });
        window.history.replaceState(
          { ...window.history.state, ...state(step) },
          "",
        );
        window.history.pushState(state(n), "");
      } catch {
        /* Restricted browsers can still use the step buttons. */
      }
    }
    moved.current = true;
    setStep(n);
  }
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const title = heading.current;
    const container = title?.parentElement?.parentElement;
    const first =
      container?.querySelector<HTMLElement>(
        "fieldset:not([hidden]) input:checked",
      ) ??
      container?.querySelector<HTMLElement>(
        'fieldset:not([hidden]) input[type="radio"], label:not([hidden]) > textarea',
      );
    const target =
      step >= 0 && first && !first.closest("[hidden]") ? first : title;
    target?.focus?.({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, [step]);
  function remove() {
    try {
      sessionStorage.removeItem(key);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  function clear() {
    setValues(initial);
    setRemember(false);
    remove();
    session.current = 0;
    go(0, false);
  }
  function controls(labels: string[], canContinue: boolean) {
    const total = labels.length;
    const i = step >= total ? -1 : step;
    const review = i < 0;
    const summary = i === -2;
    return {
      i,
      summary,
      visible: (index: number) => i === -1 || index === i,
      heading: (
        <div className="bco-worksheet-heading">
          <h2 ref={heading} tabIndex={-1} aria-live="polite">
            {summary
              ? "Review"
              : review
                ? "Review and edit"
                : `Step ${i + 1} of ${total}`}
          </h2>
          <button
            type="button"
            className="bco-text-link"
            onClick={() => go(i === -1 ? 0 : -1)}
          >
            {i === -1 ? "Step by step" : "Show all fields"}
          </button>
          {summary && (
            <select
              aria-label="Edit a step"
              value=""
              onChange={(e) => go(Number(e.target.value))}
            >
              <option value="" disabled>
                Edit a step
              </option>
              {labels.map((label, index) => (
                <option key={index} value={index}>
                  {index + 1}. {label}
                </option>
              ))}
            </select>
          )}
        </div>
      ),
      actions: (
        <div className="bco-worksheet-controls">
          {!review && (
            <div className="bco-worksheet-actions">
              <button
                type="button"
                className="bco-button bco-button-secondary"
                onClick={() => go(i - 1)}
                disabled={i === 0}
              >
                Back
              </button>
              <button
                type="button"
                className="bco-button"
                onClick={() => go(i + 1 === total ? -2 : i + 1)}
                disabled={!canContinue}
              >
                {i + 1 === total ? "Review" : "Continue"}
              </button>
            </div>
          )}
          <label>
            <input
              type="checkbox"
              checked={remember}
              disabled={!loaded}
              onChange={(e) => {
                setRemember(e.target.checked);
                if (!e.target.checked) remove();
              }}
            />{" "}
            Restore after refresh in this tab
          </label>
          {failed && (
            <p role="alert">
              Browser storage unavailable. Download your work before leaving.
              Clear the site’s data to remove any saved draft.
            </p>
          )}
        </div>
      ),
    };
  }
  return { values, setValues, step, go, controls, clear };
}
export function validFields(value: unknown, template: object) {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Object.keys(template).every(
    (k) => typeof record[k] === "string" && record[k].length <= 2000,
  );
}
