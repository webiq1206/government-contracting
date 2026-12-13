import { publicMetadata } from "@/lib/marketing/metadata";
import type { Metadata } from "next";
import { ContactForm } from "@/components/marketing/contact-form";
import { MarketingShell, PageIntro } from "@/components/marketing/site-shell";

export const metadata: Metadata = publicMetadata(
  "Contact sales and support",
  "Send a message to the BrostCo team about the product, your account, privacy, or security. No account is required.",
  "/contact",
);

export default function ContactPage() {
  return (
    <MarketingShell>
      <div className="bco-container bco-contact-layout">
        <PageIntro
          path="/contact"
          eyebrow="Contact"
          title="Contact BrostCo"
          copy="Ask about BrostCo, your account, privacy or security. No account required."
        />
        <ContactForm />
      </div>
    </MarketingShell>
  );
}
