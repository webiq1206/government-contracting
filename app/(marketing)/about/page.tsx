import { publicMetadata } from "@/lib/marketing/metadata";
import type { Metadata } from "next";
import Link from "next/link";
import {
  MarketingShell,
  PageIntro,
  SectionHeading,
  TrialCTA,
} from "@/components/marketing/site-shell";
export const metadata: Metadata = publicMetadata(
  "About BrostCo and its federal bid software",
  "BrostCo is an AI platform operated by BROSTCO HOLDINGS LLC for federal services contractors who need a more connected pursuit and bid workflow.",
  "/about",
);
export default function AboutPage() {
  return (
    <MarketingShell>
      <PageIntro path="/about"
        eyebrow="About BrostCo"
        title="Who runs BrostCo and what does it do?"
        copy="BrostCo is government contracting software operated by BROSTCO HOLDINGS LLC. Small and midsize federal services teams use it to review opportunities, coordinate subcontractors and prepare bids. Your team decides what to pursue, checks the work and submits the response."
      />
      <section className="bco-container bco-section bco-split">
        <SectionHeading title="What happens after you find a notice?">
          For a facilities contract, a team might check a site visit date, assign a reviewer and request
          pricing for floor care. Teams that perform all the work themselves can skip subcontractor outreach.
        </SectionHeading>
        <div>
          <p className="bco-lead">
            Start with the current solicitation and amendments. Check the source behind each AI-assisted draft, resolve missing prices and follow the buyer’s submission instructions.
          </p>
          <Link href="/platform" className="bco-text-link">
            Explore the platform ↗
          </Link>
          <p><Link href="/compare" className="bco-text-link">Compare software with a spreadsheet ↗</Link></p>
        </div>
      </section>
      <section className="bco-tinted">
        <div className="bco-container bco-section">
          <div className="bco-card-grid">
            <article className="bco-card">
              <p className="bco-kicker">Company</p>
              <h3>BROSTCO HOLDINGS LLC</h3>
              <p>
                The company operating BrostCo. For product, account, privacy, or
                security questions, reach our team directly.
              </p>
              <a href="mailto:hello@brostco.com" className="bco-text-link">
                hello@brostco.com ↗
              </a>
            </article>
            <article className="bco-card">
              <p className="bco-kicker">Product evidence</p>
              <h3>Explore before you commit</h3>
              <p>
                Use the interactive example and guided product walkthroughs to
                evaluate how BrostCo fits your process.
              </p>
              <Link href="/demo" className="bco-text-link">
                Open the product tour ↗
              </Link>
            </article>
            <article className="bco-card">
              <p className="bco-kicker">Clear expectations</p>
              <h3>Know what you control</h3>
              <p>
                Review how AI is used, which work depends on your setup, and
                what remains your team&apos;s responsibility.
              </p>
              <Link href="/security" className="bco-text-link">
                Security & data practices ↗
              </Link>
            </article>
          </div>
        </div>
      </section>
      <div className="bco-container bco-section">
        <p className="bco-note">
          BrostCo is a software provider. SAM.gov and agency portals remain the
          official sources for registration, opportunities, and submission
          requirements. BrostCo does not guarantee contract awards.
        </p>
      </div>
      <TrialCTA />
    </MarketingShell>
  );
}
