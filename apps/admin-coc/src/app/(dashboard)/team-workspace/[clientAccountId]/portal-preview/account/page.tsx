import type { Metadata } from "next";

import { refuseTeamPortalPreviewAccountAction } from "@/app/actions/team-portal-preview";
import { PortalAccountView } from "@/components/client-portal/portal-account-view";
import { PortalCompanySheetsCard } from "@/components/client-portal/portal-company-sheets-card";
import { loadTeamPortalPreviewAccount } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Account",
  description: "Read-only preview of this client’s account.",
};

export default async function TeamPortalPreviewAccountPage({
  params,
}: {
  params: Promise<{ clientAccountId: string }>;
}) {
  const { clientAccountId } = await params;
  const page = await loadTeamPortalPreviewAccount(clientAccountId);
  if (page.kind !== "ready") return null;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Account</h1>
        <p className="mt-1 text-sm text-slate-500">Your profile, lead focus, and what to do next.</p>
      </div>
      <PortalAccountView
        initialAccount={page.account}
        loginEmail={page.account.portalLoginEmail}
        accountUnavailable={page.accountUnavailable}
        readOnly
        saveActionImpl={refuseTeamPortalPreviewAccountAction}
        completeActionImpl={refuseTeamPortalPreviewAccountAction}
      />
      <PortalCompanySheetsCard
        destination={page.sheetsDestination}
        error={page.sheetsError}
        context="account"
      />
    </div>
  );
}
