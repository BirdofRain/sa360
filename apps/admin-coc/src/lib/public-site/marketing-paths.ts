/** Public Aged Vet Leads marketing + first-run setup routes. */

import { isNativeFunnelPublicPath } from "@sa360/shared";

import { isNativeFunnelPublicRenderingEnabled } from "./native-funnel-flag.ts";

export const PUBLIC_MARKETING_LANDING_PATH = "/get-started";
export const PUBLIC_REGISTER_PATH = "/get-started/register";
export const PUBLIC_SETUP_PATH = "/get-started/setup";

function normalizePublicPath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "") || "/";
  }
  return pathname;
}

export function isPublicMarketingPath(pathname: string): boolean {
  const normalized = normalizePublicPath(pathname);
  return (
    normalized === PUBLIC_MARKETING_LANDING_PATH ||
    normalized.startsWith(`${PUBLIC_MARKETING_LANDING_PATH}/`)
  );
}

/** First-run onboarding after public register. Requires a portal session. */
export function isPublicOnboardingPath(pathname: string): boolean {
  return normalizePublicPath(pathname) === PUBLIC_SETUP_PATH;
}

export function isPublicUnauthenticatedMarketingPath(pathname: string): boolean {
  return isPublicMarketingPath(pathname) && !isPublicOnboardingPath(pathname);
}

/**
 * Native `/f/{slug}` funnel pages, allowed only while the public rendering
 * flag is exactly "true". With the flag off this is always false, so the path
 * is not reachable on a public marketing hostname.
 */
export function isNativeFunnelAllowedPath(
  pathname: string,
  enabled: boolean = isNativeFunnelPublicRenderingEnabled()
): boolean {
  if (!enabled) return false;
  return isNativeFunnelPublicPath(normalizePublicPath(pathname));
}

/**
 * Paths that may be served on a public marketing hostname.
 * Admin C.O.C., Front Office, and Agent Workspace stay on the App Platform host.
 */
export function isPublicHostnameAllowedPath(pathname: string): boolean {
  const normalized = normalizePublicPath(pathname);
  if (normalized === "/") return true;
  if (isPublicMarketingPath(normalized)) return true;
  if (isNativeFunnelAllowedPath(normalized)) return true;
  if (normalized === "/portal" || normalized.startsWith("/portal/")) return true;
  if (normalized === "/api/client-portal" || normalized.startsWith("/api/client-portal/")) {
    return true;
  }
  return false;
}
