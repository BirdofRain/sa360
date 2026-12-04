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

export type StaffClientSearchIndexResponse =
  | { ok: true; items: StaffClientSearchHit[] }
  | { ok: false; error: string };

/** Fields the finder may return. Everything else on the directory row stays on the server. */
export const STAFF_CLIENT_SEARCH_HIT_KEYS = [
  "clientAccountId",
  "clientDisplayName",
  "ghlLocationName",
  "destinationSubaccountIdGhl",
  "href",
] as const;

export function projectStaffClientSearchHit(item: ClientAccountListItem, mode: ClientSearchMode): StaffClientSearchHit {
  return {
    clientAccountId: item.clientAccountId,
    clientDisplayName: item.clientDisplayName,
    ghlLocationName: item.ghlLocationName?.trim() || null,
    destinationSubaccountIdGhl: item.destinationSubaccountIdGhl?.trim() || null,
    href: clientDirectoryHref(mode, item.clientAccountId),
  };
}

/**
 * One authorized directory read, projected to finder fields.
 * Signed-out, observer, customer, and limited sessions never call `load`.
 * The caller filters this index locally instead of repeating the read per keystroke.
 */
export async function loadStaffClientSearchIndex(
  access: StaffClientSearchAccess,
  load: () => Promise<StaffClientDirectoryLoad>
): Promise<StaffClientSearchIndexResponse> {
  const mode = clientSearchModeFromAccess(access);
  if (!mode) return { ok: false, error: CLIENT_SEARCH_FORBIDDEN };
  const loaded = await load();
  if (!loaded.data) {
    return { ok: false, error: loaded.error?.trim() || CLIENT_SEARCH_UNAVAILABLE };
  }
  return {
    ok: true,
    items: loaded.data.items.map((item) => projectStaffClientSearchHit(item, mode)),
  };
}

/** Local finder page over an already loaded index. */
export function searchStaffClientIndex(
  items: readonly StaffClientSearchHit[],
  rawQuery: string
): StaffClientSearchResponse {
  const query = normalizeClientSearchQuery(rawQuery);
  if (!query) return { ok: true, items: [], total: 0 };
  const matches = filterClientDirectory(items, query);
  return {
    ok: true,
    total: matches.length,
    items: matches.slice(0, CLIENT_FINDER_RESULT_LIMIT),
  };
}
