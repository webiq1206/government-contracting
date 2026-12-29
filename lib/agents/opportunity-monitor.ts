/**
 * OPPORTUNITY MONITOR, on the schedule the registry gives it.
 * Polls SAM.gov (and optional state/local scrapers), deduplicates against
 * existing records by (org_id, source_id) and open solicitation_number,
 * normalizes to the opportunities schema, stores new rows, triggers the
 * Scoring Engine for each, and routes Sources Sought notices to the
 * high-priority sub-queue (Sources Sought Responder).
 */
import { getProfileJson } from "../ai/companyProfile";
import { logAgent } from "../logger";
import { orgsToSweep, fanoutNote } from "./org-fanout";
import { sam, wantNoticeType, type SamOpportunity } from "../integrations/sam";
import { runEnabledScrapers } from "../integrations/scrapers";
import { enqueue } from "../queue";
import { resolveEstimatedValue } from "../domain/value-extract";
import { ingestOpportunity } from "../domain/opportunity-ingest";
import { isSamAuthFailure } from "../domain/sam-search-response";
import { samSearchRejected } from "../integration-keys";
import { deliverOutageAlert } from "../outage-alert";
import { listActiveOrganizations } from "../organizations";
import { runWithOrg } from "../tenant-context";
import type { AgentDefinition } from "./types";

/** Named once, because the fan-out helper logs under it. */
const AGENT_NAME = "opportunity-monitor";
import type { AgentResult } from "../types";

// SAM's ncode/ptype/state are all single-value, so federal ingestion queries
// ONE NAICS code per request and filters notice types client-side. These bounds
// keep a busy profile within the ~1000/day SAM key quota (the next scheduled run
// picks up anything skipped; dedup by source_id prevents re-ingest).
const SAM_MAX_NAICS = 60; // codes queried per run (most profiles have far fewer)
const SAM_PAGES_PER_NAICS = 3; // 300 notices/code/run is ample for a 3-day window
/**
 * SAM calls per run, chosen against SAM's daily ceiling rather than in
 * isolation.
 *
 * SAM allows a public key roughly 1,000 requests a day. At 150 per run on a
 * two-hourly cron this agent alone asked for about 1,800, so every
 * organization exceeded its own quota and had ingestion throttled by SAM
 * without the platform ever saying so. Eight runs a day at 100 is 800, which
 * leaves room for the entity and exclusion lookups drawing on the same quota.
 *
 * Depth per run is unchanged: three pages of 100 notices per NAICS code still
 * covers far more than a three-hour window produces.
 */
const SAM_REQUEST_BUDGET = 100;

function firstPoc(o: SamOpportunity) {
  const poc = o.pointOfContact?.[0];
  return poc ? { name: poc.fullName, email: poc.email, phone: poc.phone } : null;
}

/**
 * SAM sends "" (and occasionally unparseable text) for missing dates. Passing
 * that straight to a timestamptz column throws `invalid input syntax for type
 * timestamp with time zone: ""`, which used to abort the entire ingest run.
 * Normalize to null so a missing date is simply a missing date.
 */
function ts(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return Number.isNaN(new Date(s).getTime()) ? null : s;
}

/** Normalize a SAM notice into an opportunities insert payload. */
export function normalizeSamNotice(o: SamOpportunity) {
  const isSourcesSought =
    (o.type ?? "").toLowerCase().includes("sources sought") ||
    (o.type ?? "").toLowerCase() === "r";
  // Extract an estimated value at ingest time, when possible: SAM's own
  // award.amount is authoritative but only ever set on award notices; for a
  // live solicitation, sweep the title/description for a stated ceiling,
  // budget, or IGCE figure so scoring and the UI have a real number from the
  // moment the record exists, rather than waiting on a human to pursue it
  // before the deeper Solicitation Analyst pass runs.
  const resolvedValue = resolveEstimatedValue({
    listedAmount: o.award?.amount ? Number(o.award.amount) : null,
    title: o.title,
    description: o.description,
  });
  return {
    source: "sam_federal",
    source_id: o.noticeId,
    solicitation_number: o.solicitationNumber ?? null,
    title: o.title ?? null,
    description: o.description ?? null,
    naics_code: o.naicsCode ?? null,
    psc_code: o.classificationCode ?? null,
    set_aside_type: o.typeOfSetAsideDescription ?? o.typeOfSetAside ?? null,
    value_estimated: resolvedValue?.amount ?? null,
    value_estimated_source: resolvedValue?.source ?? null,
    deadline: ts(o.responseDeadLine),
    posted_at: ts(o.postedDate),
    location_state: o.placeOfPerformance?.state?.code ?? null,
    location_text: o.placeOfPerformance?.city?.name ?? null,
    agency: o.fullParentPathName ?? o.department ?? null,
    sub_agency: o.subTier ?? null,
    contact_json: firstPoc(o),
    attachments_json: (o.resourceLinks ?? []).map((url) => ({ name: "attachment", url })),
    raw_json: o as unknown as Record<string, unknown>,
    is_sources_sought: isSourcesSought,
  };
}

async function ingestOne(
  n: ReturnType<typeof normalizeSamNotice>,
  orgId: string
): Promise<{
  inserted: boolean;
  refreshed: boolean;
  materialChanged: boolean;
  materialFingerprint?: string;
  id?: string;
  isSourcesSought: boolean;
}> {
  const res = await ingestOpportunity({ orgId, ...n });
  return {
    inserted: res.inserted,
    refreshed: res.refreshed,
    materialChanged: res.materialChanged,
    materialFingerprint: res.materialFingerprint,
    id: res.id ?? undefined,
    isSourcesSought: res.isSourcesSought,
  };
}

export function amendmentAnalysisJob(input: {
  id?: string;
  materialChanged: boolean;
  materialFingerprint?: string;
}): NonNullable<AgentResult["enqueued"]>[number] | null {
  if (!input.id || !input.materialChanged) return null;
  const version = (input.materialFingerprint ?? "changed").slice(0, 24);
  return {
    agent: "solicitation-analyst",
    payload: {
      opportunityId: input.id,
      force: "always",
      rescoreAfterAnalysis: true,
    },
    opts: {
      singletonKey: `analyze-refresh:${input.id}:${version}`,
      singletonSeconds: 3600,
    },
  };
}

async function monitorForOrg(orgId: string): Promise<{
  ingested: number;
  refreshed: number;
  sourcesSought: number;
  ingestErrors: number;
  skippedDisabled: boolean;
  enqueued: AgentResult["enqueued"];
  naics: string[];
  scanned: number;
  scraperFailures: number;
  /** Short description of a SAM request failure, when one happened. */
  samProblem: string | null;
  /** True when SAM.gov refused the saved key. Retrying will not help. */
  samAuthFailed: boolean;
}> {
  return runWithOrg(orgId, async () => {
    const profile = await getProfileJson();
    const naics = profile?.naics_codes ?? [];
    const enqueued: AgentResult["enqueued"] = [];
    let ingested = 0;
    let refreshed = 0;
    let sourcesSought = 0;
    let ingestErrors = 0;
    let skippedDisabled = false;

    // --- Federal (SAM.gov) ---
    // SAM accepts a SINGLE ncode per request, so we query once per NAICS code
    // (never a comma-joined list, which SAM silently rejects), paginate each,
    // and keep only biddable + sources-sought notices (filtered client-side,
    // since ptype is also single-value). This is the correct, complete mapping
    // of the profile's NAICS codes to SAM requests.
    const samItems: SamOpportunity[] = [];
    const seenNoticeIds = new Set<string>();
    let samDisabled = false;
    let samNoKey = false;
    let samQuotaExhausted = false;
    let samRequests = 0;
    let samCapped = false;
    // First failure SAM reported this run. One 401 means every request 401s,
    // so the first is the story; the count says how widespread it was.
    let samErrorCount = 0;
    let samError: { message: string; status?: number } | null = null;
    // Read the standing rejection before this run writes a new last_error.
    // That flag is what keeps the outage alert to once per bad key.
    const samAuthAlreadyRejected = await samSearchRejected(orgId).catch(() => false);

    if (naics.length === 0) {
      // No NAICS on the profile means we can't target federal notices without
      // pulling the entire firehose. Skip + warn rather than ingest noise.
      await logAgent({
        agent: "opportunity-monitor",
        action: "poll-sam",
        level: "warn",
        status: "skipped",
        message: "No NAICS codes on the Company Profile, federal ingestion skipped. Add NAICS codes in Settings to enable it.",
      });
    } else {
      const codes = naics.slice(0, SAM_MAX_NAICS);
      if (naics.length > SAM_MAX_NAICS) samCapped = true;
      naicsLoop: for (const code of codes) {
        for (let page = 0; page < SAM_PAGES_PER_NAICS; page++) {
          if (samRequests >= SAM_REQUEST_BUDGET) {
            samCapped = true;
            break naicsLoop;
          }
          const res = await sam.searchOpportunities({
            naics: code,
            limit: 100,
            offset: page * 100,
          }, orgId);
          samRequests++;
          if (res.disabled) {
            samDisabled = true;
            samNoKey = res.disabledReason === "no_key";
            samQuotaExhausted = res.disabledReason === "quota_exhausted";
            break naicsLoop;
          }
          if (res.error) {
            // The request failed; the empty item list is NOT "nothing posted".
            samErrorCount++;
            const stop = [401, 403, 429].includes(res.errorStatus ?? 0);
            if (!samError || stop) samError = { message: res.error, status: res.errorStatus };
            if (stop) break naicsLoop;
            continue;
          }
          const items = res.items ?? [];
          for (const o of items) {
            if (!wantNoticeType(o.type)) continue; // drop award/special/etc.
            if (o.noticeId && seenNoticeIds.has(o.noticeId)) continue;
            if (o.noticeId) seenNoticeIds.add(o.noticeId);
            samItems.push(o);
          }
          if (items.length < 100) break; // last page for this NAICS
        }
      }
    }

    const search = { disabled: samDisabled && samNoKey, items: samItems };
    if (samRequests > 0 && !samError && !samDisabled) {
      await logAgent({
        agent: "opportunity-monitor", action: "poll-sam", level: "success", status: "ok",
        message: `SAM.gov search answered ${samRequests} request(s). Found ${samItems.length} distinct notices of eligible types before import.`,
      });
    }
    if (samDisabled) {
      skippedDisabled = samNoKey;
      await logAgent({
        agent: "opportunity-monitor",
        action: "poll-sam",
        level: "warn",
        status: "skipped",
        message: samQuotaExhausted
          ? "Today's SAM.gov call budget is used up, so this run stopped early. Anything missed is picked up automatically once the budget resets at midnight UTC."
          : "No SAM.gov API key is connected for this account, so federal ingestion was skipped. Add the key in Settings, then Integrations.",
      });
    }
    if (samError) {
      // Name the failure in words an operator can act on. Silence here is how
      // "SAM key expired" once presented as weeks of "no new opportunities".
      const status = samError.status;
      const authFailed = isSamAuthFailure(status);
      const advice = authFailed
        ? "SAM auth failed. The SAM.gov key needs replacing in Settings > Integrations."
        : status === 429
          ? "SAM.gov reached a request limit. Further federal searches stopped for this run. Some notices may be missing."
          : "SAM.gov could not be reached or returned an error, so this run may have missed notices. It retries on the next scheduled run.";
      await logAgent({
        agent: "opportunity-monitor",
        action: "poll-sam",
        level: "error",
        status: "error",
        message: `${advice} (${samErrorCount} request(s) failed${status ? `, HTTP ${status}` : ""})`,
      });
      if (authFailed && !samAuthAlreadyRejected) {
        const text =
          "SAM auth failed. The SAM.gov key needs replacing in Settings > Integrations. Federal opportunity search stays stopped until a later run succeeds with a current key.";
        try {
          const delivered = await deliverOutageAlert({
            subject: "SAM.gov rejected the saved API key",
            text,
          });
          await logAgent({
            agent: "opportunity-monitor",
            action: "sam-auth-alert",
            level: delivered === "unconfigured" ? "warn" : "info",
            message:
              delivered === "unconfigured"
                ? `SAM auth failed and the operator alert could not be emailed. ${text}`
                : text,
          });
        } catch {
          await logAgent({
            agent: "opportunity-monitor",
            action: "sam-auth-alert",
            level: "warn",
            message: `SAM auth failed and the operator alert could not be sent. ${text}`,
          }).catch(() => undefined);
        }
      }
    }
    {
      if (samCapped && !samDisabled) {
        await logAgent({
          agent: "opportunity-monitor",
          action: "poll-sam",
          level: "info",
          message: `SAM request budget reached (${samRequests} calls, ${naics.length} NAICS). Some codes or pages may be missing. Review the search scope and usage.`,
        });
      }
      for (const o of search.items) {
        // Fault-isolate EVERY notice. A single malformed record (bad date,
        // oversized field) used to throw out of this loop, abort the whole
        // run, and, because the runner only enqueues downstream work on a
        // clean return, silently discard the scoring jobs for every record
        // already inserted in this batch. That is how hundreds of records
        // ended up sitting in Scoring forever.
        try {
          const res = await ingestOne(normalizeSamNotice(o), orgId);
          if (!res.inserted || !res.id) {
            const job = amendmentAnalysisJob(res);
            if (job) {
              const queued = await enqueue(job.agent, job.payload, job.opts);
              if (queued) refreshed++;
              else {
                await logAgent({
                  agent: "opportunity-monitor",
                  action: "amendment-analysis-not-queued",
                  opportunityId: res.id,
                  level: "warn",
                  status: "skipped",
                  message:
                    "SAM refreshed material solicitation data, but re-analysis was not queued: automation is paused, the pursuit is stopped, AI work is on hold, or the same refresh is already queued. The next monitor run tries again; re-run Solicitation Analyst before relying on the current brief.",
                });
              }
            }
            continue;
          }
          ingested++;
          if (res.isSourcesSought) {
            sourcesSought++;
            enqueued.push({
              agent: "sources-sought-responder",
              payload: { opportunityId: res.id },
            });
            continue;
          }
          // Enqueue scoring IMMEDIATELY rather than accumulating it for the
          // runner to flush at the end: a later failure can no longer strand
          // the records ingested before it. Singleton per opp so a re-run
          // within the window can't double-score.
          const scoringJob = await enqueue(
            "scoring-engine",
            { opportunityId: res.id },
            { singletonKey: `score:${res.id}`, singletonSeconds: 3600 }
          );
          if (!scoringJob) {
            ingestErrors++;
            await logAgent({
              agent: "opportunity-monitor",
              action: "scoring-not-queued",
              opportunityId: res.id,
              level: "warn",
              status: "skipped",
              message:
                "The notice was saved, but scoring was not queued because automation is paused or the pursuit is stopped. Resume it, then run Scoring Engine before relying on the opportunity's fit status.",
            });
          }
        } catch (err) {
          ingestErrors++;
          await logAgent({
            agent: "opportunity-monitor",
            action: "ingest-skip",
            level: "warn",
            status: "error",
            message: `Could not finish processing one SAM notice (${o.noticeId ?? "no id"}): ${(err as Error).message}. The notice may have been saved before this failure, so check its activity before retrying downstream work.`,
          });
        }
      }
    }

    // --- State / local portals (Playwright scrapers; opt-in) ---
    const scraperRun = await runEnabledScrapers(naics);
    for (const s of scraperRun.opportunities) {
      try {
        const scraperValue = resolveEstimatedValue({
          listedAmount: s.value_estimated ?? null,
          title: s.title,
          description: s.description,
        });
        const res = await ingestOpportunity({
          orgId,
          source: s.source,
          source_id: s.source_id,
          title: s.title,
          description: s.description ?? null,
          naics_code: s.naics_code ?? null,
          set_aside_type: s.set_aside_type ?? null,
          value_estimated: scraperValue?.amount ?? null,
          value_estimated_source: scraperValue?.source ?? null,
          deadline: s.deadline ?? null,
          location_state: s.location_state ?? null,
          agency: s.agency ?? null,
          raw_json: s.raw ?? {},
          attachments_json: [],
        });
        if (!res.inserted || !res.id) {
          const job = amendmentAnalysisJob({
            id: res.id ?? undefined,
            materialChanged: res.materialChanged,
            materialFingerprint: res.materialFingerprint,
          });
          if (job) {
            enqueued.push(job);
            refreshed++;
          }
          continue;
        }
        ingested++;
        enqueued.push({
          agent: "scoring-engine",
          payload: { opportunityId: res.id },
          opts: { singletonKey: `score:${res.id}`, singletonSeconds: 3600 },
        });
      } catch (err) {
        ingestErrors++;
        await logAgent({
          agent: "opportunity-monitor",
          action: "local-ingest-skip",
          level: "error",
          status: "error",
          message: `Could not finish processing ${s.source} notice ${s.source_id}: ${(err as Error).message}. Other portal notices continue.`,
        });
      }
    }

    return {
      ingested,
      refreshed,
      sourcesSought,
      ingestErrors,
      skippedDisabled,
      enqueued,
      naics,
      scanned: search.items?.length ?? 0,
      scraperFailures: scraperRun.failures,
      samProblem: samError
        ? isSamAuthFailure(samError.status)
          ? `SAM auth failed${samError.status ? ` (HTTP ${samError.status})` : ""}. The SAM.gov key needs replacing in Settings > Integrations.`
          : `SAM.gov search failed${samError.status ? ` (HTTP ${samError.status})` : ""}`
        : null,
      samAuthFailed: Boolean(samError && isSamAuthFailure(samError.status)),
    };
  });
}

export const opportunityMonitor: AgentDefinition = {
  name: "opportunity-monitor",
  label: "Opportunity Monitor",
  description:
    "Polls SAM.gov + state/local portals per subscribed organization, dedupes, stores, and triggers scoring.",
  // Every 3 hours. Federal solicitations carry deadlines in days, so the
  // extra hour costs nothing a customer can perceive, and it is what brings
  // the daily request count under SAM's ceiling.
  cron: "0 */3 * * *",
  worksWithoutClaude: true, // ingestion is rule-based; scoring needs Claude
  async handler(): Promise<AgentResult> {
    const fanout = await orgsToSweep(AGENT_NAME);
    const orgs = fanout.orgs;

    let ingested = 0;
    let refreshed = 0;
    let sourcesSought = 0;
    let ingestErrors = 0;
    let skippedDisabled = false;
    const enqueued: AgentResult["enqueued"] = [];
    const naicsAll = new Set<string>();

    let orgErrors = 0;
    let scraperFailures = 0;
    const samProblems: string[] = [];
    let samAuthFailed = false;
    let samRetryableProblem = false;
    for (const org of orgs) {
      // Fault-isolate each org the way each notice is isolated inside one:
      // a tenant whose run throws (bad profile JSON, a DB hiccup mid-batch)
      // must not stop every tenant after it in the list from being polled.
      try {
        const result = await monitorForOrg(org.id);
        ingested += result.ingested;
        refreshed += result.refreshed;
        sourcesSought += result.sourcesSought;
        ingestErrors += result.ingestErrors;
        scraperFailures += result.scraperFailures;
        skippedDisabled = skippedDisabled || result.skippedDisabled;
        enqueued.push(...(result.enqueued ?? []));
        for (const n of result.naics) naicsAll.add(n);
        if (result.samProblem) samProblems.push(result.samProblem);
        if (result.samAuthFailed) samAuthFailed = true;
        else if (result.samProblem) samRetryableProblem = true;
      } catch (err) {
        orgErrors++;
        await logAgent({
          agent: "opportunity-monitor",
          action: "org-run-failed",
          level: "error",
          status: "error",
          message: `Ingestion failed for org ${org.id}: ${(err as Error).message}. Other orgs continue; this org is retried on the next scheduled run.`,
        }).catch(() => undefined);
      }
    }

    const note = fanoutNote(fanout);
    const summary = note
      ? note
      : skippedDisabled
      ? `Ingestion partial (no SAM key connected). ${ingested} new from other sources across ${orgs.length} org(s).`
      : `Ingested ${ingested} new opportunities across ${orgs.length} org(s) (${sourcesSought} sources-sought).${
          ingestErrors > 0 ? ` Skipped ${ingestErrors} malformed notice(s).` : ""
        }${refreshed > 0 ? ` Queued re-analysis for ${refreshed} materially refreshed solicitation(s).` : ""}${orgErrors > 0 ? ` ${orgErrors} org(s) failed and will retry next run.` : ""}${scraperFailures > 0 ? ` ${scraperFailures} state or local portal scraper(s) failed; successful portals were still ingested.` : ""}${
          samAuthFailed && !samRetryableProblem
            ? ` ${samProblems[0]}`
            : samProblems.length > 0
              ? ` SAM PROBLEM: ${samProblems[0]}, see the poll-sam log entry.`
              : ""
        }`;
    const retryableFailure =
      fanout.error != null ||
      orgErrors > 0 ||
      samRetryableProblem ||
      scraperFailures > 0 ||
      ingestErrors > 0;
    return {
      // Partial provider, tenant, ingest, and queue failures are not a quiet
      // successful run. Each remains isolated so good records are kept, while
      // the run status still tells the dashboard attention is required.
      ok:
        fanout.error == null &&
        orgErrors === 0 &&
        samProblems.length === 0 &&
        scraperFailures === 0 &&
        ingestErrors === 0,
      // A rejected SAM key will fail the same way on every retry. Leave 5xx,
      // timeouts, and 429 unmarked so the queue still retries those.
      ...(samAuthFailed && !retryableFailure ? { permanent: true, retryable: false } : {}),
      summary,
      reasoning: `Polled SAM per org for NAICS [${[...naicsAll].join(", ")}]; deduped by org+source_id and open solicitation_number.`,
      data: {
        ingested,
        refreshed,
        sourcesSought,
        orgs: orgs.length,
        orgErrors,
        scraperFailures,
        samProblems: samProblems.length,
        ingestErrors,
      },
      enqueued,
      humanActionRequired:
        fanout.error != null ||
        orgErrors > 0 ||
        samProblems.length > 0 ||
        scraperFailures > 0 ||
        ingestErrors > 0,
    };
  },
};
