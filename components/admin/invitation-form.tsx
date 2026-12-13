"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { offerPreview } from "@/lib/domain/invitation-offer";
import type { Concession } from "@/lib/billing/concessions";

type Kind = "none" | "percent" | "free_months" | "free_account";

const KIND_LABEL: Record<Kind, string> = {
  none: "Pay the normal price",
  percent: "A percentage off",
  free_months: "A run of free months",
  free_account: "Free account, nothing to pay",
};

/**
 * Issue an invitation on chosen terms.
 *
 * The terms are one choice rather than four independent fields on purpose:
 * they are mutually exclusive, and a form that lets somebody set a percentage
 * AND a number of free months invites a question the billing system has no
 * answer to.
 */
export function InvitationForm() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  function go(index: number) {
    setStep(index);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
  }
  const [email, setEmail] = useState("");
  const [plan, setPlan] = useState<"standard" | "founding">("standard");
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [kind, setKind] = useState<Kind>("none");
  const [percent, setPercent] = useState(20);
  const [months, setMonths] = useState(3);
  const [percentMonths, setPercentMonths] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (step < 2) {
      setResult(null);
      go(step + 1);
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/admin/invitations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          plan,
          interval,
          kind,
          percent,
          months: kind === "percent" ? Number(percentMonths) || undefined : months,
          note,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
        mailSent?: boolean;
      };
      if (!res.ok) {
        setResult({ tone: "error", text: data.error ?? "That did not work." });
        return;
      }
      setResult({
        tone: data.mailSent ? "success" : "warning",
        text:
          data.message ??
          (data.mailSent
            ? "Invitation sent."
            : "The invitation was saved, but its email was not sent. Fix platform mail and retry it from the invitation list."),
      });
      setEmail("");
      setNote("");
      setKind("none");
      setPlan("standard");
      setInterval("month");
      setPercent(20);
      setMonths(3);
      setPercentMonths("");
      go(0);
      router.refresh();
    } catch {
      setResult({ tone: "error", text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  /*
   * What this offer costs, worked out from the same catalog checkout uses.
   *
   * The form collected a plan, a period and a discount and showed none of the
   * money, so choosing twenty-five per cent off a founding annual plan meant
   * doing the arithmetic in your head on a form whose output is a binding
   * offer. Computed here rather than fetched, so it moves with the fields
   * rather than a request behind them.
   */
  const preview = useMemo(() => {
    const concession: Concession =
      kind === "percent"
        ? { kind: "percent", percent, months: Number(percentMonths) || null }
        : kind === "free_months"
          ? { kind: "free_months", months }
          : kind === "free_account"
            ? { kind: "free_account" }
            : { kind: "none" };
    return offerPreview({ plan, interval, concession });
  }, [plan, interval, kind, percent, months, percentMonths]);

  return (
    <div className="max-w-2xl">
    <form data-clarity-mask="true" onSubmit={submit} className="space-y-3 panel-inset p-3 sm:p-4">
      <div>
        <h2 ref={heading} tabIndex={-1} className="scroll-mt-20 font-semibold">
          Step {step + 1} of 3 · {["Recipient and plan", "Offer terms", "Review invitation"][step]}
        </h2>
        <p className="pt-1 text-sm text-muted-foreground">
          {step === 0 ? null : <>For <strong className="break-all">{email}</strong></>}
        </p>
      </div>

      {result && (
        <p
          role={result.tone === "success" ? "status" : "alert"}
          className={`rounded-md border px-4 py-3 text-sm ${
            result.tone === "success"
              ? "border-pursue/40 bg-pursue/5 text-pursue"
              : result.tone === "warning"
                ? "border-review/40 bg-review/5 text-review"
                : "border-risk/40 bg-risk/5 text-risk"
          }`}
        >
          {result.text}
        </p>
      )}

      {step === 0 && <div className="grid grid-cols-2 gap-3">
        <label className="block col-span-2">
          <span className="label">Email address</span>
          <input
            type="email"
            required
            className="input mt-1 w-full"
            placeholder="name@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="label">Plan</span>
          <select
            className="input mt-1 w-full"
            value={plan}
            onChange={(e) => setPlan(e.target.value as "standard" | "founding")}
          >
            <option value="standard">Standard</option>
            <option value="founding">Founding</option>
          </select>
        </label>
        <label className="block">
          <span className="label">Billed</span>
          <select
            className="input mt-1 w-full"
            value={interval}
            onChange={(e) => setInterval(e.target.value as "month" | "year")}
          >
            <option value="month">Monthly</option>
            <option value="year">Annually</option>
          </select>
        </label>
      </div>}
      {step === 1 && <>
      <div>
        <label className="block">
          <span className="label">Terms</span>
          <select
            className="input mt-1 w-full"
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {kind === "percent" && (
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="label">Percentage off</span>
            <input
              type="number"
              min={1}
              max={100}
              className="input mt-1 w-full"
              value={percent}
              onChange={(e) => setPercent(Number(e.target.value))}
            />
          </label>
          <label className="block">
            <span className="label">Months</span>
            <input
              type="number"
              min={1}
              max={36}
              className="input mt-1 w-full"
              aria-describedby="duration-help"
              value={percentMonths}
              onChange={(e) => setPercentMonths(e.target.value)}
            />
          </label>
          <p id="duration-help" className="col-span-2 text-sm text-muted-foreground">
            Leave months blank for an ongoing discount.
          </p>
        </div>
      )}

      {kind === "free_months" && (
        <label className="block sm:max-w-[12rem]">
          <span className="label">Free months</span>
          <input
            type="number"
            min={1}
            max={36}
            className="input mt-1 w-full"
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
          />
        </label>
      )}

      <label className="block">
        <span className="label">Message (optional)</span>
        <input
          className="input mt-1 w-full"
          placeholder="Optional. Appears in the invitation email."
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>

      </>}
      {step === 2 && (
    <aside className="space-y-2 break-words text-sm" aria-label="Offer preview">
      <p className="font-medium">{preview.summary}</p>
      {preview.discount && kind !== "free_account" && <p>{preview.discount}</p>}
      <p>Account owner · Link expires {preview.expiresOn}</p>
      {note.trim() && <p className="border-l-2 pl-3">{note.trim()}</p>}
      <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium underline">Full offer details</summary>
      <dl className="mt-3 space-y-2.5 border-t border-border/60 pt-3 text-sm">
        {preview.lines.map((l) => (
          <div key={l.label}>
            <dt className="text-xs uppercase tracking-wide text-muted-foreground">{l.label}</dt>
            <dd className="font-medium text-foreground">{l.value}</dd>
            {l.note && (
              <dd className="pt-0.5 text-xs leading-relaxed text-muted-foreground">{l.note}</dd>
            )}
          </div>
        ))}

      </dl>
      <p className="mt-3 border-t border-border/60 pt-3 text-xs leading-relaxed text-muted-foreground">
        Accepting the invitation does not charge the recipient.
      </p>
      </details>
    </aside>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {step > 0 && <button type="button" className="btn-ghost" disabled={busy}
          onClick={() => { setResult(null); go(step - 1); }}>Back</button>}
        <button key={step} type="submit" className="btn-primary" disabled={busy || !email.trim()}>
          {busy ? "Sending…" : ["Continue to terms", "Review invitation", "Send invitation"][step]}
        </button>
      </div>
    </form>
    </div>
  );
}
