"use server";

import { fetchAdminClients } from "@/lib/admin-api/server";
import { readAdminCocAccess } from "@/lib/admin-coc-session-guard";
import {
  runStaffClientSearch,
  type StaffClientSearchResponse,
} from "@/lib/clients/staff-client-search";

export async function searchStaffClients(rawQuery: string): Promise<StaffClientSearchResponse> {
  return runStaffClientSearch(await readAdminCocAccess(), rawQuery, () => fetchAdminClients());
}
