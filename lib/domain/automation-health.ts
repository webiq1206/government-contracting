/**
 * One answer to "is the automation working?", for every surface that asks.
 *
 * There were two, and they contradicted each other in public. The sidebar
 * computed its own answer from the worker's heartbeat -- "has the process
 * checked in recently" -- and printed "Running normally" whenever it had. The
 * Automation Log, on the same account at the same moment, listed page after
 * page of failed runs because the Anthropic account was out of credit. Both
 * were reporting honestly about different things. Together they told the
 * operator the machine was fine while nothing was being scored, analysed or
 * drafted, which is the single most expensive lie this product can tell:
 * everything looks handled, so nobody handles it, and the deadlines pass.
 *
 * The fix is not a better heartbeat. It is admitting that "the process is
 * alive" and "the work is getting done" are different questions, and that the
 * operator only ever cared about the second one. A worker that is beating
 * steadily while every job it picks up fails is not healthy. It is blocked,
 * and blocked is worse than down, because down is obvious.
 *
 * So this module takes both kinds of fact -- liveness AND outcomes -- and
 * returns one state that every surface renders. Five states, chosen because
 * they are the five different things an operator would DO:
 *
 *   healthy         nothing to do
 *   degraded        something is failing, but work is still moving; look soon
 *   blocked         work has stopped; fix this now or deadlines pass
 *   paused          a human turned it off; turn it back on when ready
 *   not_configured  it was never set up; finish setup to start
 *
 * `paused` and `not_configured` are deliberately not failures. Reporting a
 * deliberate pause as an incident trains people to ignore incidents, and
 * reporting an unfinished setup as a fault sends a new customer looking for a
 * bug in something that is simply waiting for them.
 *
 * Pure. The caller gathers the facts; this decides what they add up to.
 */

export type AutomationState = "healthy" | "degraded" | "blocked" | "paused" | "not_configured";

/**
 * Why something is failing, at the level a repair is chosen.
 *
 * Deliberately coarse. Forty stack traces that all say "credit balance too
 * low" are one problem with one fix, and listing them forty times buries the
 * other two problems that also need attention. The cause is what gets grouped
 * on, so it has to be the thing a person would act on, not the thing the
 * exception happened to say.
 */
export type IncidentCause =
  | "completion_reconciliation"
  | "sender_not_ready"
  | "spending_limit"
  | "provider_credit"
  | "sam_auth"
  | "sam_quota"
  | "followup_hold"
  | "provider_auth"
  | "provider_refusal"
  | "provider_rate_limit"
  | "mailbox_rate_limit"
  | "mailbox_content"
  | "provider_unavailable"
  | "integration_auth"
  | "queue_unreachable"
  | "database"
  | "network"
  | "not_configured"
  | "model_output"
  | "scoring_stall"
  | "unknown";

export interface IncidentSpec {
  /** Plain language, no stack trace, no provider jargon. */
  title: string;
  /** What stops working while this is true, in the operator's terms. */
  effect: string;
  /** The exact thing to do. One action, not a list of possibilities. */
  repair: string;
  /** Where to go and do it, when there is somewhere. */
  repairHref?: string;
  /**
   * Whether work stops entirely. A blocking cause outranks any number of
   * non-blocking ones: one exhausted credit balance matters more than fifty
   * timeouts that retried successfully.
   */
  blocking: boolean;
}

/**
 * Exported as INCIDENT_SPECS as well, for the platform-wide health page.
 *
 * That page groups failures by the same cause this module classifies, so it
 * needs the same repair text. Two copies would drift, and the way anybody
 * would find out is an administrator following the wrong instruction during
 * an outage.
 */
const CAUSES: Record<IncidentCause, IncidentSpec> = {
  completion_reconciliation: {
    title: "AI work waited on an earlier attempt's lease",
    effect: "The affected record was refused for this run because an earlier attempt had not settled. Nothing was billed twice. The lease ends about 25 minutes after that attempt started.",
    repair: "Nothing to do. The scheduled recovery sweep runs the work again once the lease ends. If the same record is still held after an hour, the worker is being interrupted mid-call; check the deployment's restarts.",
    blocking: false,
  },
  sender_not_ready: {
    title: "The platform email sender is not ready",
    effect: "The recorded recap attempts did not send because the platform connection or verified sender identity was not ready. This does not establish the state of inbox reading.",
    repair: "Ask the platform administrator to check the Gmail connection and verified sender identity. Confirm the current state before any authorized retry.",
    blocking: true,
  },
  spending_limit: {
    title: "API work stopped at a spending control",
    effect: "New paid requests are on hold to protect your account’s budget. Some automated tasks are waiting.",
    repair: "Review spending limits or resume API work in Settings, API Usage.",
    repairHref: "/settings/api-usage",
    blocking: true,
  },
  provider_credit: {
    title: "The provider account has reached its allowance",
    effect:
      "Work using the affected provider is waiting for credit or its account allowance to reset. Other connected services may still work.",
    repair: "Check billing and usage limits at the provider named in the failure. Respect its reset time and your approved budget; replacing a valid key will not reset an allowance.",
    repairHref: "/settings/integrations",
    blocking: true,
  },
  sam_auth: {
    title: "SAM.gov rejected the search request",
    effect: "Federal search may be missing new notices. Existing opportunities remain available.",
    repair: "Test the SAM.gov key under Integrations. If rejected, test a current key, save it and confirm the next search succeeds.",
    repairHref: "/settings/integrations#sam",
    blocking: true,
  },
  sam_quota: {
    title: "SAM.gov limited federal searches",
    effect: "This search may have missed federal notices.",
    repair: "Wait for the SAM.gov allowance to reset. Check the next search before relying on the feed.",
    repairHref: "/settings/integrations#sam",
    blocking: false,
  },
  followup_hold: {
    title: "Follow-ups are on hold",
    effect: "The held messages did not leave BrostCo. Their schedules are preserved.",
    repair: "Review follow-up warnings for the affected opportunities. Check each hold before attempting another send.",
    repairHref: "/agents?agent=outreach-followup&level=warn#automation-activity",
    blocking: false,
  },
  provider_auth: {
    title: "A provider key was rejected",
    effect:
      "Requests using this provider connection are blocked. Check the affected workflows below; this does not mean every integration has stopped.",
    repair: "Check the provider named in the failure and update only that connection under Settings, Integrations. Confirm recovery before retrying affected work.",
    repairHref: "/settings/integrations",
    blocking: true,
  },
  provider_refusal: {
    title: "A provider refusal needs review",
    effect: "The affected work is held. The recorded refusal does not establish a revoked key, exhausted balance or rate limit.",
    repair: "Review the saved provider diagnostics and the matched account's access and limits before an authorized retry.",
    repairHref: "/settings/api-usage",
    blocking: true,
  },
  provider_rate_limit: {
    title: "The AI account is being rate limited",
    effect: "Work is running slower than usual and some jobs are being retried.",
    repair: "This usually clears itself. If it lasts more than an hour, ask the provider named in the failure to raise the account limits.",
    blocking: false,
  },
  mailbox_rate_limit: {
    title: "Gmail limited requests",
    effect: "The recorded Gmail operation exceeded an allowance. Check the error details to distinguish inbox reading, sender lookup and sending; this does not prove a current outage or a later retry.",
    repair: "Wait for the Gmail allowance to reset. Reconnecting Gmail or changing the AI key will not raise this limit.",
    repairHref: "/settings/integrations#gmail",
    blocking: false,
  },
  mailbox_content: {
    title: "Imported text could not be saved",
    effect: "Imported message or document text contains a character the database cannot store. The affected job could not finish.",
    repair: "Review the named job and its error details. Keep the original source, fix text normalization, then retry the affected work.",
    blocking: false,
  },
  provider_unavailable: {
    title: "The AI service is returning errors",
    effect: "Some jobs are failing and will be retried. This is on the provider's side.",
    repair: "No action needed yet. Retries continue automatically.",
    blocking: false,
  },
  integration_auth: {
    title: "A connected account needs reconnecting",
    effect: "Email cannot be sent or read, so outreach and replies have stopped moving.",
    repair: "Reconnect the mailbox under Settings, Integrations.",
    repairHref: "/settings/integrations#gmail",
    blocking: true,
  },
  queue_unreachable: {
    title: "The job queue cannot be reached",
    effect: "No automated work can start. Anything already queued is waiting.",
    repair: "The worker is retrying. If this lasts more than a few minutes, restart the deployment.",
    blocking: true,
  },
  database: {
    title: "The database is refusing connections",
    effect: "Automated work cannot read or write. The application itself may be affected.",
    repair: "Check the database is running and that its connection limit has not been exhausted.",
    blocking: true,
  },
  network: {
    title: "Outbound network calls are failing",
    effect: "Jobs that reach outside the deployment are failing and will be retried.",
    repair: "Check the deployment's outbound access if this persists.",
    blocking: false,
  },
  not_configured: {
    title: "Automation has not been set up",
    effect: "Nothing runs automatically yet.",
    repair: "Finish setup under Settings, Integrations.",
    repairHref: "/settings/integrations",
    blocking: false,
  },
  scoring_stall: {
    title: "Scoring has stopped while new solicitations arrived",
    effect: "New opportunities came in during the last day and none of them received a finished score.",
    repair: "The recovery probe keeps checking the AI provider. This notice closes itself once a score finishes.",
    repairHref: "/agents",
    blocking: true,
  },
  model_output: {
    title: "An analysis came back unreadable",
    effect:
      "The affected AI response was incomplete or could not be read. The failure alone does not establish whether scoring or other work completed.",
    repair:
      "Review the saved response and error details before any authorized retry. Do not assume a partial response was accepted or bypass spending controls.",
    blocking: false,
  },
  unknown: {
    title: "Jobs are failing for an unrecognised reason",
    effect: "Some automated work is not completing.",
    repair: "Open the incident for the underlying error, and send it to support if it is not obvious.",
    blocking: false,
  },
};

export function causeSpec(cause: IncidentCause, errors: readonly string[] = []): IncidentSpec {
  const spec = CAUSES[cause];
  if (cause !== "provider_credit" && cause !== "provider_auth") return spec;
  // A grouped incident may involve several providers. Only deep-link when
  // every failure identifies the same provider; ambiguity goes to the overview.
  const providers = errors.map((error) => {
    const openai = /\bopenai\b/i.test(error);
    const claude = /\banthropic\b|\bclaude\b/i.test(error);
    return openai === claude ? null : openai ? "openai" : "claude";
  });
  const provider = providers[0];
  return provider && providers.every((p) => p === provider)
    ? { ...spec, repairHref: `/settings/integrations#${provider}` }
    : spec;
}

/**
 * Read a root cause out of an error message.
 *
 * Order matters and is not alphabetical. Credit is tested before the generic
 * billing words because "insufficient credit balance" also contains "balance";
 * explicit quota failures are checked before generic HTTP authentication
 * codes because Google uses 403 for throttling. Each branch identifies the
 * cause uniquely.
 */
export function classifyFailure(error: string | null | undefined): IncidentCause {
  const text = (error ?? "").toLowerCase();
  if (!text.trim()) return "unknown";
  if (/ai work has an unresolved completion|reconcile its saved output before retrying|provider request is in progress or has an unresolved outcome|waiting on an earlier attempt that has not settled|earlier work receipt is still inside its lease/.test(text)) return "completion_reconciliation";
  if (/no verified platform sender|platform gmail connection or verified sender identity is not ready/.test(text)) return "sender_not_ready";
  if (/api_budget:|api use is paused|api limit cannot cover|maximum request cost|hard dollar limit/.test(text)) return "spending_limit";
  // The account log names SAM.gov. The platform rollup may only say
  // "SAM PROBLEM" or "poll-sam". Neither is evidence about AI credentials.
  if (/\bsam\.gov\b|\bsam (?:problem|request)|poll-sam|\/opportunities\/v2\/search/.test(text)) {
    if (/\b429\b|rate.?limit|request limit|quota exceeded/.test(text)) return "sam_quota";
    if (/\b(?:401|403)\b|900901|invalid credentials|sam auth failed|api_key_invalid|rejected (?:the |this )?(?:api )?key|did not recognize this key|invalid (?:api )?key/.test(text)) return "sam_auth";
  }
  if (/follow-up\(s\) were held with their schedules preserved/.test(text) &&
      !/follow-up action\(s\) failed/.test(text)) return "followup_hold";
  // Credit and quota are named before the generic "provider refusal" phrase.
  // A 429 that says "provider refusal" is a rate limit, not a separate outage,
  // and treating it as one is how recovery skips the jobs the probe just fixed.
  if (/credit balance|insufficient (?:credit|funds)|add credit|specified (?:api )?usage limits|regain access on|insufficient_quota|exceeded your current quota|billing quota|organization spend limit|project spend limit|organization usage limit/.test(text)) return "provider_credit";
  if (/not configured|missing key|no api key/.test(text)) return "not_configured";
  // Google can return quota exhaustion as HTTP 403. Check throttling before
  // authentication, including historical messages with a reconnect suffix.
  if (/invalid byte sequence for encoding.*0x00|\\u0000 cannot be converted/.test(text)) return "mailbox_content";
  if (/rate.?limit|quota exceeded|quota.*(?:per minute|per user)|429|too many requests/i.test(text)) {
    return /gmail|mailbox|inbox/.test(text) ? "mailbox_rate_limit" : "provider_rate_limit";
  }
  // A generic "provider refusal (HTTP 401)" has not established a bad key.
  // Name that before the status-code check, which would otherwise call it auth.
  if (/provider refusal/.test(text)) return "provider_refusal";
  // Match the named service before generic HTTP/auth words. A Google 401 is
  // not repaired by replacing an Anthropic key, and a Gmail timeout is not an
  // expired grant.
  if (/invalid_grant|refresh token|token expired|reconnect.*(?:mail|google)|(?:gmail|google|mailbox).*(?:401|403|unauthori[sz]ed|revoked|reconnect|authentication)|no verified platform sender|platform gmail connection or verified sender identity is not ready/.test(text)) return "integration_auth";
  if (/rejected this key|api key|unauthori[sz]ed|invalid key|revoked|\b401\b|\b403\b/.test(text)) return "provider_auth";
  if (/econnrefused.*5432|database|relation .* does not exist|too many connections|too many clients|remaining connection slots/.test(text))
    return "database";
  // Older recovery logs guessed that every null admission meant a paused
  // queue. Keep their unfinished work visible without claiming an outage.
  if (/queue refused the job because automation became paused|retry was not admitted/.test(text)) return "unknown";
  if (/queue|pg-?boss/.test(text)) return "queue_unreachable";
  if (/5\d\d|server error|overloaded|service unavailable/.test(text)) return "provider_unavailable";
  // A connection attempt that failed on every address rejects with an
  // AggregateError; its members are unwrapped by the runner, but an older
  // row may still carry only the name.
  if (/fetch failed|enotfound|etimedout|econnrefused|econnreset|network|timeout|aborted|unreachable|aggregateerror/.test(text)) return "network";
  if (/unbalanced json|invalid json|completejson|could not parse|json parse/.test(text))
    return "model_output";
  return "unknown";
}

/** One run of one agent, as the health model needs to see it. */
export interface RunFact {
  agent: string;
  /** The agent's display name, for naming affected workflows. */
  label?: string;
  status: "ok" | "error" | "running" | string;
  startedAt: string | Date;
  error?: string | null;
}

export interface HealthInput {
  /** The master switch. A deliberate stop, not a fault. */
  paused: boolean;
  platformPaused?: boolean;
  /** Only a completed recovery can retire historical failures of its cause. */
  recoveredThrough?: Partial<Record<IncidentCause, string>>;
  /** Current route admission evidence, independent of the rolling event log. */
  providerHolds?: { provider: string; tier: string; reason: string }[];
  /** The worker's own check-in, when it has written one. */
  heartbeatAt?: string | Date | null;
  /** What the worker says it is doing: "ready", "queue-unreachable", ... */
  phase?: string | null;
  /** Runs in the recent window, newest first or not, order does not matter. */
  runs: RunFact[];
  /**
   * Jobs waiting to be picked up, or null when the queue backend cannot be
   * counted. Null rather than zero on purpose: "we do not know" and "there is
   * nothing waiting" are different facts, and showing an unknown as zero is
   * how a growing backlog stays invisible.
   */
  backlog?: number | null;
  /**
   * Whether the account has the credentials automation needs at all. False
   * means "never set up", which is a setup step and not a failure.
   */
  configured?: boolean;
  /** Opportunities held up by the failures, when the caller can count them. */
  affectedOpportunities?: number;
  now?: Date;
  /**
   * Total ok+error runs in the window, when `runs` is a sample rather than
   * every row. A newest-500 cap of successes hid older failures and printed
   * "Running normally" over a failing analyst.
   */
  windowRuns?: number;
  /** Failed runs in the window, when `runs` does not contain every failure. */
  windowErrors?: number;
}

export interface Incident {
  cause: IncidentCause;
  spec: IncidentSpec;
  /** How many runs failed this way in the window. */
  failures: number;
  /** Which agents hit it, by display label where known. */
  affectedWorkflows: string[];
  firstSeen: string;
  lastSeen: string;
  /** One representative error, kept for the "Technical details" disclosure. */
  sample: string;
  /** A current route hold is not an additional failed event. */
  currentProviderHold?: boolean;
  /** Configured routes are not observed failed workflows. */
  heldRoutes?: string[];
}

export interface AutomationHealth {
  state: AutomationState;
  /** Six words for a sidebar. Never "Running normally" unless it is true. */
  headline: string;
  /** One sentence with the reason, for a banner or a tooltip. */
  detail: string;
  /** Grouped by root cause, worst first. */
  incidents: Incident[];
  lastSuccessAt: string | null;
  backlog: number | null;
  affectedOpportunities: number;
  /**
   * Failed runs over all runs in the window, or null when there were too few
   * runs to say anything. Nought is a claim of a perfect record, and an
   * account where nothing ran at all has no record to be perfect: reporting
   * that as `0%` is how a stopped machine reads as a flawless one.
   */
  failureRate: number | null;
  /** How many runs the rate is computed over, so the caller can say why it is absent. */
  runs24h: number;
  /** Failed runs in the window. Independent of the sample passed in `runs`. */
  errors24h: number;
  /** True when a banner should interrupt the operator rather than wait. */
  interrupt: boolean;
}

export { CAUSES as INCIDENT_SPECS };

/** The worker is considered alive if it checked in within this window. */
const HEARTBEAT_STALE_MS = 5 * 60_000;
/** Below this many runs, a failure rate is noise rather than a signal. */
const MIN_RUNS_FOR_RATE = 4;
/** A backlog this deep means work is arriving faster than it is cleared. */
const BACKLOG_ALARM = 50;

function iso(v: string | Date): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function assessAutomation(input: HealthInput): AutomationHealth {
  const now = input.now ?? new Date();
  const runs = input.runs ?? [];
  const failures = runs.filter((r) => {
    if (r.status !== "error") return false;
    const recoveredAt = input.recoveredThrough?.[classifyFailure(r.error)];
    return !recoveredAt || new Date(r.startedAt).getTime() > new Date(recoveredAt).getTime();
  });
  const successes = runs.filter((r) => r.status === "ok");
  const backlog = input.backlog == null ? null : Math.max(0, input.backlog);
  const affectedOpportunities = Math.max(0, input.affectedOpportunities ?? 0);

  const lastSuccessAt =
    successes
      .map((r) => iso(r.startedAt))
      .sort()
      .pop() ?? null;

  const errorCount = input.windowErrors ?? runs.filter((r) => r.status === "error").length;
  const runs24h = input.windowRuns ?? runs.length;
  const failureRate = runs24h >= MIN_RUNS_FOR_RATE ? errorCount / runs24h : null;

  // Group by cause rather than by agent. Five agents failing on one exhausted
  // credit balance is one problem with one fix, and showing it five times is
  // how a page full of red trains someone to stop reading it.
  const byCause = new Map<IncidentCause, Incident>();
  for (const run of failures) {
    const cause = classifyFailure(run.error);
    const at = iso(run.startedAt);
    const existing = byCause.get(cause);
    const workflow = run.label ?? run.agent;
    if (existing) {
      existing.failures += 1;
      if (!existing.affectedWorkflows.includes(workflow)) existing.affectedWorkflows.push(workflow);
      if (at < existing.firstSeen) existing.firstSeen = at;
      if (at > existing.lastSeen) existing.lastSeen = at;
      if (!existing.sample && run.error) existing.sample = run.error;
    } else {
      byCause.set(cause, {
        cause,
        spec: CAUSES[cause],
        failures: 1,
        affectedWorkflows: [workflow],
        firstSeen: at,
        lastSeen: at,
        sample: run.error ?? "",
      });
    }
  }

  // The queue being unreachable is a fact the worker reports about itself; it
  // does not need a failed run to prove it, and by definition there will not
  // be one, because no job can start.
  if (input.phase === "queue-unreachable" && !byCause.has("queue_unreachable")) {
    byCause.set("queue_unreachable", {
      cause: "queue_unreachable",
      spec: CAUSES.queue_unreachable,
      failures: 0,
      affectedWorkflows: [],
      firstSeen: now.toISOString(),
      lastSeen: now.toISOString(),
      sample: `worker phase: ${input.phase}`,
    });
  }

  for (const incident of byCause.values()) {
    incident.spec = causeSpec(incident.cause,
      failures.filter((run) => classifyFailure(run.error) === incident.cause).map((run) => run.error ?? ""));
  }

  // Admission refusals persist until relevant provider evidence changes.
  // Aging out of the 24-hour log, a recovered historical incident, or an
  // unrelated successful event cannot retire a currently blocked AI route.
  // Do not add these observations to the event count or failure percentage.
  for (const hold of input.providerHolds ?? []) {
    const message = `${hold.provider}: ${hold.reason}`;
    const cause = classifyFailure(message);
    const existing = byCause.get(cause);
    const route = `${hold.provider} (${hold.tier} AI work)`;
    if (existing) {
      existing.currentProviderHold = true;
      existing.heldRoutes ??= [];
      if (!existing.heldRoutes.includes(route)) existing.heldRoutes.push(route);
      existing.sample = [existing.sample, message].filter(Boolean).join("\n");
      existing.spec = { ...causeSpec(cause, [existing.sample]), blocking: true };
    } else {
      byCause.set(cause, {
        cause, spec: { ...causeSpec(cause, [message]), blocking: true }, failures: 0,
        affectedWorkflows: [], heldRoutes: [route], firstSeen: now.toISOString(), lastSeen: now.toISOString(),
        sample: message, currentProviderHold: true,
      });
    }
  }

  const incidents = [...byCause.values()].sort((a, b) => {
    if (a.spec.blocking !== b.spec.blocking) return a.spec.blocking ? -1 : 1;
    return b.failures - a.failures;
  });

  const blocking = incidents.filter((i) => i.spec.blocking);
  const beating =
    input.heartbeatAt != null && now.getTime() - new Date(input.heartbeatAt).getTime() < HEARTBEAT_STALE_MS;

  const base = {
    incidents,
    lastSuccessAt,
    backlog,
    affectedOpportunities,
    failureRate,
    runs24h,
    errors24h: errorCount,
  };

  // Order below is the order of precedence, and each step is a claim about
  // what the operator most needs to know.

  // A deliberate stop is not a fault, and saying so first stops the paused
  // state from being buried under the failures that pausing itself caused.
  if (input.paused || input.platformPaused) {
    return {
      ...base,
      state: "paused",
      headline: "Automation is paused",
      detail: input.platformPaused
        ? "Automation is paused for the whole platform. New automated work is waiting. A platform administrator can resume it from Platform Health."
        : "Someone turned automation off. Nothing runs, nothing is sent, and nothing is scored until it is turned back on.",
      interrupt: false,
    };
  }

  // Never set up is a setup step, not a failure. A new account seeing "blocked"
  // goes looking for something broken.
  if (input.configured === false) {
    return {
      ...base,
      state: "not_configured",
      headline: "Automation is not set up",
      detail:
        "Automation has not been connected yet, so nothing runs on its own. Finishing setup under Settings, Integrations starts it.",
      interrupt: false,
    };
  }

  if (blocking.length > 0) {
    const worst = blocking[0];
    return {
      ...base,
      state: "blocked",
      headline: blocking.length === 1 && worst.cause === "sam_auth"
        ? "Federal search is blocked" : "Automation is blocked",
      detail: `${worst.spec.title}. ${worst.spec.effect}`,
      interrupt: true,
    };
  }

  // A silent worker is blocked whether or not anything has failed: no failures
  // is what "nothing is running at all" looks like from the job log.
  if (input.heartbeatAt != null && !beating) {
    return {
      ...base,
      state: "blocked",
      headline: "Automation has stopped",
      detail:
        "The background worker has not checked in for over five minutes, so nothing is running. If this does not clear on its own, restart the deployment.",
      interrupt: true,
    };
  }

  if (input.heartbeatAt == null) {
    return {
      ...base,
      state: "blocked",
      headline: "Automation has not checked in",
      detail: "The background service has not reported that it is running. Automated work may be waiting. Open Automation Health to check the service and setup.",
      interrupt: true,
    };
  }

  if (beating && input.phase && input.phase !== "ready") {
    return {
      ...base,
      state: "degraded",
      headline: `Automation is starting up`,
      detail: "The background service is starting but is not ready to take work yet. Check Automation Health if this does not clear.",
      interrupt: false,
    };
  }

  if (incidents.length > 0 || errorCount > 0 || (backlog != null && backlog >= BACKLOG_ALARM)) {
    const worst = incidents[0];
    return {
      ...base,
      state: "degraded",
      headline: "Automation is degraded",
      detail: worst
        ? `${worst.spec.title}. ${worst.spec.effect}`
        : errorCount > 0
          ? `${errorCount} error${errorCount === 1 ? "" : "s"} recorded in the last 24 hours. Check the latest activity for recovery.`
          : `${backlog} jobs are waiting to run, which is more than usual. Work is still moving but is behind.`,
      interrupt: false,
    };
  }

  // Nothing has ever run and there is nothing to run: a quiet new account, not
  // a fault. Distinguished from "not running" so the sidebar does not accuse a
  // working install of being broken on its first afternoon.
  if (runs.length === 0) {
    return {
      ...base,
      state: "healthy",
      headline: "Running normally",
      detail: "Automation is connected and waiting. Nothing has been due to run yet.",
      interrupt: false,
    };
  }

  return {
    ...base,
    state: "healthy",
    headline: "Running normally",
    detail: lastSuccessAt
      ? "Automation is running and recent jobs have all succeeded."
      : "Automation is running.",
    interrupt: false,
  };
}

/**
 * How to print a failure rate so a handful of errors cannot read as none.
 *
 * `Math.round(0.0027 * 100)` is 0. Four failures in 1471 runs is not a
 * perfect record, and "0% of 1471" is the sentence that claimed it was.
 */
export function formatFailureRate(rate: number, runs: number): string {
  const pct = Math.round(rate * 100);
  if (rate > 0 && pct === 0) return `Under 1% of ${runs}`;
  return `${pct}% of ${runs}`;
}

/** The tone a status chip should carry, paired with the label, never alone. */
export function stateTone(state: AutomationState): "good" | "warn" | "bad" | "neutral" {
  switch (state) {
    case "healthy":
      return "good";
    case "degraded":
      return "warn";
    case "blocked":
      return "bad";
    default:
      return "neutral";
  }
}
