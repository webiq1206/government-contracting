import { afterEach, describe, expect, it, vi } from "vitest";
import { attributionFromSearch, campaignAttribution, campaignUrl } from "@/lib/marketing/campaigns";
import { publicEventPayload } from "@/lib/domain/public-analytics";
import { growthAttribution } from "@/lib/client/growth-attribution";

afterEach(() => { vi.unstubAllGlobals(); });

describe("organic campaign attribution", () => {
  it.each(["facebook", "instagram", "youtube", "tiktok", "threads", "linkedin", "reddit"] as const)(
    "round trips %s through generated links and public event validation",
    (source) => {
      const url = new URL(campaignUrl("/tools/bid-no-bid", source, "free-tools", "bid-scorecard-demo"));
      expect(url.searchParams.get("utm_medium")).toBe("social");
      const attribution = attributionFromSearch(url.search);
      const payload = publicEventPayload({ event: "tool_completed", path: url.pathname, attribution });
      expect(payload?.meta).toEqual({ source, campaign: "free-tools", content: "bid-scorecard-demo" });
    },
  );

  it("preserves the exact approved week-one placement tags", () => {
    for (const source of ["facebook", "instagram"]) {
      for (const content of ["quotes_reel", "quotes_story", "visit_feed", "visit_story"]) {
        const params = new URLSearchParams({ utm_source: source, utm_campaign: "bid_review_w01", utm_content: content });
        expect(attributionFromSearch(params.toString())).toEqual({source, campaign: "bid_review_w01", content});
      }
    }
    expect(attributionFromSearch("?utm_campaign=bid_review_w01_private&utm_content=visit_feed_private")).toEqual({});
  });

  it("keeps previous links readable and non-social channels unchanged", () => {
    expect(attributionFromSearch("?utm_source=linkedin&utm_medium=organic&utm_campaign=free-tools&utm_content=bid-scorecard"))
      .toEqual({ source: "linkedin", campaign: "free-tools", content: "bid-scorecard" });
    for (const [source, medium] of [["newsletter", "email"], ["partner", "referral"], ["github", "organic"], ["organic", "organic"]] as const) {
      expect(new URL(campaignUrl("/tools", source, "free-tools", "quote-comparison")).searchParams.get("utm_medium")).toBe(medium);
    }
  });

  it("keeps worksheet and demo labels distinct, rejecting free text and arbitrary medium values", () => {
    for (const content of ["quote-checklist", "quote-comparison", "quote-comparison-demo", "compliance-matrix-demo", "capability-builder-demo"]) {
      expect(campaignAttribution({ source: "facebook", content, medium: "private" })).toEqual({ source: "facebook", content });
    }
    expect(attributionFromSearch("?utm_source=instagram_user&utm_content=bid-scorecard-demo-person&utm_medium=private")).toEqual({});
  });

  it.each(["doNotTrack", "globalPrivacyControl"])("clears saved tags under %s", (signal) => {
    const removeItem = vi.fn();
    vi.stubGlobal("window", { location: { search: "?utm_source=facebook" } });
    vi.stubGlobal("navigator", { [signal]: signal === "doNotTrack" ? "1" : true });
    vi.stubGlobal("sessionStorage", { removeItem });
    expect(growthAttribution()).toEqual({});
    expect(removeItem).toHaveBeenCalledOnce();
  });

  it("sends the same medium on a consented GA4 page view without exposing query strings", async () => {
    vi.resetModules();
    const gtag = vi.fn();
    const search = "?utm_source=youtube&utm_medium=ignored&utm_campaign=free-tools&utm_content=compliance-matrix-demo&email=private";
    vi.stubGlobal("window", { location: { hostname: "brostco.com", search }, gtag, dispatchEvent: vi.fn() });
    vi.stubGlobal("document", { referrer: "", createElement: () => ({}), head: { appendChild: vi.fn() } });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("sessionStorage", { setItem: vi.fn() });
    const ga = await import("@/lib/client/ga4");
    ga.syncGa4Page("/tools/compliance-matrix");
    expect(gtag).not.toHaveBeenCalled();
    ga.setGa4Consent(true);
    ga.syncGa4Page("/tools/compliance-matrix");
    expect(gtag).toHaveBeenCalledWith("event", "page_view", expect.objectContaining({
      campaign_source: "youtube", campaign_medium: "social", campaign_name: "free-tools",
      campaign_content: "compliance-matrix-demo", page_location: "https://brostco.com/tools/compliance-matrix",
    }));
    expect(JSON.stringify(gtag.mock.calls)).not.toContain("private");
  });
});
