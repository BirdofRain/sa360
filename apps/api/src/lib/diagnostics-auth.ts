import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ADMIN_KEY_HEADER, verifyAdminApiKey } from "./admin-auth.js";
import {
  auditKeyIsDistinctFromAdminKeys,
  credentialsMatch,
  getProvenanceAuditReadonlyKey,
  timingSafeTokenEqual,
} from "./provenance-audit-auth.js";
import {
  createFixedWindowRateLimiter,
  type RateLimiter,
} from "../services/delivery-diagnostics/limits.js";

/**
 * Scoped, read-only diagnostics credential.
 *
 * `x-sa360-diagnostics-key` is compared against `SA360_DIAGNOSTICS_READ_KEY`. It is not an
 * administrator identity: nothing here sets an admin principal, and `verifyAdminApiKey` never
 * reads this header, so the credential cannot authorize any route that is not named in
 * `DIAGNOSTICS_ROUTE_ALLOWLIST`.
 */
export const DIAGNOSTICS_KEY_HEADER = "x-sa360-diagnostics-key";
export const DIAGNOSTICS_KEY_ENV = "SA360_DIAGNOSTICS_READ_KEY";
export const DIAGNOSTICS_KEY_MIN_LENGTH = 24;
export const DIAGNOSTICS_KEY_MAX_LENGTH = 256;
const HEADER_SAFE_TOKEN = /^[A-Za-z0-9._~+/=-]+$/;

/** Failed guesses from one client address before further bad guesses get 429. */
export const DIAGNOSTICS_FAILED_ATTEMPT_LIMIT = { max: 10, windowMs: 60_000 } as const;
/** Ceiling on successful scoped reads, shared across all callers of the credential. */
export const DIAGNOSTICS_SCOPED_READ_LIMIT = { max: 20, windowMs: 60_000 } as const;
export const DIAGNOSTICS_SCOPED_MAX_CONCURRENT = 1;
/** The scoped credential reads the 24 hour window only. Seven-day reads need an administrator. */
export const DIAGNOSTICS_SCOPED_WINDOWS = ["24h"] as const;
export const DIAGNOSTICS_SCOPED_MAX_RUN_PAGE = 25;

export type DiagnosticsRouteId =
  | "summary"
  | "ghl_runs"
  | "ghl_run_detail"
  | "operational_health_snapshot";

export type DiagnosticsRouteGrant = {
  readonly id: DiagnosticsRouteId;
  readonly method: "GET";
  /** The route pattern as registered, including the `/admin/v1` prefix. */
  readonly pattern: string;
};

/**
 * The complete set of operations the scoped credential may perform. Matching is exact on the
 * registered route pattern and method. There is no prefix match, no wildcard, and no
 * "every GET".
 */
export const DIAGNOSTICS_ROUTE_ALLOWLIST: readonly DiagnosticsRouteGrant[] = Object.freeze([
  { id: "summary", method: "GET", pattern: "/admin/v1/delivery-diagnostics/summary" },
  { id: "ghl_runs", method: "GET", pattern: "/admin/v1/delivery-diagnostics/ghl-runs" },
  { id: "ghl_run_detail", method: "GET", pattern: "/admin/v1/delivery-diagnostics/ghl-runs/:runId" },
  { id: "operational_health_snapshot", method: "GET", pattern: "/admin/v1/operational-health/snapshot" },
]);

export type DiagnosticsPrincipal =
  | { kind: "admin" }
  | { kind: "diagnostics_read"; scope: "diagnostics:read"; routeId: DiagnosticsRouteId };

export type DiagnosticsKeyPolicy =
  | { usable: true }
  | { usable: false; reason: "unset" | "too_short" | "too_long" | "bad_characters" | "matches_other_credential" };

function headerValue(request: FastifyRequest, name: string): string | null {
  const raw = request.headers[name];
  if (raw === undefined) return null;
  const first = Array.isArray(raw) ? raw.join(", ") : raw;
  return typeof first === "string" ? first.trim() : "";
}

export function getDiagnosticsReadKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[DIAGNOSTICS_KEY_ENV]?.trim();
  return value || undefined;
}

/** True when the string could be a credential of the accepted shape. Says nothing about validity. */
export function diagnosticsKeyHasValidShape(value: string): boolean {
  return (
    value.length >= DIAGNOSTICS_KEY_MIN_LENGTH &&
    value.length <= DIAGNOSTICS_KEY_MAX_LENGTH &&
    HEADER_SAFE_TOKEN.test(value)
  );
}

/**
 * The configured credential must have the accepted shape and must not be a copy of an
 * administrator key or of the provenance audit key. An unusable credential means the scoped
 * lane is closed. It never falls back to another credential.
 */
export function evaluateDiagnosticsKeyPolicy(env: NodeJS.ProcessEnv = process.env): DiagnosticsKeyPolicy {
  const key = getDiagnosticsReadKey(env);
  if (!key) return { usable: false, reason: "unset" };
  if (key.length < DIAGNOSTICS_KEY_MIN_LENGTH) return { usable: false, reason: "too_short" };
  if (key.length > DIAGNOSTICS_KEY_MAX_LENGTH) return { usable: false, reason: "too_long" };
  if (!HEADER_SAFE_TOKEN.test(key)) return { usable: false, reason: "bad_characters" };
  if (!auditKeyIsDistinctFromAdminKeys(key)) return { usable: false, reason: "matches_other_credential" };
  const provenance = getProvenanceAuditReadonlyKey();
  if (provenance && timingSafeTokenEqual(key, provenance)) {
    return { usable: false, reason: "matches_other_credential" };
  }
  return { usable: true };
}

export function matchDiagnosticsRoute(
  method: string,
  routePattern: string | undefined
): DiagnosticsRouteGrant | null {
  if (!routePattern) return null;
  return (
    DIAGNOSTICS_ROUTE_ALLOWLIST.find((grant) => grant.method === method && grant.pattern === routePattern) ??
    null
  );
}

export type DiagnosticsAuthDeps = {
  env?: NodeJS.ProcessEnv;
  failedAttempts?: RateLimiter;
};

const defaultFailedAttempts = createFixedWindowRateLimiter(DIAGNOSTICS_FAILED_ATTEMPT_LIMIT);

/**
 * Authorizes one diagnostics request. Returns the principal on success. On failure it has
 * already sent the response and returns null; the caller must `return` immediately.
 *
 * Existing behaviour is unchanged for administrators: a request that carries
 * `x-sa360-admin-key`, or no credential header at all, goes through `verifyAdminApiKey`
 * exactly as before. The scoped credential is considered only when its own header is present
 * and the admin header is absent. The two credentials are never combined or substituted.
 */
export async function authorizeDiagnosticsRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  routeId: DiagnosticsRouteId,
  deps: DiagnosticsAuthDeps = {}
): Promise<DiagnosticsPrincipal | null> {
  const adminHeaderPresent = request.headers[ADMIN_KEY_HEADER] !== undefined;
  const scopedHeader = headerValue(request, DIAGNOSTICS_KEY_HEADER);

  if (adminHeaderPresent || scopedHeader === null) {
    return (await verifyAdminApiKey(request, reply)) ? { kind: "admin" } : null;
  }

  const env = deps.env ?? process.env;
  const grant = matchDiagnosticsRoute(request.method, request.routeOptions?.url);
  if (grant === null || grant.id !== routeId) {
    await reply.code(403).send({ ok: false, error: "diagnostics_route_not_permitted" });
    return null;
  }

  const policy = evaluateDiagnosticsKeyPolicy(env);
  const expected = getDiagnosticsReadKey(env);
  if (!policy.usable || !expected) {
    await reply.code(503).send({ ok: false, error: "diagnostics_credential_unavailable" });
    return null;
  }

  const shapeOk = diagnosticsKeyHasValidShape(scopedHeader);
  const matches = shapeOk && credentialsMatch(scopedHeader, expected);
  if (!matches) {
    const limiter = deps.failedAttempts ?? defaultFailedAttempts;
    const taken = limiter.take(request.ip);
    if (!taken.allowed) {
      await reply
        .code(429)
        .header("retry-after", String(taken.retryAfterSeconds))
        .send({ ok: false, error: "rate_limited" });
      return null;
    }
    await reply.code(401).send({ ok: false, error: "Unauthorized" });
    return null;
  }

  return { kind: "diagnostics_read", scope: "diagnostics:read", routeId };
}

/**
 * Application-level gate. A request that presents the scoped credential header to any route
 * that is not on the allowlist is refused here, before routing reaches a handler and before
 * the secret is compared. This closes alias, 404-fallthrough and future-route paths: a new
 * route is closed to the scoped credential until it is added to `DIAGNOSTICS_ROUTE_ALLOWLIST`.
 *
 * A request that also carries the admin header is left alone. It authenticates, or fails,
 * as an administrator request and the scoped header is ignored.
 */
export function registerDiagnosticsCredentialGate(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    if (request.headers[DIAGNOSTICS_KEY_HEADER] === undefined) return;
    if (request.headers[ADMIN_KEY_HEADER] !== undefined) return;
    if (matchDiagnosticsRoute(request.method, request.routeOptions?.url)) return;
    await reply.code(403).send({ ok: false, error: "diagnostics_route_not_permitted" });
    return reply;
  });
}
