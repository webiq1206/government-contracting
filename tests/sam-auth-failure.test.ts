import { describe, expect, it } from "vitest";
import {
  isSamAuthFailure,
  samAuthStatus,
  samSearchFailure,
} from "@/lib/domain/sam-search-response";
import { shouldQueueRetry } from "@/lib/agents/runner";
import { classifyFailure } from "@/lib/domain/automation-health";

describe("SAM.gov auth failure classification", () => {
  it.each([401, 403])("treats HTTP %i as a rejected key", (status) => {
    expect(isSamAuthFailure(status)).toBe(true);
    expect(samAuthStatus(status)).toBe(status);
    expect(samSearchFailure(status)).toMatch(/rejected this key/i);
  });

  it("treats gateway code 900901 Invalid Credentials as a rejected key", () => {
    const body = { code: "900901", message: "Invalid Credentials" };
    expect(isSamAuthFailure(500, body)).toBe(true);
    expect(samAuthStatus(500, body)).toBe(401);
    expect(isSamAuthFailure(undefined, body)).toBe(true);
  });

  it("leaves 5xx, timeouts, and 429 retryable", () => {
    expect(isSamAuthFailure(500)).toBe(false);
    expect(isSamAuthFailure(429)).toBe(false);
    expect(isSamAuthFailure(undefined)).toBe(false);
    expect(samSearchFailure(500)).toMatch(/HTTP 500/);
  });

  it("does not retry a permanent SAM auth result, and still retries a 5xx", () => {
    expect(
      shouldQueueRetry({
        ok: false,
        permanent: true,
        retryable: false,
        summary: "SAM auth failed (HTTP 401). The SAM.gov key needs replacing in Settings > Integrations.",
      })
    ).toBe(false);
    expect(
      shouldQueueRetry({
        ok: false,
        summary: "SAM PROBLEM: SAM.gov search failed (HTTP 500), see the poll-sam log entry.",
      })
    ).toBe(true);
  });

  it("classifies the honest auth summary as a SAM key problem", () => {
    expect(
      classifyFailure("SAM auth failed (HTTP 401). The SAM.gov key needs replacing in Settings > Integrations.")
    ).toBe("sam_auth");
  });
});
