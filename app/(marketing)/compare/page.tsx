import { publicMetadata } from "@/lib/marketing/metadata";
import type { Metadata } from "next";
import Link from "next/link";
import {
  MarketingShell,
  PageIntro,
  SectionHeading,
  TrialCTA,
  FAQ,
} from "@/components/marketing/site-shell";
import { faqPageSchema, jsonLdGraph, jsonLdString } from "@/lib/marketing/schema";
import { planPrice, TRIAL_DAYS } from "@/lib/billing/catalog";

export const metadata: Metadata = publicMetadata(
  "BrostCo vs HigherGov and SAM.gov alternatives",
  "Compare BrostCo with HigherGov, GovTribe and SAM.gov. See published prices, workflow fit, and when each option is the better choice for a small GovCon team.",
  "/compare",
);

const standardMonthly = planPrice("standard", "month").amountUsd;
const standardAnnual = planPrice("standard", "year").amountUsd;

const matrix = [
  [
    "Primary job",
    "Pursuit workflow after a match: analysis, quotes, bid prep",
    "Market intelligence, forecasts, awards, labor pricing",
    "Official federal notices and entity registration",
  ],
  [
    "Published price",
    `Standard $${standardMonthly}/month or $${standardAnnual.toLocaleString("en-US")}/year, plus separate usage`,
    "Starter $500/year for 1 user. Standard $2,500/year for up to 10 users",
    "Free public source",
  ],
  [
    "Trial",
    `${TRIAL_DAYS} days free, no credit card required`,
    "See HigherGov for current trial terms",
    "No trial. SAM.gov is the official system",
  ],
  [
    "Best when",
    "A small team needs one connected pursuit record",
    "The gap is search, alerts and market research",
    "You need the official notice, registration or submission channel",
  ],
] as const;

const faq = [
  [
    "How is BrostCo different from HigherGov?",
    "HigherGov is built for government market intelligence: opportunities, forecasts, awards and labor pricing. BrostCo is built for the pursuit after a match, including requirement review, subcontractor coordination and bid preparation. Your team still reviews and submits.",
  ],
  [
    "Is BrostCo a SAM.gov alternative?",
    "No. SAM.gov remains the official source for federal opportunities and registration. BrostCo and other commercial tools sit beside SAM.gov. They do not replace the official notice or the submission channel.",
  ],
  [
    "What do HigherGov and GovTribe publish for price?",
    "Checked December 19, 2026: HigherGov Starter is $500 a year for one user and Standard is $2,500 a year for up to 10 users. GovTribe is $1,900 per seat per year for one seat, and GovTribe Pro is $2,100. BrostCo Standard is $497 a month or $3,479 a year, plus separate service usage.",
  ],
  [
    "When should a small team keep using SAM.gov and spreadsheets?",
    "If you bid rarely, SAM.gov plus a simple tracker may be enough. Compare any subscription with the hours you expect to save. Software also complements a capture specialist. It does not replace judgment or relationships.",
  ],
] as const;

export default function ComparePage() {
  return (
    <MarketingShell>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdString(jsonLdGraph([faqPageSchema(faq)])) }}
      />
      <PageIntro path="/compare"
        eyebrow="Compare approaches"
        title="BrostCo vs HigherGov and SAM.gov alternatives"
        copy="Use this page when you are choosing how a small team finds work and runs a pursuit. SAM.gov stays the official federal source. HigherGov and GovTribe focus on market intelligence. BrostCo focuses on the work after a match."
      />
      <section className="bco-container bco-section">
        <SectionHeading
          eyebrow="BrostCo vs HigherGov"
          title="Compare the job, the published price, and the fit."
        >
          Prices below are the public figures on each vendor page, checked
          December 19, 2026. Confirm current terms on the vendor site before you
          buy. BrostCo service usage is separate from the subscription.
        </SectionHeading>
        <div
          className="bco-table-wrap"
          role="region"
          aria-label="Comparison of BrostCo, HigherGov and SAM.gov, horizontally scrollable"
          tabIndex={0}
        >
          <table className="bco-table">
            <caption>
              High-intent comparison for small GovCon teams. Scroll horizontally
              on a small screen.
            </caption>
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">BrostCo</th>
                <th scope="col">HigherGov</th>
                <th scope="col">SAM.gov</th>
              </tr>
            </thead>
            <tbody>
              {matrix.map(([question, brostco, highergov, sam]) => (
                <tr key={question}>
                  <th scope="row">{question}</th>
                  <td>{brostco}</td>
                  <td>{highergov}</td>
                  <td>{sam}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="bco-tinted">
        <div className="bco-container bco-section">
          <SectionHeading
            eyebrow="SAM.gov alternatives 2026"
            title="What people usually mean by a SAM.gov alternative."
          >
            SAM.gov is free and official. Commercial tools add search, alerts,
            intelligence or pursuit workflow. They are alternatives to manual
            searching, not replacements for SAM.gov.
          </SectionHeading>
          <div className="bco-card-grid">
            <article className="bco-card">
              <h3>Stay on SAM.gov when</h3>
              <p>
                You need the official notice, attachments, amendments, entity
                registration or the required submission channel. Every serious
                pursuit still starts and ends there.
              </p>
            </article>
            <article className="bco-card">
              <h3>Look at HigherGov or GovTribe when</h3>
              <p>
                Your main gap is finding and researching opportunities, awards,
                forecasts and contacts. HigherGov Standard is $2,500 a year for
                up to 10 users. GovTribe starts at $1,900 per seat per year.
              </p>
            </article>
            <article className="bco-card">
              <h3>Look at BrostCo when</h3>
              <p>
                You already need help after discovery: reading the solicitation,
                coordinating subcontractors, tracking quotes and preparing a bid
                for human review. See{" "}
                <Link href="/pricing">published BrostCo pricing</Link>.
              </p>
            </article>
          </div>
        </div>
      </section>
      <section className="bco-container bco-section bco-split">
        <SectionHeading
          eyebrow="A practical fit check"
          title="Choose BrostCo if / Choose HigherGov if"
        />
        <div>
          <h3>Choose BrostCo if</h3>
          <ul className="bco-check-list">
            <li>You pursue federal services work regularly.</li>
            <li>Subcontractor sourcing and quote follow-up consume time.</li>
            <li>You want published subscription pricing and a {TRIAL_DAYS}-day no-card trial.</li>
            <li>Your team will review outputs and submit the bid.</li>
          </ul>
          <h3>Choose HigherGov if</h3>
          <ul className="bco-check-list">
            <li>You mainly need market intelligence, forecasts and award history.</li>
            <li>You want one annual price for a small research team.</li>
            <li>Labor pricing, M&A data or a vendor people database is the gap.</li>
            <li>You already have a separate process for quotes and bid assembly.</li>
          </ul>
          <div className="bco-note">
            <strong>A simpler process may be enough</strong>
            <p>
              If you bid rarely or only need alerts, compare the subscription
              and service costs with the time you expect to save.
            </p>
            <Link href="/pricing#value" className="bco-text-link">
              Estimate the value for your workload ↗
            </Link>
          </div>
        </div>
      </section>
      <section className="bco-container bco-section bco-faq-section">
        <SectionHeading title="Comparison questions." />
        <FAQ items={faq} />
      </section>
      <TrialCTA title="Evaluate it with your next real pursuit." />
    </MarketingShell>
  );
}
