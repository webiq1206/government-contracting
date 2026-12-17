/**
 * The facts behind the one automation state, gathered for the current
 * organization.
 *
 * Split from lib/domain/automation-health.ts on purpose: that module decides
 * what the facts mean and is pure, this one goes and gets them and is not.
 * The decision is the part worth testing exhaustively, and it cannot be tested
 * exhaustively while it is welded to four queries and a heartbeat.
 *
 * Failures are read from `agent_logs` rather than `job_runs`. Both record what
 * the agents did, but only agent_logs carries `org_id`: job_runs is a
 * platform-wide table (it is in the RLS bypass list), so counting failures
 * there would tell one customer about another customer's outage and would put
 * a stranger's failure rate in their sidebar. Liveness still comes from the
 * worker heartbeat, which is genuinely platform-wide and genuinely the same
 * answer for everyone.
 *
 * These reads intentionally fail together. Replacing an unavailable error
 * count, pause switch, or credential check with zero/false/true can produce a
 * confident "Running normally" from facts that were never read. Page callers
 * catch the failure and display an unavailable-state warning instead.
 */
import { query } from "./db";
import { config } from "./config";
import { requestCache as cache } from "@/lib/request-cache";
import { resolveTenantOrgId } from "./tenant";
import { getAutomationState, getPlatformAutomationState } from "./app-settings";
import { currentOrgId, runWithOrg } from "./tenant-context";
import { readWorkerHeartbeat } from "./worker-heartbeat";
import { orgHasKey } from "./integration-keys";
import { assessAutomation, type AutomationHealth, type RunFact, type IncidentCause } from "./domain/automation-health";
import { ROSTER } from "./agents/registry";
import { providerRouteRefusal } from "./ai/provider-facts";

/** agent name -> the label an operator would recognise. */
const LABELS = new Map(ROSTER.map((a) => [a.name, a.label]));

/** Twenty-four hours: long enough to catch an overnight stall, short enough
 *  that a fixed problem stops being reported the same day it was fixed. */
const WINDOW = "24 hours";

/** Historical Ahrefs failures must not keep opening incidents after the integration is off. */
export function ahrefsLogExclusion(integrationEnabled: boolean): string {
  return integrationEnabled
    ? ""
    : "and agent <> 'backlink-scout' and coalesce(message, '') not ilike '%ahrefs%'";
}

interface LogRow {
  agent: string;
  status: string;
  created_at: string;
  message: string | null;
}

export async function automationHealth(orgId?: string): Promise<AutomationHealth> {
  const org = orgId ?? (await resolveTenantOrgId());
  if (currentOrgId() && currentOrgId() !== org) {
    throw new Error("Automation health tenant does not match the active organization.");
  }
  return healthForOrg(org);
}

// Share one assessment between shell, Today and Automation Health within a
// render. No process-wide caching of tenant facts or provider failures.
const healthForOrg = cache(async (org: string): Promise<AutomationHealth> => {
  return runWithOrg(org, async () => {

  const ahrefsExclusion = ahrefsLogExclusion(config.ahrefs.integrationEnabled);
  const [paused, heartbeat, totals, errors, latestOk, stalled, configured, backlog, platform, recovered, providerHolds] = await Promise.all([
    getAutomationState().then((s) => s.paused),
    readWorkerHeartbeat(),
    query<{ runs: number; errors: number }>(
      `select count(*)::int as runs,
              count(*) filter (where status = 'error')::int as errors
         from agent_logs
        where org_id = $1
          and created_at > now() - interval '${WINDOW}'
          and status in ('ok','error')
          ${ahrefsExclusion}`,
      [org]
    ).then((r) => r[0] ?? { runs: 0, errors: 0 }),
    // Every failure in the window, not the newest 500 mixed rows. A busy
    // scoring engine used to push analyst failures out of the sample so the
    // sidebar printed "Running normally" over a failing reader.
    query<LogRow>(
      `select agent, status, created_at::text, message
         from agent_logs
        where org_id = $1
          and created_at > now() - interval '${WINDOW}'
          and status = 'error'
          ${ahrefsExclusion}
        order by created_at desc
        limit 500`,
      [org]
    ),
    query<LogRow>(
      `select agent, status, created_at::text, message
         from agent_logs
        where org_id = $1
          and created_at > now() - interval '${WINDOW}'
          and status = 'ok'
          ${ahrefsExclusion}
        order by created_at desc
        limit 1`,
      [org]
    ),
    query<{ n: number }>(
      /*
       * Held up by the failure, not every open bid.
       *
       * The old count was the whole live pipeline. One unreadable analysis
       * then printed "221 open opportunities affected" on a card about a
       * single workflow, which is how a handful of truncated JSON replies
       * looked like the book was on fire.
       */
      `select count(*)::int as n
         from opportunities
        where org_id = $1 and status = 'open' and is_sources_sought is not true
          and coalesce(pursuit_state, 'active') <> 'aborted'
          and (
            stage = 'analysis'
            or coalesce(risk_flags, '{}') && array['stalled_analysis','analysis_needs_claude']::text[]
          )`,
      [org]
    ).then((r) => r[0]?.n ?? 0),
    // "Has automation ever been set up" is a question about credentials, and
    // an AI key is the one every core agent needs. Without one nothing scores,
    // analyses or drafts, so its absence is the honest definition of "not
    // configured" rather than a fault to report. Either provider will do.
    Promise.all([orgHasKey("ANTHROPIC_API_KEY", org), orgHasKey("OPENAI_API_KEY", org)]).then(
      ([anthropic, openai]) => anthropic || openai
    ),
    queueBacklogDepth(org),
    getPlatformAutomationState(),
    query<{ cause: IncidentCause; recovered_at: string }>(
      `select cause, max(recovered_at)::text as recovered_at
         from automation_incidents
        where org_id = $1 and state = 'recovered'
          and recovered_at > now() - interval '${WINDOW}'
          and cause not in ('sam_auth','sam_quota')
        group by cause
        union all
        select kind.cause, poll.at::text
          from (select max(created_at) as at from agent_logs
                 where org_id = $1 and agent = 'opportunity-monitor' and action = 'poll-sam'
                   and status = 'ok' and level = 'success' and created_at > now() - interval '${WINDOW}') poll
          cross join (values ('sam_auth'), ('sam_quota')) as kind(cause)
         where poll.at is not null`,
      [org]
    ),
    // Current configured routes, including fallback/pending safeguards. These
    // are stored facts only: never a provider request or recovery test. Let a
    // failed read surface as unavailable, not as a cleared hold.
    Promise.all((["routine", "complex"] as const).map(async (tier) => {
      const refusal = await providerRouteRefusal(org, tier, true);
      return refusal ? { provider: refusal.provider, tier, reason: refusal.reason } : null;
    })),
  ]);

  const rows = [...errors, ...latestOk];
  const runs: RunFact[] = rows.map((r) => ({
    agent: r.agent,
    label: LABELS.get(r.agent) ?? r.agent,
    status: r.status === "error" ? "error" : "ok",
    startedAt: r.created_at,
    error: r.status === "error" ? r.message : null,
  }));

  return assessAutomation({
    paused,
    platformPaused: platform.paused,
    recoveredThrough: Object.fromEntries(recovered.map((r) => [r.cause, r.recovered_at])),
    providerHolds: providerHolds.filter((hold) => hold !== null),
    heartbeatAt: heartbeat?.updatedAt ?? null,
    phase: heartbeat?.phase ?? null,
    runs,
    backlog,
    configured,
    affectedOpportunities: stalled,
    windowRuns: totals.runs,
    windowErrors: totals.errors,
  });
  });
});

/**
 * Jobs waiting to be picked up. Counted from pg-boss when that is the
 * backend. Null when the table is not there or Redis is in use, because
 * reporting those as zero is how a growing backlog stays invisible.
 */
export async function queueBacklogDepth(orgId?: string): Promise<number | null> {
  const { config } = await import("./config");
  if (config.queue.backend !== "pgboss") return null;
  const { queryOne } = await import("./db");
  const exists = await queryOne<{ job: string | null }>(
    `select to_regclass('pgboss.job')::text as job`
  );
  if (!exists?.job) return null;
  const row = await queryOne<{ n: number }>(
    `select count(*)::int as n from pgboss.job where state in ('created', 'retry')
      ${orgId ? "and data->>'enqueuedByOrgId' = $1" : ""}`,
    orgId ? [orgId] : []
  );
  return row?.n ?? 0;
}
