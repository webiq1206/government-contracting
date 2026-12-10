"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { requestSignIn } from "@/lib/client/sign-in";

export function LoginForm({ destination = "/today" }: { destination?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setLoading(true);
    setError("");
    const result = await requestSignIn(email, password);
    if (result.ok) {
      // Start a fresh authenticated document. Refreshing the old route while
      // pushing the new one can leave the sign-in form waiting indefinitely.
      window.location.replace(destination);
    } else {
      setError(result.error);
      submitting.current = false;
      setLoading(false);
    }
  }

  return (
    <form data-clarity-mask="true" onSubmit={onSubmit} className="space-y-5">
      <div>
        {/*
          * htmlFor, not just visible text. Both of these labels rendered on
          * screen and were tied to nothing, so a screen reader announced two
          * blank text boxes on the page every customer has to pass through.
          * Invisible to sighted review, which is why the sweep now measures
          * signed-out pages: it used to sign in THROUGH this form without ever
          * looking at it.
          */}
        <label className="label" htmlFor="login-email">
          Email
        </label>
        <input
          id="login-email"
          type="email"
          className="input mt-1.5"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          required
        />
      </div>
      <div>
        <div className="flex items-center justify-between gap-2">
          <label className="label" htmlFor="login-password">
            Password
          </label>
          <Link
            href="/forgot-password"
            className="inline-flex coarse:min-h-11 items-center text-xs font-medium text-accent-strong hover:underline"
          >
            Forgot password?
          </Link>
        </div>
        <div className="relative mt-1.5">
          <input
            id="login-password"
            type={showPassword ? "text" : "password"}
            className="input pr-20"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 inline-flex min-w-11 items-center justify-center px-3 text-xs font-semibold text-accent-strong hover:underline"
            aria-label={showPassword ? "Hide password" : "Show password"}
            aria-pressed={showPassword}
            aria-controls="login-password"
            onClick={() => setShowPassword((visible) => !visible)}
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-risk">{error}</p>}
      <button type="submit" className="btn-primary w-full" disabled={loading} aria-busy={loading}>
        {loading ? "Signing in..." : <>Sign in <span aria-hidden="true">→</span></>}
      </button>
      <p className="text-center text-xs text-muted-foreground">
        New here?{" "}
        <Link
          href="/signup"
          className="inline-flex coarse:min-h-11 items-center font-medium text-accent-strong hover:underline"
        >
          Start your free trial
        </Link>
      </p>
    </form>
  );
}
