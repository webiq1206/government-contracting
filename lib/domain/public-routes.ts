/**
 * The public surface of this site, declared once.
 *
 * Four things need to agree about which pages a crawler may have: the XML
 * sitemap, robots.txt, the HTML sitemap page, and llms.txt. They did not.
 * `app/sitemap.ts` carried a hand-written list of four URLs and
 * `app/robots.ts` a hand-written list of thirteen disallowed prefixes, and the
 * app had grown to sixty-three page routes underneath both of them. Twenty-one
 * signed-in routes were absent from the disallow list, `/admin` and the
 * `/theme-qa` developer harness among them, and nothing anywhere would have
 * noticed a new public page never reaching the sitemap.
 *
 * So this module is the source, and all four read from it.
 *
 * Deliberately a declaration rather than a filesystem scan. Scanning
 * `app/**\/page.tsx` would be "live" in the wrong sense: it cannot tell a
 * marketing page from an auth-gated one, and defaulting either way is a
 * mistake with a real cost -- either the sitemap advertises the whole
 * application, or a genuinely public page silently never appears. What keeps
 * this honest instead is `tests/public-routes.test.ts`, which walks the app
 * directory and fails when a route is neither declared public here nor
 * covered by a disallow rule. A new page cannot be added without this file
 * being brought along.
 *
 * Pure declarations. The resource catalog contains no server dependencies.
 */

import { CONTRACTOR_GUIDES, GUIDES_UPDATED_ON } from "../marketing/resources";
import { FREE_TOOLS, TOOLS_UPDATED_ON } from "../marketing/free-tools";
import { OPPORTUNITY_SECTORS, SECTORS_UPDATED_ON } from "../marketing/opportunity-sectors";
import { lastVerifiedOn } from "../marketing/procurement-sources";

export type RouteGroup = "Product" | "Get started" | "Legal" | "Reference" | "Company";

export interface PublicRoute {
  /** Absolute path, no host, no trailing slash except the root. */
  path: string;
  /** Link text on the HTML sitemap. */
  label: string;
  /** One line saying what the page is for. Used on the sitemap and llms.txt. */
  summary: string;
  changeFrequency: "weekly" | "monthly" | "yearly";
  /** Relative to the rest of this list, which is all a priority means. */
  priority: number;
  group: RouteGroup;
  /**
   * ISO date of the last editorial change, for the sitemap's lastmod. Only
   * set where a real date exists: a hand-check date shown on the page, or the
   * day a page's content last changed. A process start or a deploy is not a
   * content update, and a lastmod that moves without the content moving
   * teaches a crawler to ignore it.
   */
  lastModified?: string;
}

/**
 * Every page a crawler is welcome to index, in the order a person would meet
 * them.
 */
export const PUBLIC_ROUTES: PublicRoute[] = [
  { path: "/tools", label: "Free contractor tools", summary: "Free bid decision, capability statement and proposal compliance worksheets with local downloads and no signup.", changeFrequency: "monthly", priority: 0.8, group: "Reference", lastModified: TOOLS_UPDATED_ON },
  ...FREE_TOOLS.map((tool): PublicRoute => ({ path: `/tools/${tool.slug}`, label: tool.title, summary: tool.description, changeFrequency: "monthly", priority: 0.8, group: "Reference", lastModified: tool.updatedOn })),
  { path: "/contract-opportunities", label: "Contract opportunity sources", summary: "Find official construction, cleaning and IT contracting sources and check whether an opportunity fits your business.", changeFrequency: "monthly", priority: 0.8, group: "Reference", lastModified: SECTORS_UPDATED_ON },
  ...OPPORTUNITY_SECTORS.map((sector): PublicRoute => ({ path: `/contract-opportunities/${sector.slug}`, label: sector.title, summary: sector.description, changeFrequency: "monthly", priority: 0.7, group: "Reference", lastModified: SECTORS_UPDATED_ON })),
  { path: "/resources", label: "Contractor resources", summary: "Official-source Idaho and Boise contracting guides and practical checklists for preparing government bids.", changeFrequency: "monthly", priority: 0.8, group: "Reference" },
  /**
   * Declared by hand rather than through CONTRACTOR_GUIDES, because it is not
   * a guide. It is a maintained register of buying authorities with its own
   * shape, its own JSON and CSV distributions at /data.json and /data.csv, and
   * a reuse licence, and flattening it into the guide catalog to save a line
   * here would have meant giving it a guide's prose-and-checklist structure.
   */
  {
    path: "/resources/idaho-procurement-sources",
    label: "Idaho public procurement sources",
    summary:
      "A maintained register of which Idaho authority advertises which public work, on which official bid source, and what each source leaves out. Free to cite, and available as JSON and CSV.",
    changeFrequency: "monthly",
    priority: 0.8,
    group: "Reference",
    lastModified: lastVerifiedOn(),
  },
  ...CONTRACTOR_GUIDES.map((guide): PublicRoute => ({
    path: `/resources/${guide.slug}`, label: guide.title, summary: guide.description,
    changeFrequency: "monthly", priority: 0.7, group: "Reference", lastModified: guide.updatedOn ?? GUIDES_UPDATED_ON,
  })),
  { path: "/platform", label: "Platform overview", summary: "How BrostCo connects opportunity discovery, requirement analysis, subcontractor coordination, and bid preparation.", changeFrequency: "monthly", priority: 0.8, group: "Product" },
  { path: "/ai", label: "How AI works", summary: "What AI reads and prepares, what depends on connected services and rules, and where your team reviews the work.", changeFrequency: "monthly", priority: 0.8, group: "Product" },
  { path: "/subcontractors", label: "Subcontractor coordination", lastModified: "2026-12-28", summary: "Compare two subcontractor quotes in a free bid leveling worksheet. See how BrostCo coordinates requests, replies and scope changes.", changeFrequency: "monthly", priority: 0.8, group: "Product" },
  { path: "/demo", label: "Product tour", summary: "Explore an interactive sample pursuit and watch guided product walkthroughs with captions and transcripts.", changeFrequency: "monthly", priority: 0.8, group: "Product" },
  { path: "/get-started", label: "Getting started", summary: "Prepare your company profile and the connections needed to review your first opportunity during the trial.", changeFrequency: "monthly", priority: 0.8, group: "Get started" },
  { path: "/security", label: "Security and data", summary: "Understand organization access, integration credentials, AI data flow, and responsibility for final review.", changeFrequency: "monthly", priority: 0.8, group: "Company" },
  { path: "/about", label: "About BrostCo", lastModified: "2026-12-28", summary: "BROSTCO HOLDINGS LLC operates BrostCo for federal services teams. Learn who controls outreach, review and final submission.", changeFrequency: "monthly", priority: 0.8, group: "Company" },
  {
    path: "/contact",
    label: "Contact",
    summary:
      "Send a message to the BrostCo team about the product, an account, privacy, or security. No account is required.",
    changeFrequency: "yearly",
    priority: 0.6,
    group: "Company",
    lastModified: "2026-10-24",
  },
  {
    path: "/",
    label: "Home",
    summary:
      "What BrostCo does: watches SAM.gov for matching work, scores each opportunity, supports optional subcontractor outreach, and prepares the bid package. Includes pricing, the workflow, a product film, and answers to common questions.",
    changeFrequency: "weekly",
    priority: 1,
    group: "Product",
  },
  {
    path: "/signup",
    label: "Start a free trial",
    summary:
      "Create an account. Every plan starts with a free 7-day trial that needs no credit card, and a no-card trial does not automatically become a paid subscription.",
    changeFrequency: "weekly",
    priority: 0.9,
    group: "Get started",
  },
  {
    path: "/compare",
    label: "Compare approaches", lastModified: "2026-12-28",
    summary:
      "Compare five ways to handle a government bid, including SAM.gov with spreadsheets and BrostCo. Test how each handles an amendment.",
    changeFrequency: "monthly",
    priority: 0.8,
    group: "Product",
  },
  {
    path: "/pricing-guide",
    label: "Pricing explained",
    summary:
      "What BrostCo costs monthly and annually, what the free trial includes, how separate service usage and eligible provider connections work, and how to work out whether it pays for itself on your bid volume.",
    changeFrequency: "monthly",
    priority: 0.8,
    group: "Product",
  },
  {
    path: "/sitemap",
    label: "Site map",
    summary:
      "Every public page on this site in one list, with a line on what each is for. The same list is served as /sitemap.xml for search crawlers and /llms.txt for AI answer engines.",
    changeFrequency: "monthly",
    priority: 0.2,
    group: "Reference",
  },
  {
    path: "/privacy",
    label: "Privacy Policy",
    summary:
      "What BrostCo collects, how it is used, who processes it, and how long it is kept.",
    changeFrequency: "yearly",
    priority: 0.3,
    group: "Legal",
  },
  {
    path: "/terms",
    label: "Terms of Service",
    summary: "The agreement covering use of the BrostCo application.",
    changeFrequency: "yearly",
    priority: 0.3,
    group: "Legal",
  },
];

/**
 * Sections of the home page worth their own entry on the HTML sitemap.
 *
 * Not sitemap.xml entries: a fragment is the same document to a crawler, and
 * listing four of them as separate URLs would claim four pages where there is
 * one. They earn a place on the HTML sitemap because a person scanning for
 * "pricing" wants a link that lands on pricing.
 */
export const HOME_SECTIONS: { hash: string; label: string; summary: string }[] = [
  { hash: "#industries", label: "Industries", summary: "Explore all broad industry sectors supported by company-profile discovery." },
  { hash: "#proof", label: "Product evidence", summary: "Explore the product, source material, activity history, and human review controls." },
  { hash: "#platform", label: "Platform", summary: "What the software does, part by part." },
  { hash: "#workflow", label: "How it works", summary: "Set up your company, connect services, and review the next action." },
  { hash: "#walkthrough", label: "Product tour", summary: "Explore sample workflows and guided product walkthroughs." },
  { hash: "#ai", label: "AI capabilities", summary: "How AI prepares work and where your team brings judgment." },
  { hash: "#pricing", label: "Pricing", summary: "What it costs, and what the trial includes." },
  { hash: "#faq", label: "Questions and answers", summary: "What it is, what it does not do, and who it is for." },
];

/**
 * Path prefixes no crawler should request, each with the reason.
 *
 * The reason is not decoration. Every one of these is either behind
 * authentication, a signed-out utility page with nothing to index, a
 * token-bearing URL, or a developer surface, and knowing which decides what
 * happens when somebody adds a route next to it.
 */
export const DISALLOWED_PREFIXES: { prefix: string; why: string }[] = [
  // The signed-in application. A crawler that requests these is redirected to
  // the login page, which spends crawl budget to arrive nowhere.
  { prefix: "/activity", why: "Private tenant activity history." },
  { prefix: "/today", why: "Signed-in application." },
  { prefix: "/workbench", why: "Signed-in application." },
  { prefix: "/pipeline", why: "Signed-in application." },
  { prefix: "/opportunities", why: "Signed-in application." },
  { prefix: "/opportunity", why: "Signed-in application, per-record." },
  { prefix: "/review", why: "Signed-in application." },
  { prefix: "/call-queue", why: "Signed-in application." },
  { prefix: "/communications", why: "Signed-in application." },
  { prefix: "/outreach", why: "Signed-in account outreach evidence." },
  { prefix: "/email-log", why: "Signed-in application." },
  { prefix: "/subs", why: "Signed-in application, per-record." },
  { prefix: "/contracts", why: "Signed-in application, per-record." },
  { prefix: "/compliance", why: "Signed-in application." },
  { prefix: "/authority", why: "Signed-in application." },
  { prefix: "/analytics", why: "Signed-in application." },
  { prefix: "/agents", why: "Signed-in application." },
  { prefix: "/automation", why: "Signed-in application." },
  { prefix: "/recap", why: "Signed-in application." },
  { prefix: "/search", why: "Signed-in application." },
  { prefix: "/more", why: "Signed-in application." },
  { prefix: "/feedback", why: "Signed-in application." },
  { prefix: "/how-it-works", why: "Signed-in help page." },
  { prefix: "/settings", why: "Signed-in application." },
  { prefix: "/admin", why: "Platform administration." },
  { prefix: "/billing/", why: "Post-checkout confirmation; needs a live Stripe session." },

  // Signed-out utility pages. Nothing to index, and indexing a password reset
  // form serves nobody.
  { prefix: "/login", why: "Signed-out utility page." },
  { prefix: "/setup", why: "Signed-out, and only reachable on a fresh install." },
  { prefix: "/forgot-password", why: "Signed-out utility page." },
  { prefix: "/reset-password", why: "Signed-out, and needs a live token." },
  { prefix: "/invite", why: "Signed-out, and needs a live invitation token." },

  // Token-bearing URLs. Both also send noindex on the page itself; this keeps
  // a crawler from requesting them at all.
  { prefix: "/vendor/", why: "The subcontractor's own upload page, reached by token." },
  { prefix: "/d/", why: "Signed document links, reached by token." },

  // Not pages.
  { prefix: "/api/", why: "JSON endpoints." },
  { prefix: "/theme-qa", why: "A palette harness for developers, not a product page." },
];

export type Crawlability = "public" | "disallowed" | "unclassified";

/**
 * Whether a route may be crawled, or is not covered either way.
 *
 * `unclassified` is the answer that matters: it means somebody added a page
 * and neither list knows about it, which is the state both hand-written lists
 * were in. The test treats it as a failure.
 */
export function crawlability(route: string): Crawlability {
  if (PUBLIC_ROUTES.some((r) => r.path === route)) return "public";
  if (DISALLOWED_PREFIXES.some((d) => route === d.prefix || route.startsWith(d.prefix))) {
    return "disallowed";
  }
  return "unclassified";
}

/**
 * AI answer-engine crawlers, named one at a time.
 *
 * Leaving these to `User-agent: *` is not the same as allowing them. Where a
 * wildcard block reads as restrictive, a cautious crawler can decline to
 * fetch at all, and the site is then absent from AI answers however well the
 * pages are written. Naming each one and allowing the public surface removes
 * the ambiguity.
 *
 * To opt out of AI training or AI answers, move a name out of this list and
 * disallow it explicitly rather than deleting it, so the choice is visible.
 */
export const AI_CRAWLERS = [
  // OpenAI: training, ChatGPT search index, and user-initiated fetches.
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  // Anthropic: training, Claude's search index, and user-initiated fetches.
  // "anthropic-ai" and "Claude-Web" are older tokens kept for crawlers that
  // still announce them.
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "anthropic-ai",
  "Claude-Web",
  // Perplexity: index and user-initiated fetches.
  "PerplexityBot",
  "Perplexity-User",
  // Google's AI training control (Search itself is Googlebot, under *).
  "Google-Extended",
  // Other answer engines and assistants that publish a token.
  "DuckAssistBot",
  "Applebot",
  "Amazonbot",
  "meta-externalagent",
  "CCBot",
] as const;

/** The paths robots.txt allows: the public surface, and nothing else. */
export function allowedPaths(): string[] {
  return PUBLIC_ROUTES.map((r) => r.path);
}

/** The prefixes robots.txt disallows. */
export function disallowedPaths(): string[] {
  return DISALLOWED_PREFIXES.map((d) => d.prefix);
}

/** Absolute URL for a public path, given the site's origin. */
export function absoluteUrl(siteUrl: string, path: string): string {
  const origin = siteUrl.replace(/\/+$/, "");
  return path === "/" ? origin : `${origin}${path}`;
}
