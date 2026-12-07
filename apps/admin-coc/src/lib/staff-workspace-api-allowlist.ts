/**
 * Admin API paths a Google staff session may call after its permission check.
 * The admin API key is attached only when this returns true.
 * Delivery activation, correction, and command-center diagnostics are absent.
 */

const CLIENT_ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
const REQUEST_ID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const CAMPAIGN_ID = "c[a-z0-9]{24}";

const WORKSPACE_READS = [
  /^\/admin\/v1\/clients$/,
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/setup$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/onboarding$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/delivery-config$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/source-funnels$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/source-campaign-requests$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/ghl-destination-configuration$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/company-sheets-destination-configuration$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/external-webhook$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/onboarding-attribution/${REQUEST_ID}$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/account$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/lead-delivery$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/lead-delivery/${CLIENT_ID}$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/lead-orders$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/lead-orders/${CLIENT_ID}$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/portal-preview/lead-orders/${CLIENT_ID}/exports$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/sms-consent-status$`),
  new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/source-campaign-review$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns$`),
  new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns/${CAMPAIGN_ID}$`),
];

const SMS_WRITES: Array<{ method: string; pattern: RegExp }> = [
  { method: "POST", pattern: new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/sms-verbal-consent$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/sms-opt-in-link$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/team-workspace/clients/${CLIENT_ID}/sms-ghl-program-link$`) },
];

const MANAGER_WRITES: Array<{ method: string; pattern: RegExp }> = [
  { method: "POST", pattern: /^\/admin\/v1\/clients$/ },
  { method: "PATCH", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}$`) },
  { method: "PATCH", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/setup$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/source-campaign-requests$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/ghl-destination-configuration$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/company-sheets-destination-configuration$`) },
  { method: "PUT", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/external-webhook$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/external-webhook/preflight$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns/${CAMPAIGN_ID}$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns/${CAMPAIGN_ID}/source-bindings$`) },
  { method: "POST", pattern: new RegExp(`^/admin/v1/clients/${CLIENT_ID}/campaigns/${CAMPAIGN_ID}/destination-selection$`) },
];

export type WorkspaceApiPermission = "team_workspace" | "team_manager" | "team_operations";

export function staffWorkspaceAdminApiAllowed(
  permissions: readonly WorkspaceApiPermission[],
  method: string,
  path: string
): boolean {
  const pathname = adminPathname(path);
  if (!pathname) return false;
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    if (!permissions.includes("team_workspace")) return false;
    return WORKSPACE_READS.some((pattern) => pattern.test(pathname));
  }
  const smsWrite = SMS_WRITES.some((entry) => entry.method === upper && entry.pattern.test(pathname));
  if (smsWrite) return permissions.includes("team_workspace") || permissions.includes("team_manager");
  if (!permissions.includes("team_manager")) return false;
  return MANAGER_WRITES.some((entry) => entry.method === upper && entry.pattern.test(pathname));
}

function adminPathname(path: string): string | null {
  const withoutQuery = path.split("?")[0] ?? "";
  if (!withoutQuery.startsWith("/admin/v1/") || withoutQuery.includes("..") || withoutQuery.includes("//")) return null;
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return null;
  }
  if (decoded !== withoutQuery || decoded.includes("..") || /\s/.test(decoded)) return null;
  return decoded;
}
