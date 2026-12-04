"use server";

import { fetchAdminClients } from "@/lib/admin-api/server";
import { AdminCocForbiddenError, readAdminCocAccess, requireStaffWorkspacePermission } from "@/lib/admin-coc-session-guard";
import {
  CLIENT_SEARCH_FORBIDDEN,
  loadStaffClientSearchIndex,
  type StaffClientSearchIndexResponse,
} from "@/lib/clients/staff-client-search";

/**
 * One projected client index for the header finder.
 * Admin and team_workspace staff may read it. Observer, customer, and signed-out sessions do not.
 */
export async function loadStaffClientSearchIndexAction(): Promise<StaffClientSearchIndexResponse> {
  try {
    await requireStaffWorkspacePermission("team_workspace");
  } catch (error) {
    // The action bundle and the guard can hold two copies of this class.
    const forbidden = error instanceof AdminCocForbiddenError || (error instanceof Error && error.name === "AdminCocForbiddenError");
    if (forbidden) return { ok: false, error: CLIENT_SEARCH_FORBIDDEN };
    throw error;
  }
  return loadStaffClientSearchIndex(await readAdminCocAccess(), () => fetchAdminClients());
}
