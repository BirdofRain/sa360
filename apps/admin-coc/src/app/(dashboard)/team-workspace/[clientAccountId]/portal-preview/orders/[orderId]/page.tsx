import type { Metadata } from "next";
import Link from "next/link";

import { PortalOrderDetail } from "@/components/client-portal/portal-order-detail";
import { PortalUnavailableState } from "@/components/client-portal/portal-unavailable-state";
import { parsePortalOrderId } from "@/lib/client-portal/portal-order-detail";
import { portalSurfacePath } from "@/lib/client-portal/portal-surface";
import { loadTeamPortalPreviewOrder, loadTeamPortalPreviewShell } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Order",
  description: "Lead order details for this client’s account.",
};

export default async function TeamPortalPreviewOrderPage({
  params,
}: {
  params: Promise<{ clientAccountId: string; orderId: string }>;
}) {
  const { clientAccountId, orderId: rawId } = await params;
  const orderId = parsePortalOrderId(rawId);
  const shell = await loadTeamPortalPreviewShell(clientAccountId);
  if (shell.kind !== "ready") return null;
  const backHref = portalSurfacePath(shell.basePath, "/portal/orders");
  if (!orderId) return <OrderNotFound backHref={backHref} />;

  const page = await loadTeamPortalPreviewOrder(clientAccountId, orderId);
  if (page.kind === "missing" || (page.kind !== "ready" && page.kind !== "unavailable")) {
    return <OrderNotFound backHref={backHref} />;
  }
  if (page.kind === "unavailable") {
    return (
      <div className="space-y-4">
        <BackLink href={backHref} />
        <PortalUnavailableState
          title="Order could not be loaded"
          hint="We could not load this order. Try again shortly, or contact your SA360 team."
        />
      </div>
    );
  }
  return (
    <PortalOrderDetail
      order={page.order}
      displayName={page.displayName}
      linkedLeads={page.linked.leads}
      linkedLeadsError={page.linked.error}
      linkedLeadsHasMore={page.linked.hasMore}
      deliveries={page.deliveries}
      deliveriesError={page.deliveriesError}
      orderSheetsEvidence={page.sheetsEvidence}
      orderSheetsError={page.sheetsError}
      basePath={page.basePath}
      readOnly
    />
  );
}

function OrderNotFound({ backHref }: { backHref: string }) {
  return (
    <div className="space-y-4">
      <BackLink href={backHref} />
      <PortalUnavailableState title="Order not found" hint="This order is not on this account." />
    </div>
  );
}

function BackLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-10 items-center text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
    >
      Back to Orders
    </Link>
  );
}
