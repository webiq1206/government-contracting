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
  const [remember, setRemember] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const valid = useRef(validate);
  useEffect(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) || "null");
      if (
        draft &&
        valid.current(draft.values) &&
        Number.isInteger(draft.step) &&
        draft.step >= -1 &&
        draft.step < 200
      ) {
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
  function go(n: number) {
    moved.current = true;
    setStep(n);
  }
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    heading.current?.focus?.({ preventScroll: true });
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
    go(0);
  }
  function controls(total: number, canContinue: boolean) {
    const i = step >= total ? -1 : step;
    const review = i === -1;
    return {
      i,
      visible: (index: number) => review || index === i,
      heading: (
        <div tabIndex={-1} ref={heading} className="bco-worksheet-heading">
          <strong aria-live="polite">
            {review ? "Review and edit" : `Step ${i + 1} of ${total}`}
          </strong>
          <button
            type="button"
            className="bco-text-link"
            onClick={() => go(review ? 0 : -1)}
          >
            {review ? "Step by step" : "Show all fields"}
          </button>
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
                onClick={() => go(i + 1 === total ? -1 : i + 1)}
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
