/** Only known campaign labels may enter analytics. No arbitrary URL values. */
const SOCIAL_SOURCES = ["linkedin", "reddit", "facebook", "instagram", "youtube", "tiktok", "threads"] as const;
export const GROWTH_SOURCES = [...SOCIAL_SOURCES, "partner", "newsletter", "github", "organic"] as const;
export const GROWTH_CAMPAIGNS = ["free-tools", "contractor-guides", "opportunity-sources", "bid_review_w01"] as const;
export const GROWTH_CONTENT = [
  "bid-scorecard", "capability-builder", "compliance-matrix", "quote-comparison",
  "bid-scorecard-demo", "capability-builder-demo", "compliance-matrix-demo", "quote-comparison-demo",
  "quotes_reel", "quotes_story", "visit_feed", "visit_story",
  "construction", "cleaning", "it-services", "sam-search", "quote-checklist",
] as const;

/** Generated links and consented page views use the same source mapping. */
export function campaignMedium(source: string) {
  if (SOCIAL_SOURCES.some(s => s === source)) return "social";
  if (source === "newsletter") return "email";
  if (source === "partner") return "referral";
  return "organic";
}

export type CampaignAttribution = { source?: string; campaign?: string; content?: string };
export function campaignAttribution(value: unknown): CampaignAttribution {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const out: CampaignAttribution = {};
  if (GROWTH_SOURCES.some(s => s === v.source)) out.source = v.source as string;
  if (GROWTH_CAMPAIGNS.some(s => s === v.campaign)) out.campaign = v.campaign as string;
  if (GROWTH_CONTENT.some(s => s === v.content)) out.content = v.content as string;
  return out;
}
export function attributionFromSearch(search: string): CampaignAttribution {
  const params = new URLSearchParams(search);
  return campaignAttribution({ source: params.get("utm_source"), campaign: params.get("utm_campaign"), content: params.get("utm_content") });
}
export function campaignUrl(path: string, source: typeof GROWTH_SOURCES[number], campaign: typeof GROWTH_CAMPAIGNS[number], content: typeof GROWTH_CONTENT[number]) {
  const url = new URL(path, "https://brostco.com");
  if (url.origin !== "https://brostco.com") throw new Error("Campaign links must point to BrostCo.");
  url.search = new URLSearchParams({ utm_source: source, utm_medium: campaignMedium(source), utm_campaign: campaign, utm_content: content }).toString();
  return url.href;
}
