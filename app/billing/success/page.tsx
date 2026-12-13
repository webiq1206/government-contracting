import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { getOrganization } from "@/lib/organizations";
import { hasAccess } from "@/lib/billing/entitlements";
import { trackEvent } from "@/lib/analytics";
import { SessionLoadFailure } from "@/components/session-load-failure";
import { verifiedGa4Purchase } from "@/lib/billing/ga4-purchase";
import { Ga4PurchaseEvent } from "@/components/marketing/ga4-purchase";

export const dynamic = "force-dynamic";

export default async function BillingSuccessPage(
  props: {
    searchParams?: Promise<{ session_id?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const auth = await currentUser().then(
    (user) => ({ ok: true as const, user }),
    (error) => {
      console.error("[billing-success] session or organization could not be loaded:", error);
      return { ok: false as const, user: null };
    }
  );
  if (!auth.ok) return <SessionLoadFailure />;
  const user = auth.user;
  if (!user) redirect("/login");
  const purchase = user.organizationId && !user.impersonatedBy
    ? await verifiedGa4Purchase(searchParams?.session_id, user.organizationId)
    : null;
  let active = false;
  if (user.organizationId) {
    const org = await getOrganization(user.organizationId);
    active = Boolean(org && hasAccess(org) && org.subscription_status === "active" && org.stripe_subscription_id);
    if (active && !user.impersonatedBy) {
      await trackEvent({
        event: "onboarding_started",
        orgId: user.organizationId,
        userId: user.id,
        path: "/billing/success",
        meta: { session_id: searchParams?.session_id },
      });
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-surface px-4">
      {purchase && <Ga4PurchaseEvent purchase={purchase} />}
      <div className="card max-w-lg text-center">
        {!active ? (
          <>
            <p className="eyebrow">Billing</p>
            <h1 className="mt-2 font-display text-3xl text-foreground">Check your subscription</h1>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              We can’t confirm an active subscription for this account yet. If you just
              checked out, wait a moment and review your billing status before trying again.
            </p>
            <Link href="/settings/billing" className="btn-primary mt-6">Review billing</Link>
          </>
        ) : (
          <>
            <p className="eyebrow text-pursue">Subscription active</p>
            <h1 className="mt-2 font-display text-3xl text-foreground">
              Welcome to Brost Co
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              Your account is ready. Next, finish company setup so Brost Co can find
              matching opportunities and build your Today queue.
            </p>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
              <Link href="/settings/profile" className="btn-primary">
                Complete company profile
              </Link>
              <Link href="/today" className="btn-ghost">
                Go to Today
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

export const metadata = { robots: { index: false, follow: false, nocache: true } };
