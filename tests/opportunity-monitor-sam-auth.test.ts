/**
 * A rejected SAM.gov key used to fail the opportunity monitor, then fail
 * three more times on the same queue job. These tests keep that refusal
 * permanent, send one outage alert, and still retry a transient SAM error.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shouldQueueRetry } from "@/lib/agents/runner";

const searchOpportunities = vi.hoisted(() => vi.fn());
const samSearchRejected = vi.hoisted(() => vi.fn(async () => false));
const deliverOutageAlert = vi.hoisted(() => vi.fn(async () => "email" as const));
const logAgent = vi.hoisted(() => vi.fn(async () => undefined));
const getProfileJson = vi.hoisted(() => vi.fn(async () => ({ naics_codes: ["561720"] })));

vi.mock("../lib/ai/companyProfile", () => ({ getProfileJson }));
vi.mock("../lib/logger", () => ({ logAgent }));
vi.mock("../lib/agents/org-fanout", () => ({
  orgsToSweep: async () => ({
    orgs: [{ id: "org-1" }],
    error: null,
    soloFallback: false,
    pausedCount: 0,
  }),
  fanoutNote: () => null,
}));
vi.mock("../lib/integrations/sam", () => ({
  sam: { searchOpportunities },
  wantNoticeType: () => true,
}));
vi.mock("../lib/integrations/scrapers", () => ({
  runEnabledScrapers: async () => ({ opportunities: [], failures: 0, enabled: false }),
}));
vi.mock("../lib/queue", () => ({ enqueue: vi.fn(async () => true) }));
vi.mock("../lib/domain/opportunity-ingest", () => ({
  ingestOpportunity: vi.fn(async () => ({
    inserted: false,
    refreshed: false,
    materialChanged: false,
    isSourcesSought: false,
  })),
}));
vi.mock("../lib/integration-keys", () => ({ samSearchRejected }));
vi.mock("../lib/outage-alert", () => ({ deliverOutageAlert }));
vi.mock("../lib/tenant-context", () => ({
  runWithOrg: async (_orgId: string, fn: () => unknown) => fn(),
}));
vi.mock("../lib/organizations", () => ({
  listActiveOrganizations: async () => [{ id: "org-1" }],
}));

import { opportunityMonitor } from "../lib/agents/opportunity-monitor";

const handlerCtx = { runId: "run-1", trigger: "queue" as const, payload: {} };

beforeEach(() => {
  searchOpportunities.mockReset();
  samSearchRejected.mockReset();
  deliverOutageAlert.mockReset();
  logAgent.mockClear();
  getProfileJson.mockClear();
  samSearchRejected.mockResolvedValue(false);
  deliverOutageAlert.mockResolvedValue("email");
});

describe("opportunity monitor SAM auth failures", () => {
  it.each([401, 403])("does not retry HTTP %i and alerts once across repeated runs", async (status) => {
    searchOpportunities.mockResolvedValue({
      total: 0,
      items: [],
      error: `SAM.gov rejected this key for search (HTTP ${status}).`,
      errorStatus: status,
    });

    const first = await opportunityMonitor.handler(handlerCtx);
    expect(first.ok).toBe(false);
    expect(first.permanent).toBe(true);
    expect(first.retryable).toBe(false);
    expect(shouldQueueRetry(first)).toBe(false);
    expect(first.summary).toContain("SAM auth failed");
    expect(first.summary).toContain("Settings > Integrations");
    expect(first.summary).not.toMatch(/api_key=/i);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(1);
    expect(deliverOutageAlert.mock.calls[0][0].text).toContain("Settings > Integrations");
    expect(JSON.stringify(deliverOutageAlert.mock.calls[0][0])).not.toMatch(/api_key=/i);

    samSearchRejected.mockResolvedValue(true);
    const second = await opportunityMonitor.handler(handlerCtx);
    expect(second.permanent).toBe(true);
    expect(shouldQueueRetry(second)).toBe(false);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(1);
  });

  it("still retries a SAM 5xx and does not send the auth alert", async () => {
    searchOpportunities.mockResolvedValue({
      total: 0,
      items: [],
      error: "SAM.gov search failed (HTTP 500).",
      errorStatus: 500,
    });

    const result = await opportunityMonitor.handler(handlerCtx);
    expect(result.ok).toBe(false);
    expect(result.permanent).toBeUndefined();
    expect(shouldQueueRetry(result)).toBe(true);
    expect(deliverOutageAlert).not.toHaveBeenCalled();
    expect(result.summary).toContain("SAM PROBLEM");
    expect(result.summary).toContain("HTTP 500");
  });

  it("alerts again after a later success clears the rejected-key flag", async () => {
    searchOpportunities.mockResolvedValue({
      total: 0,
      items: [],
      error: "SAM.gov rejected this key for search (HTTP 401).",
      errorStatus: 401,
    });
    await opportunityMonitor.handler(handlerCtx);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(1);

    samSearchRejected.mockResolvedValue(true);
    await opportunityMonitor.handler(handlerCtx);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(1);

    searchOpportunities.mockResolvedValue({ total: 0, items: [] });
    samSearchRejected.mockResolvedValue(false);
    const recovered = await opportunityMonitor.handler(handlerCtx);
    expect(recovered.ok).toBe(true);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(1);

    searchOpportunities.mockResolvedValue({
      total: 0,
      items: [],
      error: "SAM.gov rejected this key for search (HTTP 401).",
      errorStatus: 401,
    });
    await opportunityMonitor.handler(handlerCtx);
    expect(deliverOutageAlert).toHaveBeenCalledTimes(2);
  });
});
