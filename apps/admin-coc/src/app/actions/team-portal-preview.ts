"use server";

import { requireStaffWorkspacePermission } from "@/lib/admin-coc-session-guard";
import type { PortalAccountActionState } from "@/lib/client-portal/account-profile";

/** Account forms in staff preview never write. The staff member stays signed in as themselves. */
export async function refuseTeamPortalPreviewAccountAction(): Promise<PortalAccountActionState> {
  await requireStaffWorkspacePermission("team_workspace");
  return { ok: false, error: "Team preview is read-only." };
}
