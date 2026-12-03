import type { Metadata } from "next";
import Link from "next/link";

import { PortalLeadDetail } from "@/components/client-portal/portal-lead-detail";
import { PortalUnavailableState } from "@/components/client-portal/portal-unavailable-state";
import { parsePortalLeadId } from "@/lib/client-portal/portal-lead-detail";
import {
  firstPortalSearchParam,
  parsePortalLeadListStatus,
  portalLeadListPath,
} from "@/lib/client-portal/portal-lead-list-status";
import { portalSurfacePath } from "@/lib/client-portal/portal-surface";
import { loadTeamPortalPreviewLead, loadTeamPortalPreviewShell } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Lead",
  description: "Lead details for this client’s account.",
};

export default async function TeamPortalPreviewLeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ clientAccountId: string; leadId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { clientAccountId, leadId: rawId } = await params;
  const sp = await searchParams;
  const listStatus = parsePortalLeadListStatus(firstPortalSearchParam(sp.status));
  const leadId = parsePortalLeadId(rawId);
  const shell = await loadTeamPortalPreviewShell(clientAccountId);
  if (shell.kind !== "ready") return null;
  const backHref = portalSurfacePath(shell.basePath, portalLeadListPath(listStatus));

  if (!leadId) return <LeadNotFound backHref={backHref} />;

  const page = await loadTeamPortalPreviewLead(clientAccountId, leadId);
  if (page.kind === "missing" || page.kind !== "ready" && page.kind !== "unavailable") return <LeadNotFound backHref={backHref} />;
  if (page.kind === "unavailable") {
    return (
      <div className="space-y-4">
        <BackLink href={backHref} label="Back to Leads" />
        <PortalUnavailableState
          title="Lead could not be loaded"
          hint="We could not load this lead. Try again shortly, or contact your SA360 team."
        />
      </div>
    );
  }
  return <PortalLeadDetail lead={page.lead} listStatus={listStatus} basePath={page.basePath} />;
}

function LeadNotFound({ backHref }: { backHref: string }) {
  return (
    <div className="space-y-4">
      <BackLink href={backHref} label="Back to Leads" />
      <PortalUnavailableState
        title="Lead not found"
        hint="This lead is not on this account."
      />
    </div>
  );
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-10 items-center text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
    >
      {label}
    </Link>
  );
}
