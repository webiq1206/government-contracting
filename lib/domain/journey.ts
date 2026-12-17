/**
 * The opportunity journey, one pure module that answers, for any opportunity:
 *   - which steps are done, which is active, which are still ahead
 *   - who the ball is with right now (system / you / subs / agency)
 *   - the single recommended next action, why it matters, and what happens after
 *   - whether the record looks stuck (no movement beyond the stage's norm)
 *
 * The NextStepBanner and the journey tracker on the opportunity page both
 * render from this, and the Today page reuses the waiting-on labels, so the
 * story the operator reads is identical everywhere. Pure functions only, no
 * DB, no I/O, fully unit-tested.
 */

import { recordIsClosed } from "./closed-work";
import { CALL_STAGE, STAGE_AFTER_CALLS, withoutCallStage } from "./call-step";

/** Who is expected to move the opportunity forward right now. */
export type Party = "system" | "you" | "subs" | "agency";

export const PARTY_LABEL: Record<Party, string> = {
  system: "Brost Co",
  you: "you",
  subs: "subcontractors",
  agency: "the agency",
};

/** The happy-path journey, in order. Terminal stages are handled separately. */
export const JOURNEY_STAGES = [
  "monitoring",
  "scoring",
  "analysis",
  "sub_research",
  "outreach",
  "call_queue",
  "quote_entry",
  "bid_building",
  "submitted",
] as const;

export type JourneyStage = (typeof JOURNEY_STAGES)[number];
export type JourneyCompletion = Partial<Record<JourneyStage, boolean>>;

export interface JourneyStep {
  stage: string;
  label: string;
  /** Who does the work while this step is active. */
  owner: Party;
  status: "done" | "current" | "unverified" | "upcoming";
  /** Saved position only; neither a running job nor permission to act. */
  recordedStage: boolean;
}

/** done = past tense for completed chips; current = present tense while active. */
const STEP_META: Record<
  (typeof JOURNEY_STAGES)[number],
  { done: string; current: string; pending: string; owner: Party }
> = {
  monitoring: { done: "Found", current: "Watching", pending: "Discovery", owner: "system" },
  scoring: { done: "Scored", current: "Scoring", pending: "Scoring", owner: "system" },
  analysis: { done: "Analyzed", current: "Analyzing", pending: "Analysis", owner: "system" },
  sub_research: { done: "Subs found", current: "Finding subs", pending: "Subcontractor coverage", owner: "system" },
  outreach: { done: "Subs contacted", current: "Contacting subs", pending: "Subcontractor contact", owner: "subs" },
  call_queue: { done: "Calls recorded", current: "Calls to make", pending: "Calls", owner: "you" },
  quote_entry: { done: "Quotes in", current: "Collecting quotes", pending: "Quotes", owner: "you" },
  bid_building: { done: "Bid built", current: "Building the bid", pending: "Bid", owner: "you" },
  submitted: { done: "Submitted", current: "Awaiting award", pending: "Submission", owner: "agency" },
};

/** Plain-English stage label for badges and lists (never raw snake_case). */
export const STAGE_LABEL: Record<string, string> = {
  monitoring: "Watching",
  scoring: "Being scored",
  analysis: "Being analyzed",
  sub_research: "Finding subs",
  outreach: "Contacting subs",
  call_queue: "Calls to make",
  quote_entry: "Collecting quotes",
  bid_building: "Building the bid",
  submitted: "Submitted",
  won: "Won",
  lost: "Lost",
  dismissed: "Passed",
  expired: "Expired",
  aborted: "Aborted",
  canceled: "Canceled",
  archived: "Archived",
};

export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return "Unknown";
  return STAGE_LABEL[stage] ?? stage.replace(/_/g, " ");
}

/**
 * Saved stage locates the record; only explicit evidence completes a step.
 * Terminal stages also need evidence and never imply the whole path ran.
 *
 * With calling turned off the call step is dropped from the path entirely: a
 * tracker that keeps showing "Calls to make" as a step promises work that will
 * never be created, and marks the journey as one step short forever.
 */
export function journeySteps(
  stage: string,
  opts: { callsEnabled?: boolean; completion?: JourneyCompletion } = {}
): JourneyStep[] {
  const callsEnabled = opts.callsEnabled !== false;
  const stages = withoutCallStage(JOURNEY_STAGES, callsEnabled);
  const stageIndex = new Map<string, number>(stages.map((s, i) => [s, i]));
  // A record still sitting on the call stage after calling was turned off is
  // read as being at the step that replaced it, so it is never marked current
  // on a step the tracker no longer draws.
  const at = !callsEnabled && stage === CALL_STAGE ? STAGE_AFTER_CALLS : stage;
  const idx = stageIndex.get(at) ?? -1;

  return stages.map((s, i) => {
    const status: JourneyStep["status"] =
      opts.completion?.[s] === true ? "done" : i === idx ? "current" :
        i < idx || idx < 0 ? "unverified" : "upcoming";
    return {
      stage: s,
      label: status === "done" ? STEP_META[s].done : STEP_META[s].pending,
      owner: STEP_META[s].owner,
      status,
      recordedStage: i === idx,
    };
  });
}

/**
 * Stage-level "who is the ball with", for compact chips (Today rows) where the
 * full StepInput isn't available. bid_building flips to the system while the
 * Bid Builder is still pricing (no bid yet).
 */
export function stageParty(stage: string, opts?: { hasBid?: boolean }): Party | null {
  if (stage === "won" || stage === "lost" || stage === "dismissed") return null;
  if (stage === "bid_building" && opts?.hasBid === false) return "system";
  const meta = STEP_META[stage as (typeof JOURNEY_STAGES)[number]];
  return meta ? meta.owner : null;
}

export function stageTip(stage: string | null | undefined): string {
  if (!stage) return "Pipeline stage is not set yet.";
  const owner = stageParty(stage);
  const label = stageLabel(stage);
  if (!owner) return `${label}. This opportunity is out of the active pipeline.`;
  return `${label}. Ball is with ${PARTY_LABEL[owner]} right now.`;
}

// ---------------------------------------------------------------------------
// Stall detection
// ---------------------------------------------------------------------------

/**
 * How long a stage may sit with no record activity before it "looks stuck",
 * in hours. Only stages where the SYSTEM owns the work get a threshold; the
 * human-owned and agency-owned stages are legitimately slow.
 */
export const STALL_HOURS: Partial<Record<string, number>> = {
  scoring: 2, // scoring runs within minutes of ingest
  analysis: 6, // the analyst reads attachments; give it headroom
  sub_research: 24, // finder + per-candidate verification
  outreach: 96, // 48h auto follow-up, then replies should exist
  bid_building: 2, // pricing runs the moment quotes are saved
};

/** Shared with stalled-pipeline-sweep so the banner and agent log agree. */
export const STALL_REASONING: Record<string, string> = {
  scoring:
    "Scoring never completed. The Scoring Engine may have errored or the Claude key may be missing; check its log and re-run it.",
  analysis:
    "The solicitation analysis never completed. Check the Solicitation Analyst's log and re-run it.",
  sub_research:
    "No subcontractor cleared verification for this opportunity. Needs operator attention (add subs or dismiss).",
  outreach:
    "No subcontractor replied after outreach + follow-up. Needs operator attention (call subs directly or dismiss).",
  bid_building:
    "Quotes were entered but the Bid Builder never priced the bid. Check its log and re-run it.",
};

/** True when an auto stage has seen no activity beyond its expected window. */
export function isStalled(stage: string, hoursSinceUpdate: number | null): boolean {
  if (hoursSinceUpdate == null) return false;
  const limit = STALL_HOURS[stage];
  return limit != null && hoursSinceUpdate > limit;
}

// ---------------------------------------------------------------------------
// The recommended next step
// ---------------------------------------------------------------------------

export interface StepInput {
  stage: string;
  /** Persisted lifecycle status; the last workflow stage may remain after closure. */
  status?: string | null;
  tier: string | null;
  humanActionRequired: boolean;
  /** @deprecated Prefer tradesWithQuotes. Kept for older call sites. */
  quoteCount: number;
  requiredTradeCount: number;
  /** Distinct required trades that already have a positive quote. */
  tradesWithQuotes?: number;
  /** Required trades still missing a quote. */
  tradeCoverageUncovered?: number;
  hasBid: boolean;
  bidSubmitted: boolean;
  outcome: string | null;
  pastPerfBlocked: boolean;
  /** Operator flipped the master pause switch (Agents page). */
  automationPaused?: boolean;
  /** Hours since the record last changed; feeds stall detection. */
  hoursSinceUpdate?: number | null;
  /** Deadline passed without submission; the record was auto-archived. */
  expired?: boolean;
  /** At least one positive quote is on file. */
  hasQuotes?: boolean;
  /** Outreach exists only as draft/failed sends (no real contact yet). */
  outreachDraftOnly?: boolean;
  /** Scoped contact receipts, when checked by the caller. A saved status is not proof. */
  recordedContactCount?: number;
  /** Newest unreviewed response on this opportunity, scoped to the current company. */
  pendingReplyId?: string | null;
  outreachAllowed?: boolean;
  /** Opportunity risk_flags (for stalled_* and similar). */
  riskFlags?: string[] | null;
  /**
   * Whether this account's pipeline includes phone calls (Settings →
   * Automation Rules → Calls). Undefined means yes, so every existing call
   * site keeps its current copy.
   */
  callsEnabled?: boolean;
  /** Current pairings only; removed or declined choices are not active work. */
  hasActiveSubs?: boolean;
  /** Active historical links excluded by the tenant-safe roster read. */
  unavailableSubLinks?: number;
  /** Count from the scoped, workable call queue. Missing means not checked. */
  pendingCallCount?: number;
  /**
   * When known, call-queue links narrow to this opportunity's calls. Sending
   * an operator who asked to price one bid into the entire queue makes them
   * pick their own job out of a list, which is the work the step was meant
   * to remove.
   */
  opportunityId?: string;
}

export function hasActiveSubcontractors(subs: readonly {
  removed_at?: unknown;
  outreach_state?: string | null;
}[]): boolean | undefined {
  if (subs.some(isActiveSubcontractor)) return true;
  // The detail and preview reads stop at 300 rows. Historical rows can fill
  // that window, so absence there cannot establish an empty current roster.
  return subs.length < 300 ? false : undefined;
}

export function isActiveSubcontractor(sub: { removed_at?: unknown; outreach_state?: string | null }): boolean {
  return sub.removed_at == null && !["declined", "not_a_fit", "unavailable"].includes(sub.outreach_state ?? "");
}

/** The Call Queue, scoped to one bid when we know which bid asked. */
function callQueueHref(s: { opportunityId?: string }): string {
  return s.opportunityId
    ? `/call-queue?opportunity=${encodeURIComponent(s.opportunityId)}`
    : "/call-queue";
}

export interface NextStep {
  title: string;
  /** Review existing evidence; the saved stage must not turn this into an action form. */
  navigationOnly?: boolean;
  /** A closed record is saved history, not work waiting on automation. */
  closedLabel?: string;
  why: string;
  /** What the platform does the moment this step is completed. */
  after?: string;
  cta: string;
  href?: string;
  anchor?: string;
  tone: "action" | "warn" | "info";
  /** When set, the banner renders the matching decision buttons inline. */
  decision?: "triage" | "outcome";
  /** Who the ball is with right now. */
  waitingOn: Party;
}

/**
 * True when the next step includes a concrete operator action: decision
 * buttons, a route, or an in-page anchor. Every opportunity should expose one.
 */
export function stepHasAction(step: NextStep): boolean {
  return Boolean(step.decision || (step.cta && (step.href || step.anchor)));
}

export function deriveStep(s: StepInput): NextStep {
  if (s.stage === "won")
    return {
      title: "Nothing, this one is won",
      closedLabel: "Won",
      why: "The contract record was created. Track milestones and compliance from the Contracts page.",
      after: "Contracts holds milestones, compliance items, and payment tracking for this win.",
      cta: "View contracts",
      href: "/contracts",
      tone: "info",
      waitingOn: "system",
    };
  if (s.stage === "lost")
    return {
      title: "This bid was marked lost",
      closedLabel: "Lost",
      why: "The outcome is recorded. History, documents, and communications stay here for reference.",
      after: "Use Today or Opportunities to pick up the next open opportunity.",
      cta: "Back to Today",
      href: "/today",
      tone: "info",
      waitingOn: "system",
    };
  if (s.stage === "dismissed")
    return {
      title: "This opportunity was dismissed",
      closedLabel: "Passed",
      why: "It is archived, not deleted. You can restore it from the activity history if you change your mind.",
      after: "Use Today or Opportunities to pick up the next open opportunity.",
      cta: "Back to Today",
      href: "/today",
      tone: "info",
      waitingOn: "system",
    };

  if (s.expired)
    return {
      title: "Nothing, this one expired",
      closedLabel: "Expired",
      why: "The submission deadline passed before a bid went out, so the record was archived automatically. All documents, communications, and history are preserved here for reference.",
      after: "Nothing further happens; archived records are kept per your retention settings.",
      cta: "Browse opportunities",
      href: "/pipeline",
      tone: "info",
      waitingOn: "system",
    };

  if (recordIsClosed({ status: s.status })) {
    const archived = s.status?.toLowerCase() === "archived";
    return {
      title: archived ? "Nothing, this record is archived" : "This record is closed",
      closedLabel: archived ? "Archived" : "Closed",
      why: "This record is no longer active. Its saved workflow stage, documents, and communications remain available for reference.",
      after: "No further bid work is expected on this closed record.",
      cta: "Browse opportunities",
      href: "/pipeline",
      tone: "info",
      waitingOn: "system",
    };
  }

  if (s.pastPerfBlocked)
    return {
      title: "Decide whether to pursue this as an exception",
      why: "The agency requires past performance from your company itself, which you can't show yet. Automation stopped so you can make the call: pursue anyway or dismiss.",
      after: "Pursue restarts the automatic pipeline from analysis; dismiss archives the record.",
      cta: "Pursue or pass",
      anchor: "#attachments",
      tone: "warn",
      decision: "triage",
      waitingOn: "you",
    };

  if (s.tier === "review" && s.humanActionRequired)
    return {
      title: "Decide: pursue or pass",
      why: "This scored in the borderline band and needs your decision. Review timing and expiry behavior follow your saved automation rules.",
      after: "Pursue starts the next eligible analysis steps. Missing documents, connections or spending allowance can hold work; check the record for its next action.",
      cta: "Read the brief",
      anchor: "#attachments",
      tone: "action",
      decision: "triage",
      waitingOn: "you",
    };

  // A fresh notice refresh is not evidence that its held analysis is running.
  // Keep the recorded human/completeness gate ahead of stage-based progress copy.
  if (s.stage === "analysis" && (s.humanActionRequired ||
    (s.riskFlags ?? []).some((flag) => [
      "awaiting_document_analysis", "incomplete_solicitation", "missing_attachments",
    ].includes(flag)))) {
    return {
      title: "Review the analysis blockers",
      why: "This record has an unresolved review flag or incomplete analysis. Check the missing information and source documents; the saved stage does not confirm that an analyst is running.",
      after: "Resolve the recorded gaps, then check the latest analysis status before continuing to subcontractor research.",
      cta: "Review source documents",
      anchor: "#attachments",
      tone: "warn",
      waitingOn: "you",
    };
  }

  if (s.hasActiveSubs === false && (s.unavailableSubLinks ?? 0) > 0 &&
    !s.hasQuotes && s.quoteCount === 0 && !s.hasBid &&
    ["sub_research", "outreach", "call_queue", "quote_entry"].includes(s.stage)) {
    return {
      title: "Review historical subcontractor links",
      navigationOnly: true,
      why: `${s.unavailableSubLinks} saved link${s.unavailableSubLinks === 1 ? " is" : "s are"} unavailable to this organization. No available subcontractor roster is confirmed for outreach or calls.`,
      after: "An administrator must review record ownership before these links can be used. Source and qualification checks still apply.",
      cta: "Review subcontractor links",
      anchor: "#subs",
      tone: "warn",
      waitingOn: "you",
    };
  }
  const sourcing = ["sub_research", "outreach", "call_queue", "quote_entry"].includes(s.stage);
  if (sourcing && s.pendingReplyId) {
    return {
      title: "Review the subcontractor’s reply",
      why: "The response needs a decision before BrostCo can use it for this bid.",
      after: s.riskFlags?.includes("outreach_incomplete")
        ? "Outreach also needs review. Check the source requirements and held messages before following up."
        : "Confirm the sender and scope before recording a price or a decline.",
      cta: "Review reply", href: `/workbench?i=${encodeURIComponent("reply:" + s.pendingReplyId)}`,
      tone: "action", waitingOn: "you", navigationOnly: true,
    };
  }
  if (sourcing && s.outreachAllowed === false && !s.hasBid && !s.hasQuotes) {
    return {
      title: "Review the pricing plan",
      why: "Subcontractor outreach is off for this work. Check who is performing each trade and enter the relevant costs.",
      cta: "Review trade coverage", anchor: "#coverage", navigationOnly: true,
      tone: "action", waitingOn: "you",
    };
  }
  if (sourcing && s.riskFlags?.includes("outreach_incomplete") && !s.hasBid) {
    return {
      title: "Check incomplete outreach",
      why: "Outreach was flagged for review. Check which requirements apply to each trade and whether any messages are still on hold.",
      after: "Verify the latest message history before retrying. A scheduled follow-up can still be held.",
      cta: "Review requirements", navigationOnly: true,
      ...(s.opportunityId ? { href: `/opportunity/${s.opportunityId}/requirements` } : { anchor: "#coverage" }),
      tone: "warn", waitingOn: "you",
    };
  }
  if (s.stage === "outreach" && !s.outreachDraftOnly && s.recordedContactCount === 0 &&
    !s.hasQuotes && s.quoteCount === 0 && !s.hasBid && !(s.pendingCallCount && s.pendingCallCount > 0)) {
    return {
      title: "Review outreach before waiting for replies",
      why: "No contact receipt is recorded for the available subcontractors. The saved outreach stage does not confirm that messages were sent or received.",
      after: "Check source and qualification requirements, contact details, and recorded communications before continuing outreach.",
      cta: "Review trade coverage", anchor: "#coverage", navigationOnly: true,
      tone: "warn", waitingOn: "you",
    };
  }
  const step = deriveStageStep(s);

  // Truth-in-advertising overrides: "Brost Co is working on it" copy is a
  // lie when the operator paused automation or the stage has visibly stalled.
  // "Waiting on subs" is as much a claim about running automation as "Brost Co
  // is working on it": with the master switch off nothing polls for their
  // replies, so an email-only record parked at quote entry must say so too.
  if (step.waitingOn === "system" || step.waitingOn === "subs") {
    if (s.automationPaused)
      return {
        title: "Paused, this will not move until you resume automation",
        why: `Normally: ${lcFirst(step.why)} But the automation master switch is off, so no scheduled work is running.`,
        after: "Resuming restarts the schedule; this record picks up exactly where it left off.",
        cta: "Resume automation",
        href: "/agents",
        tone: "warn",
        waitingOn: "you",
      };
    const stalledFlag = (s.riskFlags ?? []).find((f) => f.startsWith("stalled_"));
    if (stalledFlag || isStalled(s.stage, s.hoursSinceUpdate ?? null))
      return {
        title: "This looks stuck, check the automation log",
        why:
          STALL_REASONING[s.stage] ??
          (STALL_HOURS[s.stage] != null
            ? `No activity for over ${STALL_HOURS[s.stage]} hours in a stage that normally completes sooner. The responsible agent may have hit an error or a missing API key.`
            : // A stalled_* flag can outlive the stage that earned it, and not
              // every stage has an expected window to quote back.
              "No activity for longer than this stage normally takes. The responsible agent may have hit an error or a missing API key."),
        after: "The log shows the last run and its reasoning; Run now retries the agent immediately.",
        cta: "Open automation log",
        href: `/agents${STAGE_AGENT[s.stage] ? `?agent=${STAGE_AGENT[s.stage]}` : ""}`,
        tone: "warn",
        waitingOn: "you",
      };
  }

  return step;
}

/** Which agent is responsible for moving each auto stage (for log deep links). */
export const STAGE_AGENT: Partial<Record<string, string>> = {
  monitoring: "opportunity-monitor",
  scoring: "scoring-engine",
  analysis: "solicitation-analyst",
  sub_research: "sub-finder",
  outreach: "outreach",
  bid_building: "bid-builder",
};

function deriveStageStep(s: StepInput): NextStep {
  switch (s.stage) {
    case "monitoring":
      return {
        title: "No action required. Brost Co is preparing this opportunity",
        why: "The notice was just imported. Scoring against your company profile starts next.",
        after: "High scores start analysis automatically; borderline ones come back to you for a decision.",
        cta: "View brief",
        anchor: "#brief",
        tone: "info",
        waitingOn: "system",
      };
    case "scoring":
      return {
        title: "No action required. Brost Co is scoring this opportunity",
        why: "Brost Co is scoring this against your company profile. It becomes actionable within a few minutes.",
        after: "High scores start analysis automatically; borderline ones come back to you for a decision.",
        cta: "View brief",
        anchor: "#brief",
        tone: "info",
        waitingOn: "system",
      };
    case "analysis":
      return {
        title: "No action required. Brost Co is writing the plain-English brief",
        why: "The analyst is reading the solicitation and attachments. When it is done, sub research starts automatically.",
        after: "Sub research finds and verifies local subs for each required trade, then emails them.",
        cta: "View brief",
        anchor: "#brief",
        tone: "info",
        waitingOn: "system",
      };
    case "sub_research":
      if (
        s.outreachDraftOnly ||
        (s.riskFlags ?? []).includes("outreach_send_failed")
      ) {
        return {
          title: "Outreach could not send. Fix email setup or re-run outreach",
          why: "Sub research found candidates, but messages stayed as drafts because email transport is missing or the send failed.",
          after: "Once email works and outreach re-runs, Brost Co contacts subs and schedules follow-ups.",
          cta: "Review integrations",
          href: "/settings/integrations",
          tone: "warn",
          waitingOn: "you",
        };
      }
      return {
        title: "No action required. Brost Co is finding subcontractors",
        why: "BrostCo checks potential subcontractors against the required trades and service area. Sending depends on your settings and the checks for each contact.",
        after:
          s.callsEnabled === false
            ? "Check the Inbox for replies and prices that need review."
            : "Review contact activity and any prepared calls before following up.",
        cta: "View trade coverage",
        anchor: "#coverage",
        tone: "info",
        waitingOn: "system",
      };
    case "outreach":
      if (s.outreachDraftOnly) {
        return {
          title: "Outreach could not send. Fix email setup or re-run outreach",
          why: "Messages are stored as drafts because email transport is missing or the send failed. Subs have not been contacted yet.",
          after: "Check for existing sends before retrying. Follow-ups depend on your rules and the status of each request.",
          cta: "Review integrations",
          href: "/settings/integrations",
          tone: "warn",
          waitingOn: "you",
        };
      }
      if (s.hasQuotes) {
        return {
          title: "Confirm quotes and finish remaining pricing",
          why: "At least one quote is already on file. Finish required trades so Bid Builder can price the package.",
          after: "When required trades are priced, Brost Co refreshes the bid package for your review.",
          cta: "Open required pricing",
          anchor: "#coverage",
          tone: "action",
          waitingOn: "you",
        };
      }
      if (s.callsEnabled === false) {
        return {
          title: "Nothing to do, waiting on subcontractor replies",
          why: "Calling is turned off. Check the Inbox for sent requests and any replies that need review.",
          after: "Verify returned prices and missing scope before building the bid.",
          cta: "View trade coverage",
          anchor: "#coverage",
          tone: "info",
          waitingOn: "subs",
        };
      }
      return {
        title: "Wait for replies (or call ahead)",
        why: "Check the Inbox for sent requests, holds and replies. Follow-ups depend on your rules and the status of each request.",
        after: "Use the Call Queue for prepared calls and record any pricing you confirm.",
        cta: "Open Call Queue",
        href: callQueueHref(s),
        tone: "info",
        waitingOn: "subs",
      };
    case "call_queue":
      if (s.hasQuotes && (s.tradeCoverageUncovered ?? 0) === 0 && s.requiredTradeCount > 0) {
        return {
          title: "Quotes are in. Finish and review the bid package",
          why: "Required trades have pricing. Move to the package checklist and clear any remaining items before submit.",
          after: "Submitting starts outcome tracking; Brost Co reminds you when the agency announces.",
          cta: "Go to submission",
          anchor: "#submission",
          tone: "action",
          waitingOn: "you",
        };
      }
      if (s.hasQuotes) {
        return {
          title: "Enter remaining quotes, then finish the package",
          why: "Some pricing is already on file. Complete required trades from Coverage or Quote Entry.",
          after: "When all required trades are priced, Bid Builder refreshes the package for review.",
          cta: "Open required pricing",
          anchor: "#coverage",
          tone: "action",
          waitingOn: "you",
        };
      }
      if (s.hasActiveSubs === false) {
        return {
          title: "Find subcontractors before requesting prices",
          why: "No active subcontractors are linked to this opportunity. Review the required trades and research blockers before starting outreach or calls.",
          after: "Confirm suitable subcontractors and their contact details before requesting a quote.",
          cta: "Review trade coverage",
          anchor: "#coverage",
          tone: "warn",
          waitingOn: "you",
        };
      }
      if (s.callsEnabled === false) {
        // Left over from before calling was turned off. Never ask for the call.
        return {
          title: "Nothing to do, waiting on subcontractor replies",
          why: "Calling is turned off for this account, so this record no longer waits on a phone call. Their emailed prices are read and saved automatically.",
          after: "When every required trade is priced, Bid Builder assembles the package for your review.",
          cta: "View trade coverage",
          anchor: "#coverage",
          tone: "info",
          waitingOn: "subs",
        };
      }
      if (typeof s.pendingCallCount === "number" && s.pendingCallCount > 0) {
        return {
          title: "Review the pending calls",
          why: "This opportunity has pending call cards. Check each contact and the current scope in the call workspace before calling.",
          after: "Record the subcontractor's actual answers and quote in the call workspace.",
          cta: "Review pending calls",
          href: callQueueHref(s),
          tone: "action",
          waitingOn: "you",
        };
      }
      return {
        title: "Review subcontractor calls and contact details",
        why: s.pendingCallCount === 0
          ? "No workable call cards are recorded for this opportunity. Review trade coverage and contact details before preparing calls."
          : "Call readiness has not been established here. Review the current subcontractors and their contact details before preparing calls.",
        after: "A saved call stage alone does not establish that a subcontractor is ready to call.",
        cta: "Review trade coverage",
        anchor: "#coverage",
        tone: "warn",
        waitingOn: "you",
      };
    case "quote_entry": {
      const tradesQuoted = s.tradesWithQuotes ?? s.quoteCount;
      const missing = Math.max(
        0,
        s.tradeCoverageUncovered ??
          (s.requiredTradeCount > 0 ? s.requiredTradeCount - tradesQuoted : 0)
      );
      if (s.hasBid && !s.bidSubmitted && missing === 0)
        return {
          title: "Finish and submit the package",
          why: "The bid is priced and the submission package is assembled. Clear any remaining items (signatures, provided documents), then submit.",
          after: "Submitting starts outcome tracking; the platform reminds you when the agency announces.",
          cta: "Go to submission",
          anchor: "#submission",
          tone: "action",
          waitingOn: "you",
        };
      if (s.hasBid && missing > 0) {
        return {
          title: `Obtain pricing for ${missing} remaining trade${missing === 1 ? "" : "s"}`,
          why: "A bid draft exists, but submission stays locked until every required trade has a quote.",
          after: "When all trades are priced, Bid Builder refreshes the package for final review.",
          cta: "Open required pricing",
          anchor: "#coverage",
          tone: "action",
          waitingOn: "you",
        };
      }
      // Email-only accounts arrive here the moment outreach sends, before any
      // sub has had a chance to answer. Asking them to type in quotes nobody
      // has sent yet would be the manual interruption the setting removes.
      if (s.callsEnabled === false && tradesQuoted === 0 && !s.hasBid) {
        return {
          title: "Nothing to do, waiting on subcontractor replies",
          why: "Check sent and held messages in the Inbox. Confirm any returned prices or enter a quote manually.",
          after: "When every required trade is priced, Bid Builder assembles the package for your review.",
          cta: "Open quotes",
          anchor: "#quotes",
          tone: "info",
          waitingOn: "subs",
        };
      }
      return {
        title:
          missing > 0 && s.requiredTradeCount > 0
            ? `Enter the remaining quote${missing === 1 ? "" : "s"} (${tradesQuoted} of ${s.requiredTradeCount} trades quoted)`
            : "Enter subcontractor quotes",
        why: "Type each sub's price into Quote Entry. The bid is priced automatically when quotes are saved.",
        after: "The Bid Builder assembles the full package (pricing, narrative, QA checklist) for your review.",
        cta: "Open quotes",
        anchor: "#quotes",
        tone: "action",
        waitingOn: "you",
      };
    }
    case "bid_building":
      if (s.hasBid && (s.tradeCoverageUncovered ?? 0) > 0) {
        return {
          title: "Finish required trade pricing before submit",
          why: "The package cannot be submitted while required trades are still missing quotes.",
          after: "Once every trade is priced, clear remaining compliance items and submit.",
          cta: "Open required pricing",
          anchor: "#coverage",
          tone: "action",
          waitingOn: "you",
        };
      }
      return s.hasBid
        ? {
            title: "Review the package and submit",
            why: "The bid is priced and the submission package is assembled with a compliance checklist. Clear any remaining required items, then submit.",
            after: "Submitting starts outcome tracking; the platform reminds you when the agency announces.",
            cta: "Go to submission",
            anchor: "#submission",
            tone: "action",
            waitingOn: "you",
          }
        : {
            title: "Nothing yet, pricing the bid",
            why: "The Bid Builder is aggregating quotes and pricing to your target margin. Refresh in a minute.",
            after: "You'll review the finished package and submit it.",
            cta: "View pricing",
            anchor: "#quotes",
            tone: "info",
            waitingOn: "system",
          };
    case "submitted":
      return {
        title: "Record the result when the agency announces",
        why: "A win sets up the contract automatically; a loss teaches the scoring system.",
        after: "Won creates the contract record with milestones; lost feeds the weekly Learning Loop.",
        cta: "Review package",
        anchor: "#submission",
        tone: "action",
        decision: "outcome",
        waitingOn: "agency",
      };
    default:
      return {
        title: "Review this opportunity",
        why: "Open the brief and decide the next move from the workspace below.",
        after: "Each stage surfaces a single recommended action at the top of this page.",
        cta: "View brief",
        anchor: "#brief",
        tone: "info",
        waitingOn: "you",
      };
  }
}

function lcFirst(s: string): string {
  return s.length ? s[0].toLowerCase() + s.slice(1) : s;
}
