import type { ReactNode } from "react";

import { PortalAppFrame } from "@/components/client-portal/portal-app-frame";
import { TeamWorkspaceDisabled, TeamWorkspaceMessage } from "@/components/team-workspace/workspace-states";
import { loadTeamPortalPreviewShell, type TeamPortalPreviewBlock } from "@/lib/team-workspace/portal-preview";

export const dynamic = "force-dynamic";

export default async function TeamPortalPreviewLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ clientAccountId: string }>;
}) {
  const { clientAccountId } = await params;
  const shell = await loadTeamPortalPreviewShell(clientAccountId);
  if (shell.kind !== "ready") return <PreviewBlocked block={shell} />;
  return (
    <PortalAppFrame
      displayName={shell.displayName}
      basePath={shell.basePath}
      showSignOut={false}
      teamPreview={{ clientName: shell.displayName, exitHref: shell.exitHref }}
    >
      {children}
    </PortalAppFrame>
  );
}

function PreviewBlocked({ block }: { block: TeamPortalPreviewBlock }) {
  if (block.kind === "disabled") return <TeamWorkspaceDisabled />;
  if (block.kind === "forbidden") {
    return (
      <TeamWorkspaceMessage
        title="Admin session required"
        body="This session cannot read Team Workspace."
      />
    );
  }
  if (block.kind === "invalid_client" || block.kind === "not_found") {
    return (
      <TeamWorkspaceMessage
        title="Client not found"
        body="This client is not available in Team Workspace."
        retryHref="/team-workspace"
      />
    );
  }
  return (
    <TeamWorkspaceMessage
      title="Portal preview unavailable"
      body={block.message}
      retryHref="/team-workspace"
    />
  );
}
