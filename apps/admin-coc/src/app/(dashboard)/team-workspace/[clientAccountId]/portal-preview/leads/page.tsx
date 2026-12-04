import type { Metadata } from "next";

import { PortalLeadsResults } from "@/components/client-portal/portal-leads-results";
import { PortalLeadsStatusFilter } from "@/components/client-portal/portal-leads-status-filter";
import { PortalUnavailableState } from "@/components/client-portal/portal-unavailable-state";
import {
  firstPortalSearchParam,
  parsePortalLeadListStatus,
  portalLeadListApiStatus,
  portalLeadListPageSubtitle,
  type PortalLeadListFilters,
} from "@/lib/client-portal/portal-lead-list-status";
import { loadTeamPortalPreviewLeads } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Leads",
  description: "Leads delivered to this client’s account.",
};

export default async function TeamPortalPreviewLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientAccountId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { clientAccountId } = await params;
  const sp = await searchParams;
  const statusFilter = parsePortalLeadListStatus(firstPortalSearchParam(sp.status));
  const listFilters: PortalLeadListFilters = {
    q: firstPortalSearchParam(sp.q),
    from: firstPortalSearchParam(sp.from),
    to: firstPortalSearchParam(sp.to),
  };
  const requestedCursor =
    statusFilter === "delivered" ? firstPortalSearchParam(sp.cursor)?.trim() || undefined : undefined;
  const page = await loadTeamPortalPreviewLeads(clientAccountId, {
    status: portalLeadListApiStatus(statusFilter),
    q: listFilters.q,
    from: listFilters.from,
    to: listFilters.to,
    cursor: requestedCursor,
  });
  if (page.kind !== "ready") return null;

  return (
    <div className="space-y-4" data-lead-list-status={statusFilter} key={`${statusFilter}:${requestedCursor ?? ""}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Leads</h1>
          <p className="mt-1 text-sm text-slate-500">{portalLeadListPageSubtitle(statusFilter)}</p>
        </div>
        <PortalLeadsStatusFilter active={statusFilter} filters={listFilters} basePath={page.basePath} />
      </div>
      {page.error ? (
        <PortalUnavailableState
          title="Leads could not be loaded"
          hint="We could not load leads. Try again shortly, or contact your SA360 team."
        />
      ) : (
        <PortalLeadsResults
          statusFilter={statusFilter}
          filters={listFilters}
          leads={page.leads}
          nextCursor={page.nextCursor}
          basePath={page.basePath}
        />
      )}
    </div>
  );
}
