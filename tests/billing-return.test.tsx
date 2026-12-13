import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const mocks = vi.hoisted(() => ({ org: vi.fn(), track: vi.fn() }));
vi.mock("@/lib/auth", () => ({ currentUser: async () => ({ id: "tester", organizationId: "workspace" }) }));
vi.mock("@/lib/organizations", () => ({ getOrganization: mocks.org }));
vi.mock("@/lib/analytics", () => ({ trackEvent: mocks.track }));
vi.mock("@/lib/billing/ga4-purchase", () => ({ verifiedGa4Purchase: async () => null }));
import BillingSuccessPage from "../app/billing/success/page";
beforeEach(() => vi.clearAllMocks());

it.each([
  null,
  { subscription_status: "canceled", billing_exempt: true },
  { subscription_status: "trialing", stripe_subscription_id: "sub_test" },
  { subscription_status: "active", stripe_subscription_id: null },
  { subscription_status: "incomplete", stripe_subscription_id: "sub_test" },
  { subscription_status: "past_due", stripe_subscription_id: "sub_test" },
])("does not confirm a subscription on a return URL alone for %o", async (org) => {
  mocks.org.mockResolvedValue(org);
  const html = renderToStaticMarkup(await BillingSuccessPage({}));
  expect(html).toContain("/settings/billing");
  expect(html).not.toContain("Subscription active");
  expect(mocks.track).not.toHaveBeenCalled();
});

it("continues to setup for an active subscription", async () => {
  mocks.org.mockResolvedValue({ subscription_status: "active", stripe_subscription_id: "sub_test" });
  const html = renderToStaticMarkup(await BillingSuccessPage({}));
  expect(html).toContain("Subscription active");
  expect(html).toContain("/settings/profile");
  expect(mocks.track).toHaveBeenCalledTimes(1);
});
