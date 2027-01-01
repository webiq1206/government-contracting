import { OpportunitySector } from "@/components/marketing/opportunity-sector";
import { publicMetadata } from "@/lib/marketing/metadata";
export const metadata = publicMetadata(
  "Find and qualify federal IT services contracts",
  "Find federal IT contracts on SAM.gov, then qualify security, labor, deliverable and submission rules before you bid. See BrostCo pricing and compare options.",
  "/contract-opportunities/it-services",
);
export default function Page() { return <OpportunitySector slug="it-services" />; }
