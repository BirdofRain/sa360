import type { Metadata } from "next";

import { PortalJourneyHome } from "@/components/client-portal/portal-journey-home";
import { loadTeamPortalPreviewHome } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Portal preview",
  description: "Read-only preview of what this client sees in the portal.",
};

export default async function TeamPortalPreviewHomePage({
  params,
}: {
  params: Promise<{ clientAccountId: string }>;
}) {
  const { clientAccountId } = await params;
  const home = await loadTeamPortalPreviewHome(clientAccountId);
  if (home.kind !== "ready") return null;
  return <PortalJourneyHome model={home.model} displayName={home.displayName} basePath={home.basePath} readOnly />;
}
