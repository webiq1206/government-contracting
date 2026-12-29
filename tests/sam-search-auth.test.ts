import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolveTenantOrgId = vi.fn<() => Promise<string>>();
const orgApiKey = vi.fn<(key: string, orgId: string) => Promise<string>>();
const queryOne = vi.fn(async () => ({ calls: 1 }));
const recordIntegrationUse = vi.fn(async () => undefined);

vi.mock("../lib/tenant", () => ({
  resolveTenantOrgId: () => resolveTenantOrgId(),
}));
vi.mock("../lib/integration-keys", () => ({
  orgApiKey: (key: string, orgId: string) => orgApiKey(key, orgId),
}));
vi.mock("../lib/integration-settings", () => ({
  recordIntegrationUse: (...args: unknown[]) => recordIntegrationUse(...args),
}));
vi.mock("../lib/db", () => ({
  query: vi.fn(async () => []),
  queryOne: (...args: unknown[]) => queryOne(...args),
}));

import { sam } from "../lib/integrations/sam";

function mockFetch(status: number, body: unknown) {
  const spy = vi.fn(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

describe("SAM.gov search auth failures", () => {
  beforeEach(() => {
    resolveTenantOrgId.mockReset();
    orgApiKey.mockReset();
    queryOne.mockClear();
    recordIntegrationUse.mockClear();
    orgApiKey.mockResolvedValue("tenant-key");
    queryOne.mockResolvedValue({ calls: 1 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([401, 403])("records HTTP %i as a rejected key and does not retry the request", async (status) => {
    const fetchSpy = mockFetch(status, { message: "unauthorized" });
    const result = await sam.searchOpportunities({ naics: "561720" }, "org-1");
    expect(result.errorStatus).toBe(status);
    expect(result.error).toMatch(/rejected this key/i);
    expect(result.error).not.toContain("tenant-key");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(recordIntegrationUse).toHaveBeenCalledWith(
      "SAM_API_KEY",
      expect.objectContaining({ ok: false, orgId: "org-1" })
    );
    const recorded = recordIntegrationUse.mock.calls[0][1] as { error?: string };
    expect(recorded.error).not.toContain("tenant-key");
  });

  it("treats gateway code 900901 as a rejected key even when the status is not 401", async () => {
    const fetchSpy = mockFetch(500, { code: "900901", message: "Invalid Credentials", description: "bad key" });
    const result = await sam.searchOpportunities({ naics: "561720" }, "org-1");
    expect(result.errorStatus).toBe(401);
    expect(result.error).toMatch(/rejected this key/i);
    expect(JSON.stringify(result)).not.toContain("bad key");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("clears the stored SAM error after a later successful search", async () => {
    mockFetch(200, { totalRecords: 0, opportunitiesData: [] });
    const result = await sam.searchOpportunities({ naics: "561720" }, "org-1");
    expect(result.error).toBeUndefined();
    expect(recordIntegrationUse).toHaveBeenCalledWith(
      "SAM_API_KEY",
      expect.objectContaining({ ok: true, orgId: "org-1" })
    );
  });
});
