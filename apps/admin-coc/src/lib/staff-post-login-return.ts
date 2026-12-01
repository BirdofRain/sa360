import { canonicalSecurityPath } from "./admin-coc-observer-access";
import { isStaffGoogleAuthPath, isTeamWorkspaceDocumentPath } from "./admin-coc-route-gate";
import { staffCapabilitiesLandingPath, type StaffCapabilities } from "./staff-admin-coc-decision";

export const STAFF_POST_LOGIN_RETURN_COOKIE = "sa360_staff_post_login";
export const STAFF_POST_LOGIN_RETURN_MAX_AGE = 10 * 60;

/**
 * A relative in-app path only. External URLs, protocol-relative paths, and auth
 * surfaces are rejected. Query strings and fragments are stripped.
 */
export function staffPostLoginReturnPath(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return null;
  const pathOnly = trimmed.split("#")[0]?.split("?")[0] ?? "";
  const canonical = canonicalSecurityPath(pathOnly);
  if (!canonical) return null;
  if (canonical === "/login" || canonical.startsWith("/portal")) return null;
  if (isStaffGoogleAuthPath(canonical)) return null;
  return canonical;
}

export function staffPostLoginLandingPath(
  access: StaffCapabilities["access"],
  returnTo: string | null | undefined
): "/" | "/team-workspace" | "/staff" | string {
  const fallback = staffCapabilitiesLandingPath(access);
  const validated = staffPostLoginReturnPath(returnTo ?? undefined);
  if (!validated) return fallback;
  if (access === "workspace") {
    return isTeamWorkspaceDocumentPath(validated) ? validated : fallback;
  }
  if (access === "limited") {
    return validated === "/staff" ? validated : fallback;
  }
  if (access !== "admin") return fallback;
  return validated;
}

export function buildStaffGoogleStartPath(next: string | undefined): string {
  const safe = staffPostLoginReturnPath(next);
  if (!safe) return "/staff/google/start";
  return `/staff/google/start?next=${encodeURIComponent(safe)}`;
}