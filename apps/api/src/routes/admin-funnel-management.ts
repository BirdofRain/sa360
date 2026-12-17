/**
 * Read-only funnel management catalog and duplication planner.
 *
 * Both routes stay dark unless SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED is
 * exactly "true". They do not create a SourceFunnel, call LeadCapture, publish
 * a route, or activate delivery. The planner returns a draft plan only.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  planFunnelDuplication,
  projectFunnelManagementView,
  funnelManagementCatalogEnabled,
  type FunnelRegistryIdentity,
} from "@sa360/shared";
import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";
import { listSourceFunnelsPage } from "../repositories/source-funnel.repository.js";
import {
  funnelDuplicationPlanBodySchema,
  funnelManagementCatalogQuerySchema,
} from "../schemas/funnel-management.schema.js";

export type FunnelManagementListResult =
  | { ok: true; items: FunnelRegistryIdentity[]; nextCursor: string | null }
  | { ok: false; error: "invalid_cursor" };

export type AdminFunnelManagementRouteOptions = {
  env?: NodeJS.ProcessEnv;
  listFunnels?: (input: { limit: number; cursor?: string }) => Promise<FunnelManagementListResult>;
};

export async function adminFunnelManagementRoutes(
  app: FastifyInstance,
  opts: AdminFunnelManagementRouteOptions = {}
) {
  const env = opts.env ?? process.env;
  const listFunnels = opts.listFunnels ?? listRegistry;

  app.get("/funnel-management/catalog", async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    if (!funnelManagementCatalogEnabled(env.SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED)) {
      return reply.status(404).send({ ok: false, error: "funnel_management_catalog_disabled" });
    }
    const parsed = funnelManagementCatalogQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.status(400).send({ ok: false, error: "invalid_query" });
    const page = await listFunnels({ limit: parsed.data.limit ?? 25, cursor: parsed.data.cursor });
    if (!page.ok) return reply.status(400).send({ ok: false, error: page.error });
    return reply.send({
      ok: true,
      contractVersion: "funnel_management_v1",
      items: page.items.map(projectFunnelManagementView),
      nextCursor: page.nextCursor,
    });
  });

  app.post("/funnel-management/duplication-plan", async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    if (!funnelManagementCatalogEnabled(env.SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED)) {
      return reply.status(404).send({ ok: false, error: "funnel_management_catalog_disabled" });
    }
    const parsed = funnelDuplicationPlanBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ ok: false, error: "invalid_body" });
    const plan = planFunnelDuplication(parsed.data);
    return reply.send({ ok: true, plan });
  });
}

async function listRegistry(input: {
  limit: number;
  cursor?: string;
}): Promise<FunnelManagementListResult> {
  const page = await listSourceFunnelsPage(input);
  if ("error" in page) return { ok: false, error: "invalid_cursor" };
  return {
    ok: true,
    nextCursor: page.nextCursor,
    items: page.items.map((row) => ({
      sourceFunnelId: row.id,
      provider: row.provider,
      providerFunnelId: row.providerFunnelId,
      parentUrlKey: row.parentUrlKey,
      pageSlug: row.pageSlug,
      observedFunnelName: row.observedFunnelName,
      associationStatus: row.associationStatus,
      originClientAccountId: row.originClientAccountId,
    })),
  };
}

async function authorize(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (foreignCredential(request)) {
    await reply.status(403).send({ ok: false, error: "forbidden" });
    return false;
  }
  return verifyAdminApiKey(request, reply);
}

function foreignCredential(request: FastifyRequest): boolean {
  return Boolean(
    headerValue(request, CLIENT_PORTAL_KEY_HEADER) ||
      headerValue(request, CLIENT_PORTAL_ASSERTION_HEADER) ||
      headerValue(request, WORKSPACE_KEY_HEADER)
  );
}

function headerValue(request: FastifyRequest, name: string): string | null {
  const raw = request.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
