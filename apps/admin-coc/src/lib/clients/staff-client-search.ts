import {
  clientDirectoryHref,
  filterClientDirectory,
  CLIENT_FINDER_RESULT_LIMIT,
  normalizeClientSearchQuery,
  type ClientSearchMode,
} from "./client-directory-search.ts";
import type { ClientAccountListItem } from "./types.ts";

export const CLIENT_SEARCH_FORBIDDEN = "You do not have access to client search.";
export const CLIENT_SEARCH_UNAVAILABLE = "Clients could not be loaded.";

export type StaffClientSearchAccess =
  | { kind: "admin" }
  | { kind: "observer" }
  | { kind: "staff_workspace"; permissions: readonly string[] }
  | { kind: "staff_limited" }
  | { kind: "anonymous" };

export type StaffClientSearchHit = {
  clientAccountId: string;
  clientDisplayName: string;
  ghlLocationName: string | null;
  destinationSubaccountIdGhl: string | null;
  href: string;
};

export type StaffClientSearchResponse =
  | { ok: true; items: StaffClientSearchHit[]; total: number }
  | { ok: false; error: string };

export type StaffClientDirectoryLoad = {
  data: { items: ClientAccountListItem[] } | null;
  error: string | null;
};

export function clientSearchModeFromAccess(access: StaffClientSearchAccess): ClientSearchMode | null {
  if (access.kind === "admin") return "admin";
  if (access.kind === "staff_workspace" && access.permissions.includes("team_workspace")) return "workspace";
  return null;
}

function toHit(item: ClientAccountListItem, mode: ClientSearchMode): StaffClientSearchHit {
  return {
    clientAccountId: item.clientAccountId,
    clientDisplayName: item.clientDisplayName,
    ghlLocationName: item.ghlLocationName?.trim() || null,
    destinationSubaccountIdGhl: item.destinationSubaccountIdGhl,
    href: clientDirectoryHref(mode, item.clientAccountId),
  };
}

/**
 * Read-only search over the existing authorized client list.
 * Signed-out, observer, customer, and limited sessions never call `load`.
 */
export async function runStaffClientSearch(
  access: StaffClientSearchAccess,
  rawQuery: string,
  load: () => Promise<StaffClientDirectoryLoad>
): Promise<StaffClientSearchResponse> {
  const mode = clientSearchModeFromAccess(access);
  if (!mode) return { ok: false, error: CLIENT_SEARCH_FORBIDDEN };
  const query = normalizeClientSearchQuery(rawQuery);
  if (!query) return { ok: true, items: [], total: 0 };
  const loaded = await load();
  if (!loaded.data) {
    return { ok: false, error: loaded.error?.trim() || CLIENT_SEARCH_UNAVAILABLE };
  }
  const matches = filterClientDirectory(loaded.data.items, query);
  return {
    ok: true,
    total: matches.length,
    items: matches.slice(0, CLIENT_FINDER_RESULT_LIMIT).map((item) => toHit(item, mode)),
  };
}
