import Link from "next/link";
import { MarketingShell, PageIntro, TrialCTA } from "./site-shell";
import { FREE_TOOLS } from "@/lib/marketing/free-tools";
import "./free-tools.css";
import { jsonLdGraph, jsonLdString, organizationRef, organizationSchema, siteUrl } from "@/lib/marketing/schema";
export function FreeToolPage({ slug, children }: { slug: typeof FREE_TOOLS[number]["slug"]; children: React.ReactNode }) {
  const tool = FREE_TOOLS.find(t => t.slug === slug)!;
  const site = siteUrl();
  const schema = jsonLdGraph([
    organizationSchema(site),
    { "@type": "WebApplication", "@id": `${site}/tools/${slug}#tool`, name: tool.title, description: tool.description, applicationCategory: "BusinessApplication", operatingSystem: "Web browser", browserRequirements: "Requires JavaScript", url: `${site}/tools/${slug}`, isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" }, publisher: organizationRef(site) },
  ]);
  return <MarketingShell><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(schema) }} /><div className="bco-worksheet-intro"><PageIntro eyebrow="Free contractor tools" title={tool.title} copy={tool.description} path={`/tools/${slug}`} parent={{ label: "Free tools", href: "/tools" }} />
      <a className="bco-worksheet-start" href="#worksheet">Go to worksheet <span aria-hidden="true">↓</span></a>
    </div>
    <section className="bco-container bco-tool-section">
      <p className="bco-tool-privacy">Free to use. No signup. No AI usage charges. Form entries stay in your browser tab.</p>
      {slug === "compliance-matrix" && (<p className="bco-matrix-intro">
        Enter each requirement in the buyer’s words. Record its source and
        amendment so the reviewer can check it.
      </p>)}
      <div id="worksheet" tabIndex={-1}>{children}</div>
      <p className="bco-tool-related">
        {slug === "compliance-matrix" ? <Link href="/resources/proposal-compliance-matrix">Expand this worksheet into an eight-column compliance matrix</Link>
          : slug === "bid-no-bid" ? <Link href="/resources/government-bid-no-bid-checklist">Check eligibility before scoring a bid</Link>
          : <Link href="/resources/sam-gov-opportunity-search">Find federal notices that match your capabilities</Link>}
      </p>
      <p className="bco-tool-related"><Link href="/tools">All free tools</Link> · <Link href="/resources">Contracting guides</Link> · <Link href="/contract-opportunities">Find official opportunity sources</Link></p>
    </section><TrialCTA title="Keep the whole pursuit organized." /></MarketingShell>;
}
