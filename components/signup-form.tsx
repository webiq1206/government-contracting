"use client";

import { useEffect, useRef, useState } from "react";
import { actionError } from "@/lib/client/action-request";
import Link from "next/link";
import { growthAttribution } from "@/lib/client/growth-attribution";
import { marketingEvent } from "@/lib/client/marketing-event";
import { ga4Signup } from "@/lib/client/ga4";

const draftKey = "brostco:trial-details";
const empty = { name: "", companyName: "", email: "" };

export function SignupForm({
  initialPlan,
  promoActive,
}: {
  initialPlan: "founding" | "standard";
  promoActive: boolean;
}) {
  const submitting = useRef(false);
  const started = useRef(false);
  const plan =
    initialPlan === "founding" && !promoActive ? "standard" : initialPlan;
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [details, setDetails] = useState(empty);
  const [account, setAccount] = useState(false);
  const [ready, setReady] = useState(false);
  const [touched, setTouched] = useState<string[]>([]);
  const [validEmail, setValidEmail] = useState(false);
  const [validPassword, setValidPassword] = useState(false);
  const name = useRef<HTMLInputElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const navigated = useRef(false);
  const identified = !!details.name.trim() && !!details.companyName.trim();

  // Preserve only contact details in this tab. Never persist a password.
  useEffect(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey) || "null");
      if (
        draft &&
        typeof draft.name === "string" &&
        typeof draft.companyName === "string" &&
        typeof draft.email === "string"
      ) {
        setDetails({
          name: draft.name,
          companyName: draft.companyName,
          email: draft.email,
        });
        setAccount(
          !!(
            draft.name.trim() &&
            draft.companyName.trim() &&
            window.location.hash === "#account"
          ),
        );
      }
    } catch {
      /* Storage can be disabled. */
    }
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(details));
    } catch {
      /* In-memory only. */
    }
    const sync = () => {
      navigated.current = true;
      setAccount(identified && window.location.hash === "#account");
      setError(null);
    };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [details, ready, identified]);
  useEffect(() => {
    setValidEmail(email.current?.validity.valid ?? false);
    if (navigated.current) (account ? email : name).current?.focus();
  }, [account, ready]);

  function step(second: boolean) {
    navigated.current = true;
    setError(null);
    setShowPassword(false);
    const path = window.location.pathname + window.location.search;
    if (second)
      window.history.pushState({ trialStep: 2 }, "", path + "#account");
    else window.history.replaceState({}, "", path);
    setAccount(second);
  }
  function field(key: keyof typeof empty, label: string, autocomplete: string) {
    const invalid =
      touched.includes(key) &&
      (key === "email" ? !validEmail : !details[key].trim());
    return (
      <div>
        <label className="label" htmlFor={key}>
          {label}
        </label>
        <input
          ref={key === "name" ? name : key === "email" ? email : undefined}
          id={key}
          name={key}
          type={key === "email" ? "email" : "text"}
          required
          disabled={pending}
          autoComplete={autocomplete}
          className="input mt-1.5"
          value={details[key]}
          aria-invalid={invalid}
          aria-describedby={invalid ? key + "-error" : undefined}
          onBlur={() =>
            setTouched((prev) => (prev.includes(key) ? prev : [...prev, key]))
          }
          onChange={(event) => {
            const input = event.currentTarget;
            const value = input.value;
            if (key === "email") setValidEmail(input.validity.valid);
            setDetails((prev) => ({ ...prev, [key]: value }));
          }}
        />
        {invalid && (
          <p id={key + "-error"} className="text-sm text-risk" role="alert">
            {key === "email"
              ? "Enter a valid work email."
              : key === "name"
                ? "Enter your name."
                : "Enter your company name."}
          </p>
        )}
      </div>
    );
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting.current || pending || !identified) return;
    if (!account) {
      step(true);
      return;
    }
    if (!validEmail || !validPassword) return;
    submitting.current = true;
    setError(null);
    setPending(true);
    const fd = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: details.name.trim(),
          companyName: details.companyName.trim(),
          email: String(fd.get("email") || ""),
          password: String(fd.get("password") || ""),
          plan,
          attribution: growthAttribution(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        redirect?: string;
      };
      if (!res.ok) {
        marketingEvent("signup_error", { location: "form" });
        setError(actionError(res.status, data?.error));
        setPending(false);
        return;
      }
      if (data?.redirect !== "/today") throw new Error("No trial confirmation");
      try {
        sessionStorage.removeItem(draftKey);
      } catch {
        /* Storage is optional. */
      }
      await ga4Signup(plan).catch(() => {});
      window.location.replace("/today");
    } catch {
      marketingEvent("signup_error", { location: "form" });
      setError(
        "Account setup could not be confirmed. Your details are still here. Try signing in before creating the account again.",
      );
      setPending(false);
    } finally {
      submitting.current = false;
    }
  }

  return (
    <form
      data-clarity-mask="true"
      onSubmit={onSubmit}
      onFocus={() => {
        if (!started.current) {
          started.current = true;
          marketingEvent("signup_started", { location: "form" });
        }
      }}
      className="space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
        <span aria-live="polite">
          Step {account ? "2 of 2 · Sign-in details" : "1 of 2 · Your company"}
        </span>
        {account && (
          <button
            type="button"
            disabled={pending}
            className="min-h-11 px-2 text-accent-strong underline"
            onClick={() => step(false)}
          >
            Back
          </button>
        )}
      </div>
      {!account && (
        <>
          {field("name", "Your name", "name")}
          {field("companyName", "Company name", "organization")}
          <button
            data-continue
            type="submit"
            className="btn-primary w-full"
            disabled={!identified}
          >
            Continue
          </button>
        </>
      )}
      <div hidden={!account} className="space-y-3">
        {account && (
          <details className="text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center break-all text-accent-strong">
              Review company details
            </summary>
            <p className="break-words">
              {details.name} · {details.companyName}
            </p>
            <button
              type="button"
              disabled={pending}
              className="min-h-11 text-accent-strong underline"
              onClick={() => step(false)}
            >
              Edit details
            </button>
          </details>
        )}
        {account && field("email", "Work email", "email")}
        <div>
          <div className="flex items-center justify-between gap-2">
            <label className="label" htmlFor="password">
              Password
            </label>
            <button
              type="button"
              className="inline-flex coarse:min-h-11 items-center text-xs font-semibold text-accent-strong hover:underline"
              aria-controls="password"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((visible) => !visible)}
            >
              {showPassword ? "Hide password" : "Show password"}
            </button>
          </div>
          <input
            disabled={!account || pending}
            aria-describedby="password-help"
            onChange={(event) =>
              setValidPassword(event.currentTarget.value.length >= 10)
            }
            id="password"
            name="password"
            type={showPassword ? "text" : "password"}
            required
            minLength={10}
            className="input mt-1.5"
            autoComplete="new-password"
          />
          <p
            id="password-help"
            className="mt-1.5 text-xs text-muted-foreground"
          >
            At least 10 characters.
          </p>
        </div>
        <input type="hidden" name="plan" value={plan} />
        {error && (
          <p role="alert" className="text-sm text-risk">
            {error}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          By continuing you agree to the{" "}
          <Link className="underline" href="/terms">
            Terms
          </Link>{" "}
          and{" "}
          <Link className="underline" href="/privacy">
            Privacy Policy
          </Link>
          .
        </p>
        <button
          type="submit"
          className="btn-primary w-full"
          disabled={pending || !validEmail || !validPassword}
        >
          {pending
            ? "Creating account..."
            : plan === "founding"
              ? "Start founding 7-day free trial"
              : "Start 7-day free trial"}
        </button>
      </div>
      <p className="text-center text-xs text-muted-foreground">
        Already have an account?{" "}
        <Link
          href="/login"
          className="inline-flex coarse:min-h-11 items-center font-medium text-accent-strong hover:underline"
        >
          Log in
        </Link>
      </p>
    </form>
  );
}
