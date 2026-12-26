import { ContractorGuidePage } from "@/components/marketing/contractor-guide";
import { publicMetadata } from "@/lib/marketing/metadata";

export const metadata = publicMetadata(
  "Find and qualify Idaho government contracts",
  "Find Idaho state, local and federal contracts from official sources, then qualify each notice before you bid. See BrostCo pricing and compare options.",
  "/resources/idaho-government-contracts",
);
export default function Page() { return <ContractorGuidePage slug="idaho-government-contracts" />; }
