/**
 * Client directory search over the authorized list already loaded by
 * `GET /admin/v1/clients`. Matching uses stored fields only.
 */

export const CLIENT_DIRECTORY_PAGE_SIZE = 25;
export const CLIENT_FINDER_RESULT_LIMIT = 12;
export const CLIENT_FINDER_DEBOUNCE_MS = 200;

export type ClientSearchMode = "admin" | "workspace";

export type ClientDirectorySearchable = {
  clientAccountId: string;
  clientDisplayName: string;
  ghlLocationName?: string | null;
  destinationSubaccountIdGhl?: string | null;
};

export function normalizeClientSearchQuery(value: string): string {
  return value.trim().slice(0, 200).toLocaleLowerCase();
}

export function isClientDirectoryPath(pathname: string): boolean {
  return pathname === "/clients";
}

/**
 * Header search is shown only where a result can open a page that role already
 * has. Observer, marketing, and other shells stay without the control.
 */
export function clientSearchModeForNavigation(navigation: string): ClientSearchMode | null {
  if (navigation === "admin") return "admin";
  if (navigation === "workspace") return "workspace";
  return null;
}

export function clientDirectoryHref(mode: ClientSearchMode, clientAccountId: string): string {
  const id = encodeURIComponent(clientAccountId.trim());
  return mode === "admin" ? `/clients/${id}` : `/team-workspace/${id}`;
}

export function clientMatchesDirectoryQuery(item: ClientDirectorySearchable, rawQuery: string): boolean {
  const needle = normalizeClientSearchQuery(rawQuery);
  if (!needle) return true;
  const fields = [
    item.clientDisplayName,
    item.clientAccountId,
    item.ghlLocationName,
    item.destinationSubaccountIdGhl,
  ];
  return fields.some((value) => typeof value === "string" && value.toLocaleLowerCase().includes(needle));
}

/** Keeps the directory order. An empty query returns every item. */
export function filterClientDirectory<T extends ClientDirectorySearchable>(
  items: readonly T[],
  rawQuery: string
): T[] {
  const needle = normalizeClientSearchQuery(rawQuery);
  if (!needle) return items.slice();
  return items.filter((item) => clientMatchesDirectoryQuery(item, needle));
}

export function paginateClientDirectory<T>(
  items: readonly T[],
  page: number,
  pageSize = CLIENT_DIRECTORY_PAGE_SIZE
): { page: number; pageCount: number; items: T[] } {
  const size = pageSize > 0 ? pageSize : CLIENT_DIRECTORY_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Number.isFinite(page) ? Math.min(Math.max(1, Math.floor(page)), pageCount) : 1;
  const start = (current - 1) * size;
  return { page: current, pageCount, items: items.slice(start, start + size) };
}

function firstParam(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" ? raw : "";
}

export function parseClientDirectorySearchParams(sp: {
  q?: string | string[];
  page?: string | string[];
}): { q: string; page: number } {
  const q = firstParam(sp.q).trim().slice(0, 200);
  const pageRaw = Number(firstParam(sp.page).trim());
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  return { q, page };
}

/** Preserves unrelated query params such as an existing status filter. */
export function clientDirectorySearchUrl(currentSearch: string, query: string, page: number): string {
  const params = new URLSearchParams(currentSearch.startsWith("?") ? currentSearch.slice(1) : currentSearch);
  const trimmed = query.trim().slice(0, 200);
  if (trimmed) params.set("q", trimmed);
  else params.delete("q");
  if (page > 1) params.set("page", String(page));
  else params.delete("page");
  const qs = params.toString();
  return qs ? `/clients?${qs}` : "/clients";
}
