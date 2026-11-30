/**
 * Least-privilege marketing operator contract.
 *
 * contractVersion: marketing_operator_access_v1
 *
 * Coordinates with the open week-49 marketing work without copying it:
 * - B01 scheduling drafts: lal_funnel_operator_settings_v1
 * - B02 Aged Vet landing copy: landing_content_v1, page key aged-vet-leads
 * - B04 funnel catalog and duplication plan: funnel_management_v1
 *   B04 names this permission `marketing_operator` and does not add the enum.
 *
 * This module decides which paths that permission may call. It does not grant
 * the permission, publish a page, or read a lead.
 */

export const MARKETING_OPERATOR_CONTRACT_VERSION = "marketing_operator_access_v1" as const;

/** StaffPermissionKey value. Not implied by team_workspace, team_manager, or team_operations. */
export const MARKETING_OPERATOR_PERMISSION = "marketing_operator" as const;

/** Exact `true` allows publish and rollback calls. Every other value denies them. */
export const MARKETING_OPERATOR_PUBLISH_FLAG = "SA360_MARKETING_OPERATOR_PUBLISH_ENABLED" as const;

export const MARKETING_OPERATOR_COORDINATED_CONTRACTS = {
  funnelManagement: "funnel_management_v1",
  funnelOperatorSettings: "lal_funnel_operator_settings_v1",
  landingContent: "landing_content_v1",
  landingPageKey: "aged-vet-leads",
  permission: MARKETING_OPERATOR_PERMISSION,
} as const;

export const MARKETING_OPERATOR_DOCUMENT_ROOT = "/marketing" as const;

const LANDING_PAGE = "/admin/v1/marketing/landing-pages/aged-vet-leads";
const SOURCE_FUNNEL_ID = "c[a-z0-9]{24}";

export const MARKETING_OPERATOR_CAPABILITIES = [
  "view_authorized_funnels",
  "manage_funnel_drafts",
  "edit_landing_content",
  "edit_scheduling_urls",
  "preview",
  "duplicate",
  "view_attribution",
  "view_performance",
] as const;

export type MarketingOperatorCapability = (typeof MARKETING_OPERATOR_CAPABILITIES)[number];

export const MARKETING_OPERATOR_DENIED = [
  "infrastructure_settings",
  "api_credentials",
  "billing",
  "client_lead_exports",
  "inventory_mutations",
  "delivery_activation",
  "staff_administration",
  "unrelated_client_data",
  "admin_coc",
] as const;

export type MarketingOperatorDenied = (typeof MARKETING_OPERATOR_DENIED)[number];

const READS = [
  /^\/admin\/v1\/marketing\/access$/,
  /^\/admin\/v1\/funnel-management\/catalog$/,
  new RegExp(`^${escapePath(LANDING_PAGE)}$`),
  new RegExp(`^${escapePath(LANDING_PAGE)}/published$`),
  new RegExp(`^/admin/v1/source-funnels/${SOURCE_FUNNEL_ID}/operator-settings$`),
];

const DRAFT_WRITES: Array<{ method: string; pattern: RegExp }> = [
  { method: "PUT", pattern: new RegExp(`^${escapePath(LANDING_PAGE)}/draft$`) },
  { method: "PUT", pattern: new RegExp(`^/admin/v1/source-funnels/${SOURCE_FUNNEL_ID}/operator-settings$`) },
  { method: "POST", pattern: /^\/admin\/v1\/funnel-management\/duplication-plan$/ },
];

const PUBLISH_WRITES: Array<{ method: string; pattern: RegExp }> = [
  { method: "POST", pattern: new RegExp(`^${escapePath(LANDING_PAGE)}/publish$`) },
  { method: "POST", pattern: new RegExp(`^${escapePath(LANDING_PAGE)}/rollback$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/source-funnels/${SOURCE_FUNNEL_ID}/operator-settings/publish$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/source-funnels/${SOURCE_FUNNEL_ID}/operator-settings/rollback$`) },
];

export function marketingOperatorPublishEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[MARKETING_OPERATOR_PUBLISH_FLAG] === "true";
}

/** Canonical operator documents. `/get-started` is the public site and is not included. */
export function isMarketingOperatorDocumentPath(canonicalPath: string): boolean {
  return (
    canonicalPath === MARKETING_OPERATOR_DOCUMENT_ROOT ||
    canonicalPath.startsWith(`${MARKETING_OPERATOR_DOCUMENT_ROOT}/`)
  );
}

/**
 * Admin API paths a marketing operator may call.
 * Publish and rollback stay closed unless the publish flag is exactly `true`.
 * Source-funnel confirm, reassign, association delete, client reads, and
 * delivery routes are absent.
 */
export function marketingOperatorApiAllowed(
  method: string,
  path: string,
  options: { publishEnabled: boolean }
): boolean {
  const pathname = marketingAdminPathname(path);
  if (!pathname) return false;
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") return READS.some((pattern) => pattern.test(pathname));
  if (DRAFT_WRITES.some((entry) => entry.method === upper && entry.pattern.test(pathname))) return true;
  if (!options.publishEnabled) return false;
  return PUBLISH_WRITES.some((entry) => entry.method === upper && entry.pattern.test(pathname));
}

export function marketingAdminPathname(path: string): string | null {
  const withoutQuery = path.split("?")[0] ?? "";
  if (!withoutQuery.startsWith("/admin/v1/") || withoutQuery.includes("..") || withoutQuery.includes("//")) {
    return null;
  }
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return null;
  }
  if (decoded !== withoutQuery || decoded.includes("..") || /\s/.test(decoded)) return null;
  return decoded;
}

function escapePath(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
