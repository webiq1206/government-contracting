import { currentInitialOutreachBody } from "../domain/initial-outreach-template";
/**
 * OUTREACH, triggered when a sub clears verification.
 * Renders the active outreach template (Template 1) with the opportunity, sub,
 * and profile context, sends it from the real Gmail account with open/click
 * tracking, records the communication with a follow-up timestamp, and moves
 * the opportunity into the outreach stage. If Gmail is not connected, the email
 * is still stored as a draft and flagged for a human to send. The worker's
 * scheduler handles the follow-up by scanning communications.follow_up_at;
 * reply handling is done by the reply-poller (which enqueues Call Prep).
 *
 * When the account has turned calling off, the send is identical and no call
 * card is queued: the opportunity advances straight to collecting quotes,
 * since a sent email is the whole of the work at this step.
 */
import { randomUUID } from "node:crypto";
import { outreachAllowed } from "../domain/work-mode";
import { runWithOrg } from "../tenant-context";
import { query, queryOne } from "../db";
import { getProfileJson } from "../ai/companyProfile";
import { logAgent } from "../logger";
import { areCallsEnabled, getWorkExecution } from "../app-settings";
import { advancePastCallStep } from "../domain/advance-stage";
import { sendOutreachEmail } from "../integrations/email-transport";
import { isOutreachWindowHold } from "../domain/outreach-send-window";
import { scrubGovtContacts, rewriteSamUrls } from "../integrations/scrub-contacts";
import { gatherTradeAttachments } from "../opportunity-attachments";
import {
  assessAttachmentPackage,
  describePackageProblems,
} from "../domain/attachment-package";
import { isCallable, isEmailable } from "../domain/sub-contactability";
import { buildOutreachSections } from "../domain/outreach-sections";
import {
  resolveOutreachVars,
  varSpec,
  OUTREACH_VAR_SAMPLES,
} from "../domain/outreach-vars";
import {
  validateOutboundEmail,
  describeProblems,
} from "../domain/outreach-validation";
import {
  renderOutreachBrief,
  scrubInternalFailureCopy,
  lineLooksLikeInternalFailure,
} from "../domain/outreach-email";
import { renderTemplate, plainToHtml } from "../domain/template-render";
import type { AgentDefinition } from "./types";
import type { AgentResult, Opportunity, Subcontractor } from "../types";

function stripHtmlText(html: string): string {
  return html.replace(/<[^>]+>/g, "").trim();
}

/** Stop a quote request that would exceed the account cap. A slot is claimed before the send. */
async function holdOutboundRfq(input: {
  orgId: string;
  opportunityId: string;
  subcontractorId: string;
  trade: string;
  companyName: string;
  payload: Record<string, unknown>;
}): Promise<AgentResult | { claimId: string }> {
  const { getAutomationRules } = await import("../app-settings");
  const { normalizeRules } = await import("../domain/intake");
  const { decideRfqVolume } = await import("../domain/rfq-volume");
  const { reserveRfqSendSlot } = await import("../domain/rfq-reservation");
  const rules = normalizeRules(await getAutomationRules());
  const paused = decideRfqVolume({
    outboundEnabled: rules.rfq_outbound_enabled,
    dailyCap: rules.rfq_daily_cap,
    perTradeCap: rules.rfq_subs_per_trade,
    sentToday: 0,
    sentForTrade: 0,
  });
  if (!paused.send) {
    return holdRfq(input, rules.rfq_daily_cap, rules.rfq_subs_per_trade, paused);
  }
  const slot = await reserveRfqSendSlot({
    orgId: input.orgId,
    opportunityId: input.opportunityId,
    subcontractorId: input.subcontractorId,
    trade: input.trade,
    dailyCap: rules.rfq_daily_cap,
    perTradeCap: rules.rfq_subs_per_trade,
  });
  if (slot.ok) return { claimId: slot.claimId };
  if (slot.reason === "pace") {
    // Not a hold: this request simply waits its turn, with a little jitter so
    // queued requests do not leave on an exact clock.
    const wait = slot.waitSeconds + Math.floor(Math.random() * 60);
    return {
      ok: true,
      summary: `Spaced out the quote request to ${input.companyName}: it goes in about ${Math.ceil(wait / 60)} minute(s), after the previous one.`,
      enqueued: [{
        agent: "outreach",
        payload: input.payload,
        opts: {
          startAfterSeconds: wait,
          singletonKey: `rfq-paced:${input.opportunityId}:${input.subcontractorId}:${input.trade}:${Math.floor(Date.now() / 60_000)}`,
          singletonSeconds: 120,
        },
      }],
    };
  }
  const decision = decideRfqVolume({
    outboundEnabled: true,
    dailyCap: rules.rfq_daily_cap,
    perTradeCap: rules.rfq_subs_per_trade,
    sentToday: slot.reason === "daily_cap" ? rules.rfq_daily_cap : 0,
    sentForTrade: slot.reason === "trade_cap" ? rules.rfq_subs_per_trade : 0,
  });
  return holdRfq(input, rules.rfq_daily_cap, rules.rfq_subs_per_trade, decision);
}

async function holdRfq(
  input: {
    orgId: string;
    opportunityId: string;
    subcontractorId: string;
    trade: string;
    companyName: string;
    payload: Record<string, unknown>;
  },
  dailyCap: number,
  perTradeCap: number,
  decision: { reason: "kill_switch" | "daily_cap" | "trade_cap" | null; resumeAfterSeconds: number | null }
): Promise<AgentResult> {
  await query(
    `update opportunities set human_action_required = true where id = $1 and org_id = $2`,
    [input.opportunityId, input.orgId]
  );
  const why = decision.reason === "kill_switch"
    ? "Outbound quote requests are paused for this account."
    : decision.reason === "daily_cap"
      ? `This account already sent ${dailyCap} quote requests today.`
      : `This trade already has ${perTradeCap} quote requests on this opportunity.`;
  await logAgent({
    agent: "outreach",
    action: "rfq-held",
    level: "warn",
    status: "skipped",
    opportunityId: input.opportunityId,
    subcontractorId: input.subcontractorId,
    message: `Held the quote request to ${input.companyName}. ${why}`,
  });
  return {
    ok: false,
    permanent: true,
    retryable: false,
    humanActionRequired: true,
    summary: `Held the quote request to ${input.companyName}. ${why}`,
    ...(decision.resumeAfterSeconds != null
      ? {
          enqueued: [{
            agent: "outreach",
            payload: input.payload,
            opts: {
              startAfterSeconds: decision.resumeAfterSeconds,
              singletonKey: `rfq-next-day:${input.opportunityId}:${input.subcontractorId}:${input.trade}`,
              singletonSeconds: 86_400,
            },
          }],
        }
      : {}),
  };
}

export const outreach: AgentDefinition = {
  name: "outreach",
  label: "Outreach",
  description:
    "Renders + sends the Template 1 outreach email to a verified sub (with tracking), records the communication, and schedules a follow-up per the automation rules.",
  worksWithoutClaude: true, // templated send; no Claude needed
  async handler(ctx): Promise<AgentResult> {
    const opportunityId = ctx.payload.opportunityId as string;
    const subcontractorId = ctx.payload.subcontractorId as string;
    let trade = (ctx.payload.trade as string | undefined) ?? "";
    if (!opportunityId || !subcontractorId)
      return { ok: false, summary: "missing opportunityId or subcontractorId in payload" };

    // Derive the owning account from both records. A queue payload identifies
    // records, not a tenant, and an ambient context alone is not proof that
    // the opportunity and subcontractor belong together.
    const { tryResolveTenantOrgId } = await import("../tenant");
    const owner = await queryOne<{ org_id: string }>(
      `select o.org_id
         from opportunities o
         join subcontractors s on s.id = $2 and s.org_id = o.org_id
        where o.id = $1`,
      [opportunityId, subcontractorId]
    );
    if (!owner) {
      return {
        ok: false,
        summary:
          "Outreach was held because the opportunity and subcontractor do not belong to the same account. Nothing was sent.",
      };
    }
    const orgId = owner.org_id;
    const ambientOrgId = await tryResolveTenantOrgId();
    if (ambientOrgId && ambientOrgId !== orgId) {
      return {
        ok: false,
        summary: "Outreach was held because the queued account does not own these records. Nothing was sent.",
      };
    }

    // All dependent settings, credentials, storage and activity records must
    // use the owner just verified, including direct workflow invocations.
    return runWithOrg(orgId, async () => {
    const sub = await queryOne<Subcontractor>(
      `select * from subcontractors where id = $1 and org_id = $2`,
      [subcontractorId, orgId]
    );
    if (!sub) return { ok: false, summary: `subcontractor ${subcontractorId} not found` };

    /*
     * Jobs are queued against a pairing, and that pairing can be removed while
     * the job is waiting. Treat removal as cancellation before doing any
     * packet work, and before falling back to a phone call. A deleted choice
     * must not remain an active automation instruction.
     */
    const activePairs = await query<{ trade: string | null }>(
      `select distinct os.trade from opportunity_subs os
        join opportunities o on o.id = os.opportunity_id and o.org_id = $4
        where os.opportunity_id = $1 and os.subcontractor_id = $2
          and os.removed_at is null
          and ($3::text = '' or coalesce(os.trade, '') = $3)`,
      [opportunityId, subcontractorId, trade, orgId]
    );
    if (activePairs.length === 0) {
      await logAgent({
        agent: "outreach",
        action: "skip-removed-pairing",
        level: "info",
        status: "skipped",
        opportunityId,
        subcontractorId,
        message: `Skipped queued outreach to ${sub.company_name}: this subcontractor is no longer active on that trade.`,
      });
      return {
        ok: true,
        summary: `Skipped ${sub.company_name}: the opportunity pairing was removed before outreach ran.`,
      };
    }
    if (activePairs.length > 1) {
      await logAgent({
        agent: "outreach",
        action: "skip-ambiguous-trade",
        level: "error",
        status: "error",
        opportunityId,
        subcontractorId,
        message:
          "Outreach was held because this subcontractor is active for several trades and the queued job did not identify one. Nothing was sent. Choose the trade and retry outreach.",
      });
      return {
        ok: false,
        summary: `Held outreach to ${sub.company_name}: choose which trade this email covers, then retry.`,
        humanActionRequired: true,
      };
    }
    const activePair = activePairs[0]!;
    if (!trade) trade = activePair.trade ?? "";
    // A queued job must honor a reply received while it waited, before packet work or phone fallback.
    const {replySendBlock} = await import("../outreach-eligibility");
    try {
      const block = await replySendBlock({orgId,opportunityId,subcontractorId,trade,
        to:sub.email ?? "",subject:"",html:""},orgId,{receiptRecoveryOnly:true});
      if (block) return {ok:true,summary:`Outreach held: ${block}`,data:{sent:false}};
    } catch {
      return {ok:false,retryable:false,summary:"Current contact and reply eligibility could not be verified. Nothing was sent."};
    }


    /*
     * A record put aside, or folded into another, does not get email.
     *
     * The tombstone case is the one that matters: after a merge its history
     * lives on the surviving record, so this row reads as a firm nobody has
     * ever contacted, and it is exactly the record an automated chase would
     * pick. The address on it may also be the one somebody merged away.
     */
    if ((sub as { archived_at?: Date | null }).archived_at) {
      return {
        ok: true,
        summary: `Skipped ${sub.company_name}: that record has been put aside or folded into another.`,
      };
    }

    const callsEnabled = await areCallsEnabled();

    // Recover accepted delivery before rebuilding mutable copy or attachments.
    // A receipt is not proof that the workflow updates after the send finished.
    const priorSend = await queryOne<{ id: string; delivery_state: string; accepted_at: string;
      quote_due_at: string | null; gmail_message_id: string | null }>(
      `select id, delivery_state, coalesce(provider_accepted_at,created_at) as accepted_at,
              meta->>'quote_due_at' as quote_due_at, gmail_message_id
         from communications where org_id = $4 and opportunity_id = $1 and subcontractor_id = $2
          and channel='email' and direction='outbound'
          and ((provider is not null and delivery_state in ('sent','delivered','bounced','deferred'))
            or delivery_state in ('queued','attempting','unknown'))
          and coalesce(meta->>'trade','')=$3
          and coalesce(meta->>'kind','') not in ('decline_thank_you','final_nudge','clarification','compliance-chase')
         order by created_at limit 1`,[opportunityId,subcontractorId,trade,orgId]);
    if (priorSend) {
      // An earlier send whose outcome was never written. The hold sweep
      // settles it against the mailbox's Sent folder once its 15 minute lease
      // ends; until then nothing may be sent to this firm about this bid. A
      // short wait, not a failure: no cap counts it and nobody is paged.
      if (["queued","attempting","unknown"].includes(priorSend.delivery_state))
        return {ok:false,retryable:false,transientHold:true,
          summary:"A prior email to this firm is still inside its send lease because its outcome was not recorded. Nothing was sent. The hold sweep settles it against Gmail Sent and the next outreach run continues."};
      const { pursuitStatus } = await import("../pursuit-guard");
      const pursuit = await pursuitStatus(opportunityId);
      if (!pursuit.mayAct) return {ok:false,retryable:pursuit.retryable,
        summary:pursuit.reason ?? "This pursuit is stopped; the saved receipt was preserved."};
      await query(`update opportunity_subs set
        outreach_state=case when outreach_state in ('pending','draft','send_failed','email_unverified','no_email') then 'sent' else outreach_state end,
        quote_due_at=coalesce(quote_due_at,$5::timestamptz)
        where opportunity_id=$1 and subcontractor_id=$2 and removed_at is null and coalesce(trade,'')=$3
          and exists(select 1 from opportunities where id=$1 and org_id=$4)`,
        [opportunityId,subcontractorId,trade,orgId,priorSend.quote_due_at]);
      await query(`update subcontractors set last_contacted=greatest(last_contacted,$3::timestamptz)
        where id=$1 and org_id=$2`,[subcontractorId,orgId,priorSend.accepted_at]);
      await query(`update opportunities set stage='outreach' where id=$1 and org_id=$2
        and status='open' and pursuit_state='active' and stage in ('sub_research','sub_verify')`,[opportunityId,orgId]);
      if (!callsEnabled) await advancePastCallStep(opportunityId,{agent:"outreach",
        reason:"Recovered the recorded email receipt; calling is off, so this moved to collecting quotes."});
      return {ok:true,summary:`Already contacted ${sub.company_name}; recovered workflow progress without another send.`,
        data:{sent:false,replayed:true,messageId:priorSend.gmail_message_id},
        enqueued:callsEnabled ? [{agent:"call-prep",payload:{opportunityId,subcontractorId,trade,source:"outreach"},
          opts:{singletonKey:`callprep:${opportunityId}:${subcontractorId}`,singletonSeconds:3600}}] : []};
    }

    // Receipt recovery above does not infer permission for a new message.
    // New email/call preparation still requires current fit and reply review.
    try {
      const block=await replySendBlock({orgId,opportunityId,subcontractorId,trade,
        to:sub.email ?? "",subject:"",html:""},orgId,{parkMissingFit:true});
      if(block)return {ok:true,humanActionRequired:true,summary:`Outreach held: ${block}`,data:{sent:false}};
    }catch{return {ok:false,retryable:false,summary:"Current fit and reply review could not be read. Nothing was sent."};}

    // Do not create dead-end draft emails for unreachable subs. Phone-only
    // firms go straight to Call Prep (or are left out entirely when calling is
    // off); zero-pathway firms are held for a human.
    if (!isEmailable(sub)) {
      if (isCallable(sub) && !callsEnabled) {
        // Reachable by phone only, on an email-only account. There is no work
        // to hand anyone: recorded on the pairing and in the log, without a
        // call task and without flagging the opportunity, so the rest of the
        // trade's outreach carries on untouched.
        await query(
          `update opportunity_subs
              set outreach_state = 'no_email'
            where opportunity_id = $1 and subcontractor_id = $2
              and removed_at is null
              and coalesce(trade, '') = $3`,
          [opportunityId, subcontractorId, trade]
        );
        await logAgent({
          agent: "outreach",
          action: "skip-phone-only",
          level: "info",
          opportunityId,
          subcontractorId,
          message: `${sub.company_name} has a phone number but no verified email, and calling is turned off, so they were left out of this solicitation.`,
        });
        return {
          ok: true,
          summary: `Skipped ${sub.company_name}: phone-only, and calling is turned off.`,
        };
      }
      if (isCallable(sub)) {
        return {
          ok: true,
          summary: `No verified email for ${sub.company_name}; queued a call instead.`,
          enqueued: [
            {
              agent: "call-prep",
              payload: {
                opportunityId,
                subcontractorId,
                trade,
                source: "outreach",
              },
              opts: {
                singletonKey: `callprep:${opportunityId}:${subcontractorId}`,
                singletonSeconds: 3600,
              },
            },
          ],
        };
      }
      await query(
        `update opportunity_subs
            set outreach_state = 'no_email'
          where opportunity_id = $1 and subcontractor_id = $2
            and removed_at is null
            and coalesce(trade, '') = $3`,
        [opportunityId, subcontractorId, trade]
      );
      await query(
        `update opportunities set human_action_required = true
          where id = $1 and org_id = $2`,
        [opportunityId, orgId]
      );
      return {
        ok: true,
        summary: `Held ${sub.company_name}: no verified email and no phone, automation cannot reach them.`,
        humanActionRequired: true,
      };
    }

    const opp = await queryOne<Opportunity>(
      `select * from opportunities where id = $1 and org_id = $2`,
      [opportunityId, orgId]
    );
    if (!opp) return { ok: false, summary: `opportunity ${opportunityId} not found` };
    // Read off the row just loaded. The provider boundary checks again at
    // send time; this refuses the job early and says why.
    if (!outreachAllowed(await getWorkExecution(), opp)) {
      return { ok: true, summary: "Subcontractor outreach is off for this opportunity (it is self-performed). Nothing was sent." };
    }

    const profile = await getProfileJson();
    if (!profile) return { ok: false, summary: "no active Company Profile" };

    // Org-aware: this tenant's own copy if they saved one, else the platform
    // default. Never another tenant's edit.
    const { activeTemplate } = await import("../domain/template-store");
    const tmpl = await activeTemplate("template_1_outreach", orgId);
    if (!tmpl) return { ok: false, summary: "no active template_1_outreach template" };

    const analysis = opp.solicitation_analysis;

    // Documents first: the brief lists them, and the completeness check has to
    // know whether any arrived before it can decide the email is sendable.
    // Trade-filtered official docs (unaltered PDFs). Generated copy is
    // scrubbed; source PDFs are not rewritten.
    const gathered = await gatherTradeAttachments(orgId, opp, trade);

    /*
     * Is what we gathered actually usable?
     *
     * The gatherer finds files and fits them under the size limit; it has no
     * opinion on whether they open. An empty download, an HTML error page
     * stored under a document's name, or a password-protected PDF all attach
     * cleanly and all arrive useless, and the email looks complete either way.
     */
    const pkg = assessAttachmentPackage({
      files: gathered.files,
      links: gathered.links,
      expected: gathered.expected,
      undelivered: gathered.undelivered,
    });
    for (const soft of pkg.problems.filter((p) => !p.blocking)) {
      await logAgent({
        agent: "outreach",
        action: "gap",
        level: "info",
        opportunityId,
        subcontractorId,
        message: soft.message,
      });
    }
    /*
     * What was deliberately left out of this packet, on the record.
     *
     * The gatherer now sends only the documents this trade needs, and a
     * filtered file the operator cannot see filtered is indistinguishable
     * from one that got lost. One line per omission, with the reason, so
     * "why didn't the roofer get the electrical specs" has an answer.
     */
    if (gathered.omitted.length) {
      await logAgent({
        agent: "outreach",
        action: "filter",
        level: "info",
        opportunityId,
        subcontractorId,
        message: `Left ${gathered.omitted.length} document(s) out of the ${
          trade || "general"
        } packet for ${sub.company_name}: ${gathered.omitted
          .map((o) => o.reason)
          .join("; ")}.`,
      });
    }
    // Only what the recipient can open is attached; what was left out is
    // logged above with the other soft problems.
    gathered.files = pkg.sendableFiles;
    if (!pkg.ok) {
      const why = describePackageProblems(pkg.problems);
      await query(
        `update opportunities
            set human_action_required = true,
                risk_flags = (
                  select array(select distinct unnest(coalesce(risk_flags,'{}') || array['outreach_incomplete']))
                )
          where id = $1 and org_id = $2`,
        [opportunityId, orgId]
      );
      await logAgent({
        agent: "outreach",
        action: "blocked",
        level: "warn",
        opportunityId,
        subcontractorId,
        message: `Refused to email ${sub.company_name}: the document package is not usable. ${why}`,
        reasoning: pkg.problems.filter((p) => p.blocking).map((p) => p.kind).join(", "),
      });
      return {
        ok: true,
        summary: `Held outreach to ${sub.company_name}: ${why}`,
        humanActionRequired: true,
        data: { attachmentProblems: pkg.problems.filter((p) => p.blocking).map((p) => p.kind) },
      };
    }

    /**
     * Every variable this email needs, resolved in one place.
     *
     * One assembly, one verdict. The old path built a paragraph, checked it
     * for thinness, gathered documents, then checked those separately, so
     * "can this email do its job" was answered in two places and neither
     * looked at project name, location or bid date at all. It also had no
     * concept of a quote deadline distinct from the bid deadline, which is the
     * single most consequential thing this email says.
     */
    const resolved = resolveOutreachVars({
      sub,
      opportunity: opp,
      analysis: analysis ?? undefined,
      profile,
      trade,
      description: opp.description,
    });

    if (resolved.missingRequired.length) {
      const why = `The email is missing ${resolved.missingRequired
        .map((k) => varSpec(k)?.label ?? k)
        .join(", ")}.`;
      await query(
        `update opportunities
            set human_action_required = true,
                risk_flags = (
                  select array(select distinct unnest(coalesce(risk_flags,'{}') || array['outreach_incomplete']))
                )
          where id = $1 and org_id = $2`,
        [opportunityId, orgId]
      );
      await logAgent({
        agent: "outreach",
        action: "blocked",
        level: "warn",
        opportunityId,
        subcontractorId,
        message: `Refused to email ${sub.company_name}: the quote request would be incomplete. ${why}`,
        reasoning: `Missing: ${resolved.missingRequired.join(", ")}.`,
      });
      return {
        ok: true,
        summary: `Held outreach to ${sub.company_name}: ${why}`,
        humanActionRequired: true,
        data: { missing: resolved.missingRequired },
      };
    }

    // Gaps that do not stop a send are still worth a line in the log, so an
    // operator can see why a quote came back as a rough number.
    for (const gap of resolved.warnings) {
      await logAgent({
        agent: "outreach",
        action: "gap",
        level: "info",
        opportunityId,
        subcontractorId,
        message: gap,
      });
    }

    /**
     * Scrub every recipient-facing value before it becomes an email.
     *
     * Done on the RESOLVED VARIABLES rather than on the finished text. SAM API
     * URLs are rewritten to the public ones and contracting-officer details are
     * removed, so a subcontractor never emails the agency directly. It has to
     * happen here, not after substitution: once the template is rendered, the
     * operator's own phone number is indistinguishable from the contracting
     * officer's, and a pass over the assembled email censors Brost Co's contact
     * details out of Brost Co's own message.
     *
     * Note `trade` is scrubbed for display only. The original value still
     * drives attachment filtering and must keep its exact spelling.
     */
    let contactsRedacted = 0;
    const scrubValue = (value: string): string => {
      const { sanitised, count } = scrubGovtContacts(rewriteSamUrls(value));
      contactsRedacted += count;
      return scrubInternalFailureCopy(sanitised);
    };

    const vars: Record<string, string> = Object.fromEntries(
      Object.entries(resolved.vars).map(([key, value]) => [key, scrubValue(value)])
    );

    /*
     * The scope is the email's reason to exist. If scrubbing took it, there is
     * nothing left to ask a price for, and a cheerful note with no scope in it
     * is worse than no note at all.
     */
    if (!vars.scope_summary.trim() || !vars.trade_scope_requirements.trim()) {
      await query(
        `update opportunities
            set human_action_required = true,
                risk_flags = (
                  select array(select distinct unnest(coalesce(risk_flags,'{}') || array['outreach_incomplete']))
                )
          where id = $1 and org_id = $2`,
        [opportunityId, orgId]
      );
      await logAgent({
        agent: "outreach",
        action: "blocked",
        level: "warn",
        opportunityId,
        subcontractorId,
        message: `Refused to email ${sub.company_name}: nothing usable was left of the scope after scrubbing.`,
      });
      return {
        ok: true,
        summary: `Held outreach to ${sub.company_name}: no usable scope after scrubbing.`,
        humanActionRequired: true,
      };
    }

    /*
     * The sections appended beneath the operator's introduction: project,
     * scope, requirements, questions, what to send back, and the document
     * list. Built from the scrubbed variables so the two halves of the email
     * can never disagree about a date or a scope.
     */
    const sections = buildOutreachSections({
      vars,
      scopeBoundary: scrubValue(resolved.scopeBoundary),
      attachedNames: gathered.files.map((f) => f.filename),
      links: gathered.links,
      pricingScheduleRequired: resolved.requirements.subRequirements.some((r) =>
        /pricing schedule|quote format/i.test(r.text)
      ),
    });

    // Every value was scrubbed on its way into `vars` above. The assembled
    // email is never scrubbed again, for the reason given there.
    const subject = renderTemplate(tmpl.subject ?? "Partnership opportunity", vars);
    const plainBody = scrubInternalFailureCopy(renderTemplate(currentInitialOutreachBody(tmpl.body), vars));

    await logAgent({
      agent: "outreach",
      action: "sanitise",
      level: "info",
      opportunityId,
      subcontractorId,
      message:
        `[outreach] scope sanitised (${contactsRedacted} contact(s) redacted), ` +
        `${gathered.files.length} file(s) attached` +
        (gathered.files.length
          ? ` [${gathered.files.map((f) => `${f.filename}:${f.mime ?? "?"}`).join("; ")}]`
          : "") +
        (gathered.links.length ? `, ${gathered.links.length} as links` : "") +
        `. Subject: "${subject}" | Body preview: "${plainBody.slice(0, 120).replace(/\n/g, " ")}…"`,
    });

    const details = renderOutreachBrief(sections);
    const fullPlain = plainBody + details.plain;
    const html = plainToHtml(plainBody) + details.html;

    /*
     * The last gate, on the finished text rather than on intentions.
     *
     * Everything above works with values and structures; this reads what the
     * subcontractor will actually read. A token that survived substitution, a
     * leaked "undefined", the editor's sample solicitation number, a quote
     * deadline that is not before the bid deadline, or a document-bearing
     * solicitation with nothing attached all stop the send here. Each of those
     * produces an email that reads perfectly well, which is exactly why a
     * human reviewing the copy would not catch them.
     */
    const sendProblems = validateOutboundEmail({
      subject,
      body: fullPlain,
      vars,
      missingRequired: resolved.missingRequired,
      attachedNames: gathered.files.map((f) => f.filename),
      linkNames: gathered.links.map((l) => l.name),
      documentsExpected: gathered.expected,
      quoteDueAt: resolved.quote.at,
      deadlineAt: opp.deadline,
      sampleValues: OUTREACH_VAR_SAMPLES,
      // The scope check the validator could not make for itself. resolved
      // already knows whether the text it built is this trade's or the whole
      // project's; until now that answer only reached a gap note.
      trade: trade || null,
      tradeSpecific: resolved.requirements.tradeSpecific,
      requirementReviewRequired: resolved.requirements.reviewRequired,
    });
    if (sendProblems.length) {
      const why = describeProblems(sendProblems);
      await query(
        `update opportunities
            set human_action_required = true,
                risk_flags = (
                  select array(select distinct unnest(coalesce(risk_flags,'{}') || array['outreach_incomplete']))
                )
          where id = $1 and org_id = $2`,
        [opportunityId, orgId]
      );
      await logAgent({
        agent: "outreach",
        action: "blocked",
        level: "warn",
        opportunityId,
        subcontractorId,
        message: `Refused to email ${sub.company_name}: the assembled email did not pass its final check. ${why}`,
        reasoning: sendProblems.map((p) => p.kind).join(", "),
      });
      return {
        ok: true,
        summary: `Held outreach to ${sub.company_name}: ${why}`,
        humanActionRequired: true,
        data: { problems: sendProblems.map((p) => p.kind) },
      };
    }

    const trackingId = randomUUID();
    // The follow-up interval is a rule now rather than a constant here, and
    // `followup_max: 0` means the operator has asked not to chase at all, so
    // no marker is written and the sweep never picks this message up.
    const { getAutomationRules } = await import("../app-settings");
    const rules = await getAutomationRules();
    const followUpAt =
      rules.followup_max > 0
        ? new Date(Date.now() + rules.followup_hours * 3_600_000).toISOString()
        : null;

    let messageId: string | null = null;
    let threadId: string | null = null;
    // RFC822 Message-ID (not Gmail's API id): what In-Reply-To needs later.
    let rfc822MessageId: string | null = null;
    let provider: string | null = null;
    let outreachState = "pending";
    let humanAction = false;
    let sent = false;
    let heldByRule = false;
    let windowHeld = false;
    let communicationId: string | undefined;
    let replayed = false;
    let claimId: string | null = null;
    let claimSettled = false;

    try {
    if (sub.email && sub.email_verified) {
      const volumeHold = await holdOutboundRfq({
        orgId,
        opportunityId,
        subcontractorId,
        trade,
        companyName: sub.company_name,
        payload: { opportunityId, subcontractorId, trade },
      });
      if (!("claimId" in volumeHold)) return volumeHold;
      claimId = volumeHold.claimId;
      const res = await sendOutreachEmail({
        scheduled: { key: JSON.stringify(["outreach", opportunityId, subcontractorId, trade ?? ""]),
          followUpAt, meta: { kind: "outreach", trade, quote_due_at: resolved.quote.at ?? null,
            quote_due_label: vars.quote_due_date ?? null, attachments: gathered.files.map((f) => f.filename),
            document_links: gathered.links.map((l) => ({ name: l.name, url: l.url })) } },
        to: sub.email,
        subject,
        html,
        text: fullPlain,
        trackingId,
        attachments: gathered.files,
        orgId,
        // Re-checked at the provider boundary: this job has been assembling a
        // packet since the runner's check, and that is long enough for an
        // abort to land in between.
        opportunityId,
        // So a stop the operator recorded for this firm, or for this trade on
        // this bid, is honoured at the moment of sending rather than at the
        // moment this job was queued.
        subcontractorId: sub.id,
        trade,
      });
      communicationId = res.communicationId;
      replayed = !!res.replayed;
      if (isOutreachWindowHold(res)) {
        // Draft, not a failure and not a person. Recovery re-queues it on the
        // next America/Boise weekday run and leaves it alone overnight.
        windowHeld = true;
        outreachState = "draft";
        await logAgent({
          agent: "outreach",
          action: "send-window",
          level: "info",
          status: "skipped",
          opportunityId,
          subcontractorId,
          message: `Outreach to ${sub.company_name} was held for America/Boise weekday business hours. Nothing was sent. The next in-window run will send it.`,
        });
      } else if (res.disabled) {
        humanAction = true;
        outreachState = "draft";
        await logAgent({
          agent: "outreach",
          action: "send",
          level: "warn",
          status: "skipped",
          opportunityId,
          subcontractorId,
          message: `Outreach was not sent (${res.error ?? "Gmail is paused or unavailable"}). It was stored as a draft and will be retried after the account can send again.`,
        });
      } else if (res.error) {
        humanAction = true;
        outreachState = "send_failed";
        heldByRule = Boolean(res.blocked);
        await logAgent({
          agent: "outreach",
          action: "send",
          level: res.blocked ? "warn" : "error",
          status: res.blocked ? "skipped" : "error",
          opportunityId,
          subcontractorId,
          message: res.blocked
            ? `Held email to ${sub.company_name}, nothing was sent. ${res.error}`
            : `Gmail send needs review: ${res.error}`,
        });
      } else {
        sent = true;
        outreachState = "sent";
        provider = res.provider;
        messageId = res.messageId ?? null;
        threadId = res.threadId ?? null;
        rfc822MessageId = res.rfc822MessageId ?? null;
      }
    } else {
      // No verified email, record a draft and require a human.
      humanAction = true;
      outreachState = sub.email ? "email_unverified" : "no_email";
    }

    if (!communicationId) await query(
      `insert into communications
         (org_id, subcontractor_id, opportunity_id, channel, direction, subject, body,
          gmail_message_id, gmail_thread_id, tracking_id, follow_up_at, provider,
          recipient_email, meta, rfc822_message_id, delivery_state)
       values ($1,$2,$3,'email','outbound',$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)`,
      [
        orgId,
        subcontractorId,
        opportunityId,
        subject,
        stripHtmlText(fullPlain),
        messageId,
        threadId,
        trackingId,
        // Only schedule the automated follow-up when the initial message
        // actually went out: following up on a draft or failed send would email
        // "following up on my note below" about a note that was never sent.
        sent ? followUpAt : null,
        provider,
        // Capture exact address used — sub record may be updated later.
        sub.email ?? null,
        /*
         * Everything the follow-up needs to reconstruct this conversation
         * without guessing.
         *
         * The trade is here so a reply's outcome lands on the right trade line
         * rather than on every trade this sub was approached for on the same
         * solicitation. The rest is the identifier set the 48-hour follow-up
         * reads: which mailbox this went out from, the exact quote deadline
         * the recipient was given (so the chaser repeats it rather than
         * recomputing a different one from a clock that has since moved), and
         * the attachment manifest, so a fallback into a new thread can send
         * the same package rather than a shorter one.
         */
        JSON.stringify({
          ...(trade ? { trade } : {}),
          ...(resolved.quote.at ? { quote_due_at: resolved.quote.at } : {}),
          ...(vars.quote_due_date ? { quote_due_label: vars.quote_due_date } : {}),
          ...(profile.outreach_email ? { sender_email: profile.outreach_email } : {}),
          attachments: gathered.files.map((f) => f.filename),
          ...(gathered.links.length
            ? { document_links: gathered.links.map((l) => ({ name: l.name, url: l.url })) }
            : {}),
        }),
        // The real Message-ID header, so the follow-up can thread under
        // this exact email in the subcontractor's own mail client.
        rfc822MessageId,
        // A draft or a failed send is NOT "sent". Recording it as sent is what
        // let an outreach that never left the building look identical on
        // screen to one that did. And a draft is not a failure either: an
        // approach held back because the firm has no verified address, or
        // because Gmail is paused, is waiting on a person, not broken.
        // A send the safety boundary refused (a do-not-contact address, a
        // stopped pursuit) is `held`: nothing was attempted and nobody is
        // waiting to send it, so it is neither failure nor draft. Writing it
        // as `failed` with no provider is what made the platform recap report
        // every held approach as mail that did not arrive.
        sent
          ? "sent"
          : outreachState === "send_failed"
            ? (heldByRule ? "held" : "failed")
            : "draft",
      ]
    );
    if (claimId && sent && !replayed) {
      const { settleRfqSendSlot } = await import("../domain/rfq-reservation");
      await settleRfqSendSlot(orgId, claimId);
      claimSettled = true;
    }
    } finally {
      if (claimId && !claimSettled) {
        try {
          const { releaseRfqSendSlot } = await import("../domain/rfq-reservation");
          await releaseRfqSendSlot(orgId, claimId);
        } catch (releaseError) {
          console.error(
            "[outreach] quote-request slot could not be released; the hold sweep will expire it:",
            releaseError instanceof Error ? releaseError.message : releaseError
          );
        }
      }
    }

    // Exactly this trade's row. The old predicate fell open on an empty
    // trade and stamped EVERY trade line for the pair, so one failed send
    // could overwrite a sibling trade's successful "sent", and a stamp on
    // never-emailed trades made them read as approached-and-dead.
    await query(
      `update opportunity_subs
          set outreach_state=$3,
              /*
               * The date this subcontractor was actually told, stamped only on
               * a send that left the building.
               *
               * Lateness can only be measured against a promise that was made.
               * Working it out later from the opportunity's deadline would
               * judge a firm against a date they were never given, and the
               * deadline moves: an amendment that pulls the bid forward would
               * retroactively make every quote on the job late.
               *
               * coalesce keeps the first date given. A follow-up repeats the
               * original rather than setting a new one, which is also what the
               * chaser email does.
               */
              quote_due_at = case
                when $5::boolean then coalesce(quote_due_at, $6::timestamptz)
                else quote_due_at
              end
       where opportunity_id=$1 and subcontractor_id=$2
         and removed_at is null
         and coalesce(trade,'') = $4`,
      [
        opportunityId,
        subcontractorId,
        outreachState,
        trade,
        sent,
        resolved.quote.at ?? null,
      ]
    );

    if (sent) {
      await query(
        `update subcontractors set last_contacted=now()
          where id=$1 and org_id=$2`,
        [subcontractorId, orgId]
      );
    }

    // Only claim "Contacting subs" when a message actually left the building.
    // Drafts / failed sends keep the prior stage and flag the operator instead.
    if (sent) {
      await query(
        `update opportunities set stage='outreach'
          where id=$1 and org_id=$2`,
        [opportunityId, orgId]
      );
    } else if (!windowHeld) {
      await query(
        `update opportunities
           set human_action_required=true,
               risk_flags = (
                 select array_agg(distinct x)
                 from unnest(
                   coalesce(risk_flags, '{}') || array['outreach_send_failed']::text[]
                 ) as x
               )
         where id=$1 and org_id=$2`,
        [opportunityId, orgId]
      );
    }

    // Every sub we actually email becomes a call card so the operator can follow
    // up by phone; not everyone replies to email. A later reply upgrades this
    // same card from a cold follow-up to a warm one (see call-prep).
    //
    // With calling off there is no card and nothing to wait for: the email step
    // is complete, so the opportunity advances to collecting quotes on the same
    // beat it would otherwise have entered the call queue. The follow-up is
    // unaffected, it runs off communications.follow_up_at, not the stage.
    const enqueued: AgentResult["enqueued"] =
      sent && callsEnabled
        ? [
            {
              agent: "call-prep",
              payload: { opportunityId, subcontractorId, trade, source: "outreach" },
            },
          ]
        : [];
    if (sent && !callsEnabled) {
      await advancePastCallStep(opportunityId, {
        agent: "outreach",
        reason: `Emailed ${sub.company_name}. Calling is turned off, so this moved straight to collecting quotes; their reply is captured automatically.`,
      });
    }

    const summary = windowHeld
      ? `Held outreach to ${sub.company_name} until America/Boise weekday business hours (Monday-Friday 9:00 AM-5:00 PM). Nothing was sent.`
      : replayed ? `Recovered the recorded Gmail receipt for ${sub.company_name}; no new email sent.` : sent
      ? `Sent outreach to ${sub.company_name} <${sub.email}>; ${followUpAt ? `follow-up in ${rules.followup_hours}h` : "no follow-up (chasing is off)"}, ${
          callsEnabled ? "call card queued" : "calling is off so no call card was created"
        }.`
      : `Outreach to ${sub.company_name} requires review (${outreachState}). Check the communication outcome before sending another message.`;

    return {
      ok: true,
      summary,
      reasoning: `Rendered template_1_outreach with ${
        Object.keys(vars).length
      } vars; tracking_id=${trackingId}; follow_up_at=${followUpAt}.`,
      data: { sent: sent && !replayed, replayed, outreachState, trackingId, messageId },
      humanActionRequired: humanAction,
      ...(windowHeld ? { retryable: true } : {}),
      enqueued,
    };
    });
  },
};
