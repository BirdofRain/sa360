import type { Metadata } from "next";

import { PortalOrdersList } from "@/components/client-portal/portal-orders-list";
import { PortalUnavailableState } from "@/components/client-portal/portal-unavailable-state";
import { loadTeamPortalPreviewOrders } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Orders",
  description: "Lead order status for this client’s account.",
};

export default async function TeamPortalPreviewOrdersPage({
  params,
}: {
  params: Promise<{ clientAccountId: string }>;
}) {
  const { clientAccountId } = await params;
  const page = await loadTeamPortalPreviewOrders(clientAccountId);
  if (page.kind !== "ready") return null;
  return (
    <div className="space-y-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Orders</h1>
        <p className="mt-1 text-sm text-slate-500">
          Lead orders for your account, including payment and delivery status.
        </p>
      </div>
      {page.error ? (
        <PortalUnavailableState
          title="Orders could not be loaded"
          hint="We could not load your order list. Try again shortly, or contact your SA360 team."
        />
      ) : (
        <PortalOrdersList orders={page.orders} displayName={page.displayName} basePath={page.basePath} />
      )}
    </div>
  );
}
