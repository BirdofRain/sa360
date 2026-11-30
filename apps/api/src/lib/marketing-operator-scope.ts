import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  MARKETING_OPERATOR_CAPABILITIES,
  MARKETING_OPERATOR_CONTRACT_VERSION,
  MARKETING_OPERATOR_DENIED,
  MARKETING_OPERATOR_PERMISSION,
  marketingAdminPathname,
  marketingOperatorApiAllowed,
  marketingOperatorPublishEnabled,
} from "@sa360/shared/marketing-operator-access";
import { STAFF_ASSERTION_HEADER, verifyStaffAssertion } from "@sa360/shared/staff-assertion";

import type { PrismaClient } from "@prisma/client";

import { prisma as defaultPrisma } from "./db.js";

/**
 * Stops a marketing_operator assertion from riding the admin API key into
 * the rest of Admin C.O.C. Requests with no assertion are unchanged.
 * A forged assertion is rejected on a marketing path and ignored elsewhere,
 * where the route's own check still applies.
 */

const PRINCIPAL_PATTERN = /^c[a-z0-9]{24}$/;
export const SHARED_ADMIN_ACTOR = "ADMIN";

export type MarketingScopeDeps = {
  env?: NodeJS.ProcessEnv;
  db?: PrismaClient;
  loadPermissions?: (staffPrincipalId: string) => Promise<string[] | "unavailable">;
};

export type MarketingAccessDecision =
  | { ok: true; actor: string; publishEnabled: boolean }
  | { ok: false; statusCode: 401 | 403 | 503; error: "staff_unauthenticated" | "forbidden" | "unavailable" };

export function registerMarketingOperatorScope(app: FastifyInstance, deps: MarketingScopeDeps = {}): void {
  app.addHook("onRequest", async (request, reply) => {
    const stopped = await enforceMarketingOperatorScope(request, reply, deps);
    if (stopped) return reply;
  });
}

export async function enforceMarketingOperatorScope(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: MarketingScopeDeps = {}
): Promise<boolean> {
  const pathname = marketingAdminPathname(request.url);
  if (!pathname) return false;
  const presented = presentedAssertion(request);
  if (presented === undefined) return false;
  const marketingPath = marketingOperatorApiAllowed(request.method, pathname, {
    publishEnabled: marketingOperatorPublishEnabled(deps.env),
  });
  if (presented === null) {
    if (!marketingPath) return false;
    await reply.code(401).send({ ok: false, error: "staff_unauthenticated" });
    return true;
  }
  const env = deps.env ?? process.env;
  const verified = verifyStaffAssertion(presented, { env });
  if (!verified.ok) {
    if (!marketingPath) return false;
    const status = verified.code === "secret_unavailable" ? 503 : 401;
    const error = status === 503 ? "unavailable" : "staff_unauthenticated";
    await reply.code(status).send({ ok: false, error });
    return true;
  }
  const load = deps.loadPermissions ?? ((id: string) => loadLivePermissions(deps.db ?? defaultPrisma, id));
  const permissions = await load(verified.claims.sub);
  if (permissions === "unavailable") {
    await reply.code(503).send({ ok: false, error: "unavailable" });
    return true;
  }
  if (permissions.includes("admin_coc")) return false;
  if (permissions.includes(MARKETING_OPERATOR_PERMISSION)) {
    if (!marketingPath) {
      await reply.code(403).send({ ok: false, error: "forbidden" });
      return true;
    }
    return false;
  }
  if (marketingPath) {
    await reply.code(403).send({ ok: false, error: "forbidden" });
    return true;
  }
  return false;
}

export async function resolveMarketingAccessActor(
  headers: { readonly [key: string]: string | string[] | undefined },
  deps: MarketingScopeDeps = {}
): Promise<MarketingAccessDecision> {
  const presented = headerToken(headers[STAFF_ASSERTION_HEADER]);
  const publishEnabled = marketingOperatorPublishEnabled(deps.env);
  if (presented === undefined) return { ok: true, actor: SHARED_ADMIN_ACTOR, publishEnabled };
  if (presented === null) return { ok: false, statusCode: 401, error: "staff_unauthenticated" };
  const verified = verifyStaffAssertion(presented, { env: deps.env });
  if (!verified.ok) {
    return verified.code === "secret_unavailable"
      ? { ok: false, statusCode: 503, error: "unavailable" }
      : { ok: false, statusCode: 401, error: "staff_unauthenticated" };
  }
  const load = deps.loadPermissions ?? ((id: string) => loadLivePermissions(deps.db ?? defaultPrisma, id));
  const permissions = await load(verified.claims.sub);
  if (permissions === "unavailable") return { ok: false, statusCode: 503, error: "unavailable" };
  if (!permissions.includes(MARKETING_OPERATOR_PERMISSION) && !permissions.includes("admin_coc")) {
    return { ok: false, statusCode: 403, error: "forbidden" };
  }
  return { ok: true, actor: verified.claims.sub, publishEnabled };
}

export function marketingAccessBody(decision: { actor: string; publishEnabled: boolean }) {
  return {
    ok: true as const,
    contractVersion: MARKETING_OPERATOR_CONTRACT_VERSION,
    actor: decision.actor,
    publishEnabled: decision.publishEnabled,
    countsAvailable: false as const,
    capabilities: [...MARKETING_OPERATOR_CAPABILITIES],
    denied: [...MARKETING_OPERATOR_DENIED],
  };
}

function presentedAssertion(request: FastifyRequest): string | null | undefined {
  return headerToken(request.headers[STAFF_ASSERTION_HEADER]);
}

function headerToken(raw: string | string[] | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw) || raw.length === 0) return null;
  return raw;
}

async function loadLivePermissions(db: PrismaClient, staffPrincipalId: string): Promise<string[] | "unavailable"> {
  if (!PRINCIPAL_PATTERN.test(staffPrincipalId)) return [];
  try {
    const rows = await db.$queryRaw<Array<{ permission: string }>>`
      SELECT p.permission::text AS permission
      FROM "StaffPermission" p
      JOIN "StaffPrincipal" s ON s.id = p."staffPrincipalId"
      WHERE s.id = ${staffPrincipalId}
        AND s.status = 'active'::"StaffPrincipalStatus"
        AND s."disabledAt" IS NULL
        AND s.provider = 'google'::"StaffIdentityProvider"
        AND s."providerSubject" IS NOT NULL
        AND p.status = 'granted'::"StaffPermissionStatus"
        AND p."revokedAt" IS NULL
    `;
    return rows.map((row) => row.permission);
  } catch {
    return "unavailable";
  }
}
