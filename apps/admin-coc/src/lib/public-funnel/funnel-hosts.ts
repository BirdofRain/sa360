/**
 * Host and path gate for the public funnel proof of concept.
 *
 * Reuses the marketing-host helpers for parsing and host normalization. The
 * funnel host allowlist is a separate variable so enabling a funnel host never
 * changes which hosts get the marketing rewrite.
 */

import { canonicalSecurityPath } from "../admin-coc-observer-access.ts";
import { normalizeRequestHost, parsePublicMarketingHosts } from "../public-site/marketing-hosts.ts";

export const PUBLIC_FUNNEL_HOSTS_ENV = "SA360_PUBLIC_FUNNEL_HOSTS";
export const FUNNEL_ENGINE_ENABLED_ENV = "SA360_FUNNEL_ENGINE_ENABLED";

export const PUBLIC_FUNNEL_PATH_PREFIX = "/funnel";
/** `/funnel/default` means "the default funnel of the request host". The engine resolves it. */
export const DEFAULT_FUNNEL_SEGMENT = "default";

/** Exact `"true"` only, matching the API flag and the repo's `*_ENABLED` convention. */
export function isFunnelEngineEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[FUNNEL_ENGINE_ENABLED_ENV] === "true";
}

export function parsePublicFunnelHosts(raw: string | undefined | null): string[] {
  return parsePublicMarketingHosts(raw);
}

export function isPublicFunnelHost(requestHost: string | null, envRaw: string | undefined | null): boolean {
  if (!requestHost) return false;
  return parsePublicFunnelHosts(envRaw).includes(requestHost);
}

export function isFunnelPath(pathname: string): boolean {
  return pathname === PUBLIC_FUNNEL_PATH_PREFIX || pathname.startsWith(`${PUBLIC_FUNNEL_PATH_PREFIX}/`);
}

export type PublicFunnelGateDecision =
  | { kind: "rewrite"; pathname: string }
  | { kind: "not-found" }
  | { kind: "allow"; funnelHost: true };

export type PublicFunnelGateInput = {
  pathname: string;
  forwardedHost?: string | null;
  host?: string | null;
  hostsEnvRaw?: string | null;
  engineEnabled?: boolean;
};

/**
 * Returns null when the request is not a funnel concern, so the existing
 * Admin C.O.C. and portal gates run unchanged.
 *
 * - Engine flag off: funnel paths and funnel hosts get a plain 404. Nothing new renders.
 * - Funnel path on a host that is not a funnel host: 404.
 * - Funnel host: `/` rewrites to the host default funnel, `/funnel/**` is allowed,
 *   and every other path (admin, portal, buyer, API) is a 404.
 */
export function resolvePublicFunnelGate(input: PublicFunnelGateInput): PublicFunnelGateDecision | null {
  const requestHost = normalizeRequestHost(input.forwardedHost, input.host);
  const onFunnelHost = isPublicFunnelHost(requestHost, input.hostsEnvRaw);
  const funnelPath = isFunnelPath(input.pathname);

  if (!onFunnelHost && !funnelPath) return null;
  if (!input.engineEnabled || !onFunnelHost) return { kind: "not-found" };

  const canonical = canonicalSecurityPath(input.pathname);
  if (canonical === null) return { kind: "not-found" };
  if (canonical === "/") {
    return { kind: "rewrite", pathname: `${PUBLIC_FUNNEL_PATH_PREFIX}/${DEFAULT_FUNNEL_SEGMENT}` };
  }
  if (isFunnelPath(canonical)) return { kind: "allow", funnelHost: true };
  return { kind: "not-found" };
}
