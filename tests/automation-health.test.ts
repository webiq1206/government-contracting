/**
 * The state the sidebar is allowed to show.
 *
 * The failure this module exists to prevent is specific and was live: a
 * heartbeat-driven sidebar printed "Running normally" while every agent run
 * was failing on an exhausted Anthropic credit balance. Nothing in the
 * arithmetic was wrong. The bug was that liveness was being reported as if it
 * answered a question about outcomes.
 *
 * So the tests that matter most here are not the happy path. They are the ones
 * that assert the words "Running normally" cannot appear while work is
 * stopped, and that a deliberate pause is never dressed up as a fault.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  assessAutomation,
  classifyFailure,
  causeSpec,
  formatFailureRate,
  type RunFact,
} from "@/lib/domain/automation-health";

const NOW = new Date("2026-08-25T18:00:00Z");
const RECENT = new Date(NOW.getTime() - 60_000).toISOString();

function run(over: Partial<RunFact> = {}): RunFact {
  return { agent: "scoring-engine", label: "Scoring Engine", status: "ok", startedAt: RECENT, ...over };
}

const BEATING = { paused: false, heartbeatAt: RECENT, phase: "ready", now: NOW };

describe("classifyFailure", () => {
  it("reads a receipt lease hold, old wording and new, as a short wait rather than an outage", () => {
    const cause = classifyFailure("AI work has an unresolved completion. Reconcile its saved output before retrying; no paid replay is allowed.");
    expect(cause).toBe("completion_reconciliation");
    expect(classifyFailure("AI work for this record is waiting on an earlier attempt that has not settled. It was not replayed.")).toBe("completion_reconciliation");
    expect(classifyFailure("AI failover is held: an earlier work receipt is still inside its lease.")).toBe("completion_reconciliation");
    expect(causeSpec(cause).blocking).toBe(false);
    expect(causeSpec(cause).repair).toContain("runs the work again");
    expect(causeSpec(cause).repair).not.toMatch(/reconcile the saved output/i);
  });
  it("does not turn a platform sender failure into an inbox outage", () => {
    const cause = classifyFailure("The platform Gmail connection or verified sender identity is not ready, so no recaps were sent.");
    expect(cause).toBe("sender_not_ready");
    expect(causeSpec(cause).effect).toContain("does not establish the state of inbox reading");
  });
  it("does not promise polling recovery for a sender lookup quota failure", () => {
    const cause = classifyFailure("Google could not list verified sending addresses. Quota Total Query Cost / Units per minute per user / gmail.googleapis.com. Nothing was sent.");
    expect(cause).toBe("mailbox_rate_limit");
    expect(causeSpec(cause).effect).toContain("sender lookup");
    expect(causeSpec(cause).effect).not.toMatch(/polling resumes/);
  });
  it("does not infer scoring success or automatic retries from incomplete output", () => {
    const cause = classifyFailure("completeJson failed after 1 attempts: AI response was not complete (max_tokens); no partial result was accepted.");
    expect(cause).toBe("model_output");
    expect(causeSpec(cause).effect).not.toContain("Scoring still ran");
    expect(causeSpec(cause).repair).not.toContain("retries on its own");
  });
  it("reads an exhausted credit balance as a credit problem", () => {
    expect(
      classifyFailure("The Anthropic account cannot pay for requests (its credit balance is too low).")
    ).toBe("provider_credit");
  });

  it("reads a rejected key as an auth problem, not a credit one", () => {
    // Both send the owner to console.anthropic.com, but to different pages and
    // for different money. Confusing them wastes a support round trip.
    expect(classifyFailure("Anthropic rejected the API key. It was revoked.")).toBe("provider_auth");
  });

  it("separates rate limiting from being down", () => {
    expect(classifyFailure("429 too many requests")).toBe("provider_rate_limit");
    expect(classifyFailure("Anthropic returned a server error (HTTP 529)")).toBe("provider_unavailable");
  });

  it("keeps Google quota 403 and old reconnect advice out of auth incidents", () => {
    expect(classifyFailure("Gmail 403: Quota exceeded for quota metric Total Query Cost, Units per minute per user. Reconnect Gmail."))
      .toBe("mailbox_rate_limit");
    expect(classifyFailure("Gmail 403: insufficient authentication scopes"))
      .toBe("integration_auth");
  });

  it("identifies unstoreable inbox text separately from connection failures", () => {
    expect(classifyFailure('Reply processing stopped: invalid byte sequence for encoding "UTF8": 0x00'))
      .toBe("mailbox_content");
    expect(causeSpec("mailbox_content").repair).not.toMatch(/reconnect|credit/i);
    expect(causeSpec("mailbox_rate_limit").title).toContain("Gmail");
  });

  it("reads a mailbox needing reconnection as an integration problem", () => {
    expect(classifyFailure("invalid_grant: token expired, reconnect gmail")).toBe("integration_auth");
  });

  it("does not infer a queue outage from legacy ambiguous admission logs", () => {
    expect(classifyFailure("Could not re-queue analysis (the queue refused the job because automation became paused)"))
      .toBe("unknown");
    expect(classifyFailure("pg-boss queue connection refused")).toBe("queue_unreachable");
  });

  it("does not guess when there is nothing to read", () => {
    expect(classifyFailure(null)).toBe("unknown");
    expect(classifyFailure("   ")).toBe("unknown");
  });

  it("reads an unreadable model reply as a known analysis failure", () => {
    expect(
      classifyFailure("completeJson failed after 2 attempts: unbalanced JSON in response")
    ).toBe("model_output");
    expect(causeSpec("model_output").title).toMatch(/unreadable/);
    expect(causeSpec("model_output").blocking).toBe(false);
  });

  it("marks the causes that stop work as blocking and the rest as not", () => {
    expect(causeSpec("provider_credit").blocking).toBe(true);
    expect(causeSpec("provider_auth").blocking).toBe(true);
    expect(causeSpec("integration_auth").blocking).toBe(true);
    expect(causeSpec("provider_rate_limit").blocking).toBe(false);
    expect(causeSpec("network").blocking).toBe(false);
  });
});

describe("assessAutomation", () => {
  it("is healthy when the worker is beating and nothing failed", () => {
    const h = assessAutomation({ ...BEATING, runs: [run(), run()] });
    expect(h.state).toBe("healthy");
    expect(h.headline).toBe("Running normally");
    expect(h.interrupt).toBe(false);
  });

  it("never says 'Running normally' while a blocking cause is live", () => {
    /*
     * The exact contradiction this module was written for. The worker is
     * beating perfectly -- it is picking jobs up promptly and failing them
     * promptly -- and the old sidebar called that healthy.
     */
    const h = assessAutomation({
      ...BEATING,
      runs: [
        run({ status: "error", error: "credit balance is too low" }),
        run({ status: "error", error: "credit balance is too low", agent: "outreach", label: "Outreach" }),
      ],
    });
    expect(h.state).toBe("blocked");
    expect(h.headline).not.toContain("Running normally");
    expect(h.detail).toContain("allowance");
    expect(h.detail).toContain("affected provider");
    expect(h.interrupt).toBe(true);
  });

  it("groups repeated failures with one cause into a single incident", () => {
    const runs = Array.from({ length: 40 }, (_, i) =>
      run({ status: "error", error: "credit balance is too low", agent: `agent-${i % 5}`, label: `Agent ${i % 5}` })
    );
    const h = assessAutomation({ ...BEATING, runs });
    expect(h.incidents).toHaveLength(1);
    expect(h.incidents[0].failures).toBe(40);
    expect(h.incidents[0].affectedWorkflows).toHaveLength(5);
  });

  it("puts a blocking incident above a more frequent non-blocking one", () => {
    // Fifty timeouts that retried are less important than one exhausted
    // balance that did not, however loud the log looks.
    const runs = [
      ...Array.from({ length: 50 }, () => run({ status: "error", error: "fetch failed: ETIMEDOUT" })),
      run({ status: "error", error: "credit balance is too low" }),
    ];
    const h = assessAutomation({ ...BEATING, runs });
    expect(h.incidents[0].cause).toBe("provider_credit");
    expect(h.state).toBe("blocked");
  });

  it("is degraded, not blocked, when failures are retryable", () => {
    const h = assessAutomation({
      ...BEATING,
      runs: [run(), run({ status: "error", error: "429 too many requests" })],
    });
    expect(h.state).toBe("degraded");
    expect(h.interrupt).toBe(false);
  });

  it("treats a deliberate pause as a pause, not a fault", () => {
    /*
     * Pausing stops the jobs, which produces failures, which would otherwise
     * be reported as an incident caused by the very act of pausing. Someone
     * who turned it off knows why it is off.
     */
    const h = assessAutomation({
      ...BEATING,
      paused: true,
      runs: [run({ status: "error", error: "credit balance is too low" })],
    });
    expect(h.state).toBe("paused");
    expect(h.interrupt).toBe(false);
  });

  it("treats an unconfigured account as setup, not failure", () => {
    const h = assessAutomation({ ...BEATING, configured: false, runs: [] });
    expect(h.state).toBe("not_configured");
    expect(h.headline).toContain("not set up");
  });

  it("is blocked when the worker has gone quiet, even with no failures", () => {
    // No failures is exactly what "nothing is running at all" looks like from
    // the job log, which is why the log alone was never enough.
    const h = assessAutomation({
      paused: false,
      heartbeatAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
      phase: "ready",
      runs: [],
      now: NOW,
    });
    expect(h.state).toBe("blocked");
    expect(h.detail).toContain("has not checked in");
  });

  it("reports an unreachable queue without needing a failed run to prove it", () => {
    const h = assessAutomation({ ...BEATING, phase: "queue-unreachable", runs: [] });
    expect(h.state).toBe("blocked");
    expect(h.incidents.some((i) => i.cause === "queue_unreachable")).toBe(true);
  });

  it("does not call a quiet new account broken", () => {
    const h = assessAutomation({ ...BEATING, runs: [] });
    expect(h.state).toBe("healthy");
    expect(h.detail).toContain("Nothing has been due to run yet");
  });

  it("flags a deep backlog even when nothing has failed", () => {
    const h = assessAutomation({ ...BEATING, runs: [run()], backlog: 120 });
    expect(h.state).toBe("degraded");
    expect(h.detail).toContain("120 jobs");
  });

  it("reports the last success so 'blocked' can say since when", () => {
    const older = new Date(NOW.getTime() - 3 * 3_600_000).toISOString();
    const h = assessAutomation({
      ...BEATING,
      runs: [
        run({ startedAt: older }),
        run({ status: "error", error: "credit balance is too low" }),
      ],
    });
    expect(h.lastSuccessAt).toBe(older);
  });

  it("does not compute a failure rate from too few runs", () => {
    // One failure out of two is not a 50% failure rate worth reporting, it is
    // two data points. It is also not a 0% failure rate: that would be a claim
    // of a clean record made about a sample too small to support one.
    const h = assessAutomation({ ...BEATING, runs: [run(), run({ status: "error", error: "boom" })] });
    expect(h.failureRate).toBeNull();
    expect(h.runs24h).toBe(2);
  });

  it("has no failure rate at all when nothing ran", () => {
    // The dangerous case. A stopped account reported 0% and read as flawless.
    const h = assessAutomation({ ...BEATING, runs: [] });
    expect(h.failureRate).toBeNull();
    expect(h.runs24h).toBe(0);
  });

  it("computes a rate once there is enough to compute one from", () => {
    const h = assessAutomation({
      ...BEATING,
      runs: [
        run(),
        run(),
        run({ status: "error", error: "boom" }),
        run({ status: "error", error: "boom" }),
      ],
    });
    expect(h.failureRate).toBe(0.5);
    expect(h.runs24h).toBe(4);
    expect(h.errors24h).toBe(2);
  });

  it("does not call a failing window healthy because the newest sample is clean", () => {
    /*
     * Production printed "Running normally" while Solicitation Analyst was
     * failing: the sidebar sampled the newest 500 rows, all scoring successes,
     * and never saw the seven failures sitting further back.
     */
    const h = assessAutomation({
      ...BEATING,
      runs: [run(), run()],
      windowRuns: 1270,
      windowErrors: 7,
    });
    expect(h.state).toBe("degraded");
    expect(h.headline).not.toContain("Running normally");
    expect(h.errors24h).toBe(7);
    expect(h.runs24h).toBe(1270);
    expect(h.failureRate).toBeCloseTo(7 / 1270);
  });

  it("does not print 0% when a handful of jobs failed", () => {
    expect(formatFailureRate(4 / 1471, 1471)).toBe("Under 1% of 1471");
    expect(formatFailureRate(0, 1471)).toBe("0% of 1471");
    expect(formatFailureRate(0.5, 4)).toBe("50% of 4");
  });
});

describe("what 'open opportunities affected' is allowed to count", () => {
  it("counts records waiting on analysis, not the whole live pipeline", () => {
    const src = readFileSync("lib/automation-status.ts", "utf8");
    expect(src).toContain("stage = 'analysis'");
    expect(src).toContain("stalled_analysis");
    expect(src).not.toContain("stage not in ('submitted','won','lost')");
  });
});

describe("automation health evidence", () => {
  it("does not report defaults when its status reads fail", () => {
    const src = readFileSync("lib/automation-status.ts", "utf8");
    const health = src.slice(
      src.indexOf("export async function automationHealth"),
      src.indexOf("export async function queueBacklogDepth")
    );
    expect(health).not.toContain(".catch(() => false)");
    expect(health).not.toContain(".catch(() => true)");
    expect(health).not.toContain(".catch(() => 0)");
    expect(health).not.toContain(".catch(() => []");
  });
});

it("routes budget holds to spending controls rather than a credit top-up", () => {
  expect(classifyFailure("API_BUDGET: You reached today's request limit.")).toBe("spending_limit");
});

describe("affected-provider recovery links", () => {
  it.each([
    ["OpenAI has insufficient credit", "/settings/integrations#openai"],
    ["OpenAI rejected the API key", "/settings/integrations#openai"],
    ["Anthropic credit balance too low", "/settings/integrations#claude"],
    ["Claude rejected the API key", "/settings/integrations#claude"],
    ["insufficient credit", "/settings/integrations"],
    ["OpenAI and Anthropic have insufficient credit", "/settings/integrations"],
  ])("routes %s to the affected connection", (error, href) => {
    const health = assessAutomation({ ...BEATING, runs: [run({ status: "error", error })] });
    expect(health.incidents[0].spec.repairHref).toBe(href);
  });
  it("keeps mixed-provider and unidentified failures on the overview regardless of ordering", () => {
    for (const other of ["Anthropic has insufficient credit", "insufficient credit"]) {
      for (const errors of [["OpenAI has insufficient credit", other], [other, "OpenAI has insufficient credit"]]) {
        const health = assessAutomation({ ...BEATING, runs: errors.map(error => run({status:"error",error})) });
        expect(health.incidents).toHaveLength(1);
        expect(health.incidents[0].spec.repairHref).toBe("/settings/integrations");
      }
    }
  });
});

describe("separate federal discovery, follow-up and AI evidence", () => {
  it.each(["SAM.gov rejected this key.", "401 Unauthorized for /opportunities/v2/search",
    "SAM PROBLEM: SAM request(s) failed (HTTP 401), see the poll-sam log entry."])("routes %s to federal search", error => {
    const h = assessAutomation({...BEATING, runs: [run({agent: "opportunity-monitor", status: "error", error})]});
    expect(h.state).toBe("blocked");
    expect(h.incidents[0].cause).toBe("sam_auth");
    expect(h.incidents[0].spec.repairHref).toBe("/settings/integrations#sam");
  });
  it("keeps the AI failure separate when both providers fail", () => {
    const h = assessAutomation({...BEATING, runs: ["SAM.gov rejected this key.", "OpenAI 401"].map(error => run({status:"error", error}))});
    expect(h.incidents.map(i => i.cause).sort()).toEqual(["provider_auth", "sam_auth"]);
  });
  it("shows historical errors but retires only the recovered search incident", () => {
    const runs = ["SAM.gov search failed (HTTP 401)", "OpenAI 401"].map(error => run({status:"error", error}));
    const h = assessAutomation({...BEATING, runs, recoveredThrough: {sam_auth: NOW.toISOString()}});
    expect(h.incidents.map(i => i.cause)).toEqual(["provider_auth"]);
    expect(h.errors24h).toBe(2);
  });
  it("distinguishes throttling, holds and failed actions", () => {
    expect(classifyFailure("SAM.gov search failed (HTTP 429)")).toBe("sam_quota");
    const message = "Sent 0 follow-up(s) of 4 due. 4 follow-up(s) were held with their schedules preserved.";
    expect(classifyFailure(message)).toBe("followup_hold");
    expect(classifyFailure(message + " 2 follow-up action(s) failed and need attention.")).not.toBe("followup_hold");
  });
});
