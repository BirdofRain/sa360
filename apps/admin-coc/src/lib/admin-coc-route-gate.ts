/**
 * Host + auth routing for admin-coc. Middleware is a thin NextResponse wrapper
 * around this module so the matrix can be unit-tested without NextRequest.
 *
 * Surfaces:
 * - Public marketing hosts (`SA360_PUBLIC_MARKETING_HOSTS`): 404 Admin C.O.C.
 * - Customer `/portal` and `/api/client-portal`: portal session
 * - Front Office: admin cookie, portal session, or explicit dev preview
 * - Remaining admin/operator routes: Admin C.O.C. password cookie
 *
 * `/action-center`, `/agent-workspace`, and `/api/agent-workspace/*` are
 * operator surfaces and use the Admin C.O.C. cookie — they are not public.
 * GHL iframe embedding still gets `frame-ancestors` CSP after a successful
 * admin allow; it does not skip the password gate.
 */

import {
  ADMIN_COC_ROLE_ADMIN,
  ADMIN_COC_ROLE_OBSERVER,
  canonicalSecurityPath,
  isObserverBffReadAllowed,
  isObserverDocumentPath,
  type AdminCocRole,
} from "./admin-coc-observer-access.ts";
import { isMetaReviewerWorkspacePath } from "./meta-reviewer-access.ts";
import { isUnauthenticatedPortalPath } from "./client-portal/portal-public-paths.ts";
import { isFrontOfficePath } from "./front-office/auth-edge.ts";
import { isMarketingOperatorDocumentPath } from "@sa360/shared/marketing-operator-access";
import {
  shouldBlockAdminOnPublicMarketingHost,
  shouldRewriteRootToPublicLanding,
} from "./public-site/marketing-hosts.ts";
import {
  isPublicMarketingPath,
  isPublicOnboardingPath,
  PUBLIC_MARKETING_LANDING_PATH,
  PUBLIC_REGISTER_PATH,
} from "./public-site/marketing-paths.ts";

export type AdminCocRouteGateInput = {
  pathname: string;
  search?: string;
  forwardedHost?: string | null;
  host?: string | null;
  marketingHostsEnv?: string | null;
  adminPasswordConfigured: boolean;
  hasAdminSession: boolean;
  /**
   * Signed-session role. Omitted + `hasAdminSession` means ADMIN so existing
   * callers keep full operator access. `SA360_OBSERVER` is allowlisted.
   */
  adminSessionRole?: AdminCocRole | null;
  /** HTTP method for BFF allowlisting. Omitted API calls fail closed for observers. */
  method?: string;
  /**
   * Signed `sa360_meta_reviewer_session` cookie. Never treated as an admin
   * session. When set without an admin session, only the Meta review workspace
   * is reachable.
   */
  hasMetaReviewerSession?: boolean;
  /**
   * Live staff Admin C.O.C. decision from the API. `none` is the default.
   * Middleware must not invent this from the cookie alone. `admin` is a
   * granted admin_coc session. `workspace` is a live staff session with
   * team_workspace and without admin_coc. `marketing` is marketing_operator
   * without admin_coc. `workspace_marketing` holds both. `limited` has neither.
   */
  staffAccess?: "admin" | "workspace" | "workspace_marketing" | "marketing" | "limited" | "none";
  hasValidPortalSession: boolean;
  clientPortalLiveConfigured: boolean;
  frontOfficeDevPreview: boolean;
  portalAccessQuery: boolean;
};

export type AdminCocRouteGateDecision =
  | { kind: "rewrite"; pathname: string }
  | { kind: "not-found" }
  | { kind: "allow"; attachAgentWorkspaceCsp: boolean }
  | { kind: "redirect"; pathname: string; next?: string }
  | { kind: "unauthorized" }
  | { kind: "forbidden"; surface: "api" | "document" | "reviewer" };

function requestedPath(pathname: string, search: string | undefined): string {
  return `${pathname}${search ?? ""}`;
}

export function isAgentWorkspaceDocumentPath(pathname: string): boolean {
  return pathname === "/agent-workspace" || pathname.startsWith("/agent-workspace/");
}

export function isTeamWorkspaceDocumentPath(pathname: string): boolean {
  const canonical = canonicalSecurityPath(pathname);
  return canonical === "/team-workspace" || canonical?.startsWith("/team-workspace/") === true;
}

export function isAdminCocOAuthCallbackPath(pathname: string): boolean {
  return (
    pathname === "/integrations/oauth/callback" ||
    pathname === "/integrations/ghl/oauth/callback"
  );
}

const STAFF_GOOGLE_AUTH_PATHS = new Set([
  "/staff",
  "/staff/google/start",
  "/staff/google/callback",
  "/staff/google/logout",
  "/staff/google/enroll/start",
  "/staff/google/enroll/callback",
  "/staff/google/enroll/complete",
]);

/** Exact staff sign-in paths. A prefix would let /staff/../login through. */
export function isStaffGoogleAuthPath(pathname: string): boolean {
  const canonical = canonicalSecurityPath(pathname);
  return canonical !== null && STAFF_GOOGLE_AUTH_PATHS.has(canonical);
}

export function isAdminCocLoginPath(pathname: string): boolean {
  return pathname === "/login" || pathname.startsWith("/login/");
}

/** DigitalOcean / platform liveness. Must not require an operator session. */
export function isAdminCocHealthPath(pathname: string): boolean {
  return pathname === "/api/health" || pathname === "/health";
}

function isClientPortalPath(pathname: string): boolean {
  return pathname === "/portal" || pathname.startsWith("/portal/");
}

function isClientPortalBffPath(pathname: string): boolean {
  return pathname === "/api/client-portal" || pathname.startsWith("/api/client-portal/");
}

function isMarketingDocument(pathname: string): boolean {
  const canonical = canonicalSecurityPath(pathname);
  return canonical != null && isMarketingOperatorDocumentPath(canonical);
}

function isAdminApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function isFrontOfficeLoginChooserPath(pathname: string): boolean {
  return (
    pathname === "/front-office/login-chooser" ||
    pathname.startsWith("/front-office/login-chooser/")
  );
}

function allow(attachAgentWorkspaceCsp = false): AdminCocRouteGateDecision {
  return { kind: "allow", attachAgentWorkspaceCsp };
}

export function isMetaReviewerAuthPath(pathname: string): boolean {
  const canonical = canonicalSecurityPath(pathname);
  return canonical === "/meta-review/login" || canonical === "/meta-review/logout";
}

/**
 * Reviewer sessions never fall through to portal, Front Office, or operator
 * routes. Other document and API paths are 403. A redirect would be rewritten
 * onto the internal dev host and could expose the operator login. Malformed
 * paths are 403 rather than rewritten onto an allowed path.
 */
function resolveMetaReviewerIsolation(
  input: AdminCocRouteGateInput
): AdminCocRouteGateDecision {
  const canonical = canonicalSecurityPath(input.pathname);
  if (!canonical) return { kind: "forbidden", surface: "reviewer" };
  if (isMetaReviewerWorkspacePath(canonical)) return allow(false);
  if (isAdminApiPath(canonical)) return { kind: "forbidden", surface: "api" };
  return { kind: "forbidden", surface: "reviewer" };
}

function resolvePortalGate(input: AdminCocRouteGateInput): AdminCocRouteGateDecision | null {
  const { pathname } = input;
  if (!isClientPortalPath(pathname) && !isClientPortalBffPath(pathname)) return null;
  if (!input.clientPortalLiveConfigured) return allow();
  if (isUnauthenticatedPortalPath(pathname)) return allow();
  if (input.hasValidPortalSession) return allow();
  if (pathname === "/portal" && input.portalAccessQuery) return allow();
  if (isClientPortalBffPath(pathname)) return { kind: "unauthorized" };

  const requested = requestedPath(pathname, input.search);
  return {
    kind: "redirect",
    pathname: "/portal/login",
    next: requested && requested !== "/portal/login" ? requested : undefined,
  };
}

function resolveFrontOfficeGate(input: AdminCocRouteGateInput): AdminCocRouteGateDecision | null {
  const { pathname } = input;
  if (!isFrontOfficePath(pathname)) return null;
  if (isFrontOfficeLoginChooserPath(pathname)) return allow();

  if (
    input.adminPasswordConfigured &&
    (input.staffAccess === "limited" ||
      input.staffAccess === "workspace" ||
      input.staffAccess === "workspace_marketing" ||
      input.staffAccess === "marketing") &&
    !input.hasAdminSession &&
    !input.hasValidPortalSession &&
    !input.frontOfficeDevPreview
  ) {
    const home =
      input.staffAccess === "workspace" || input.staffAccess === "workspace_marketing"
        ? "/team-workspace"
        : input.staffAccess === "marketing"
          ? "/marketing"
          : "/staff";
    return { kind: "redirect", pathname: home };
  }

  const authenticated =
    input.hasAdminSession ||
    input.hasValidPortalSession ||
    input.frontOfficeDevPreview ||
    input.staffAccess === "admin";
  if (authenticated) return allow();

  if (pathname.startsWith("/api/front-office")) return { kind: "unauthorized" };

  const requested = requestedPath(pathname, input.search);
  return {
    kind: "redirect",
    pathname: "/front-office/login-chooser",
    next: requested && requested !== "/front-office/login-chooser" ? requested : undefined,
  };
}

function resolveAdminPasswordGate(input: AdminCocRouteGateInput): AdminCocRouteGateDecision {
  const { pathname } = input;
  const attachAgentWorkspaceCsp = isAgentWorkspaceDocumentPath(pathname);

  if (isPublicOnboardingPath(pathname)) {
    if (input.clientPortalLiveConfigured && !input.hasValidPortalSession) {
      return { kind: "redirect", pathname: PUBLIC_REGISTER_PATH };
    }
    return allow();
  }

  if (isPublicMarketingPath(pathname)) return allow();
  if (isAdminCocLoginPath(pathname)) return allow();
  if (isMetaReviewerAuthPath(pathname)) return allow();
  if (isAdminCocHealthPath(pathname)) return allow();
  if (isAdminCocOAuthCallbackPath(pathname)) return allow();
  if (isStaffGoogleAuthPath(pathname)) return allow();

  if (!input.adminPasswordConfigured) return allow(attachAgentWorkspaceCsp);

  const role: AdminCocRole | null =
    input.adminSessionRole ?? (input.hasAdminSession ? ADMIN_COC_ROLE_ADMIN : null);

  if (input.staffAccess === "admin") return allow(attachAgentWorkspaceCsp);

  if (role === ADMIN_COC_ROLE_OBSERVER) {
    if (isObserverDocumentPath(pathname)) return allow(false);
    if (isAdminApiPath(pathname)) {
      const method = input.method ?? "";
      if (method && isObserverBffReadAllowed(method, pathname)) return allow(false);
      return { kind: "forbidden", surface: "api" };
    }
    return { kind: "forbidden", surface: "document" };
  }

  if (role === ADMIN_COC_ROLE_ADMIN) return allow(attachAgentWorkspaceCsp);

  if (input.staffAccess === "workspace" || input.staffAccess === "workspace_marketing") {
    if (isTeamWorkspaceDocumentPath(pathname)) return allow(false);
    if (input.staffAccess === "workspace_marketing" && isMarketingDocument(pathname)) return allow(false);
    if (isAdminApiPath(pathname)) return { kind: "forbidden", surface: "api" };
    return { kind: "redirect", pathname: "/team-workspace" };
  }

  if (input.staffAccess === "marketing") {
    if (isMarketingDocument(pathname)) return allow(false);
    if (isAdminApiPath(pathname)) return { kind: "forbidden", surface: "api" };
    return { kind: "redirect", pathname: "/marketing" };
  }

  if (input.staffAccess === "limited") {
    if (isAdminApiPath(pathname)) return { kind: "forbidden", surface: "api" };
    return { kind: "redirect", pathname: "/staff" };
  }

  if (isAdminApiPath(pathname)) return { kind: "unauthorized" };

  const requested = requestedPath(pathname, input.search);
  return {
    kind: "redirect",
    pathname: "/login",
    next: requested && requested !== "/" ? requested : undefined,
  };
}

/**
 * Fail closed for unknown admin/operator routes when the password gate is on.
 * Public marketing, portal, Front Office chooser, login, and OAuth callbacks stay reachable.
 */
export function resolveAdminCocRouteGate(
  input: AdminCocRouteGateInput
): AdminCocRouteGateDecision {
  const hostInput = {
    pathname: input.pathname,
    forwardedHost: input.forwardedHost,
    host: input.host,
    envRaw: input.marketingHostsEnv,
  };

  if (shouldRewriteRootToPublicLanding(hostInput)) {
    return { kind: "rewrite", pathname: PUBLIC_MARKETING_LANDING_PATH };
  }
  if (shouldBlockAdminOnPublicMarketingHost(hostInput)) {
    return { kind: "not-found" };
  }

  if (input.hasMetaReviewerSession && !input.hasAdminSession && input.staffAccess !== "admin") {
    return resolveMetaReviewerIsolation(input);
  }

  const portal = resolvePortalGate(input);
  if (portal) return portal;

  const frontOffice = resolveFrontOfficeGate(input);
  if (frontOffice) return frontOffice;

  return resolveAdminPasswordGate(input);
}
