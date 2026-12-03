import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";
import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";
import { leadDeliveryIdParamSchema, leadDeliveryListQuerySchema } from "../schemas/lead-delivery.schema.js";
import {
  leadOrderClientListQuerySchema,
  leadOrderIdParamSchema,
} from "../schemas/lead-order.schema.js";
import { frontOfficeQuerySchema } from "../schemas/front-office.schema.js";
import {
  readStaffPortalPreviewAccount,
  readStaffPortalPreviewLead,
  readStaffPortalPreviewLeads,
  readStaffPortalPreviewOrder,
  readStaffPortalPreviewOrderExports,
  readStaffPortalPreviewOrders,
  resolveStaffPortalPreviewClient,
  type StaffPortalPreviewDeps,
} from "../services/team-workspace/staff-portal-preview-read.js";
import {
  TEAM_WORKSPACE_CLIENT_ID,
  isTeamWorkspaceApiEnabled,
} from "../services/team-workspace/team-workspace-read.js";

export type StaffPortalPreviewRouteOptions = StaffPortalPreviewDeps & {
  env?: NodeJS.ProcessEnv;
};

/**
 * Read-only customer portal projection for a staff member who can already
 * open this client in Team Workspace. Mounted from the Team Workspace plugin.
 * Public /client/v1 routes are unchanged and still require portalEnabled.
 */
export async function registerStaffPortalPreviewRoutes(
  app: FastifyInstance,
  opts: StaffPortalPreviewRouteOptions
): Promise<void> {
  const deps = opts;
  const env = opts.env ?? process.env;

  app.get("/team-workspace/clients/:clientAccountId/portal-preview", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    return reply.send({ ok: true, client });
  });

  app.get("/team-workspace/clients/:clientAccountId/portal-preview/account", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    if (suppliedClientOverride(request)) return rejectOverride(reply);
    const body = await readStaffPortalPreviewAccount(client, deps);
    return reply.send({ ok: true, client, ...body });
  });

  app.get("/team-workspace/clients/:clientAccountId/portal-preview/lead-delivery", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    if (suppliedClientOverride(request)) return rejectOverride(reply);
    const parsed = leadDeliveryListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ ok: false, error: "Invalid query", details: parsed.error.flatten() });
    }
    const receivedFrom = parsed.data.from ? new Date(parsed.data.from) : undefined;
    const receivedTo = parsed.data.to ? new Date(parsed.data.to) : undefined;
    if (receivedFrom && receivedTo && receivedFrom.getTime() > receivedTo.getTime()) {
      return reply.status(400).send({ ok: false, error: "Invalid query" });
    }
    const page = await readStaffPortalPreviewLeads(
      client,
      {
        limit: parsed.data.limit,
        cursor: parsed.data.cursor,
        search: parsed.data.q,
        receivedFrom,
        receivedTo,
        status: parsed.data.status,
      },
      deps
    );
    return reply.send({ ok: true, client, ...page });
  });

  app.get("/team-workspace/clients/:clientAccountId/portal-preview/lead-delivery/:id", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    if (suppliedClientOverride(request)) return rejectOverride(reply);
    const paramParsed = leadDeliveryIdParamSchema.safeParse(request.params);
    if (!paramParsed.success) {
      return reply.status(400).send({ ok: false, error: "Invalid id", details: paramParsed.error.flatten() });
    }
    const item = await readStaffPortalPreviewLead(client, paramParsed.data.id, deps);
    if (!item) return reply.status(404).send({ ok: false, error: "Lead delivery record not found" });
    return reply.send({ ok: true, client, item });
  });

  app.get("/team-workspace/clients/:clientAccountId/portal-preview/lead-orders", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    if (suppliedClientOverride(request)) return rejectOverride(reply);
    const parsed = leadOrderClientListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ ok: false, error: "Invalid query", details: parsed.error.flatten() });
    }
    const page = await readStaffPortalPreviewOrders(client, parsed.data, deps);
    return reply.send({ ok: true, client, ...page });
  });

  app.get("/team-workspace/clients/:clientAccountId/portal-preview/lead-orders/:id", async (request, reply) => {
    const client = await openClient(request, reply, env, deps);
    if (!client) return;
    if (suppliedClientOverride(request)) return rejectOverride(reply);
    const paramParsed = leadOrderIdParamSchema.safeParse(request.params);
    if (!paramParsed.success) {
      return reply.status(400).send({ ok: false, error: "Invalid id", details: paramParsed.error.flatten() });
    }
    const body = await readStaffPortalPreviewOrder(client, paramParsed.data.id, deps);
    if (!body) return reply.status(404).send({ ok: false, error: "Lead order not found" });
    return reply.send({ ok: true, client, ...body });
  });

  app.get(
    "/team-workspace/clients/:clientAccountId/portal-preview/lead-orders/:id/exports",
    async (request, reply) => {
      const client = await openClient(request, reply, env, deps);
      if (!client) return;
      if (suppliedClientOverride(request)) return rejectOverride(reply);
      const paramParsed = leadOrderIdParamSchema.safeParse(request.params);
      if (!paramParsed.success) {
        return reply.status(400).send({ ok: false, error: "Invalid id", details: paramParsed.error.flatten() });
      }
      const body = await readStaffPortalPreviewOrderExports(client, paramParsed.data.id, deps);
      if (!body) return reply.status(404).send({ ok: false, error: "Lead order not found" });
      return reply.send({ ok: true, client, items: body.items });
    }
  );
}

async function openClient(
  request: FastifyRequest,
  reply: FastifyReply,
  env: NodeJS.ProcessEnv,
  deps: StaffPortalPreviewDeps
) {
  if (!(await authorize(request, reply))) return null;
  if (!isTeamWorkspaceApiEnabled(env)) {
    await reply.status(404).send({ ok: false, error: "team_workspace_disabled" });
    return null;
  }
  const clientAccountId = pathClient(request);
  if (!clientAccountId) {
    await reply.status(404).send({ ok: false, error: "client_not_found" });
    return null;
  }
  const client = await resolveStaffPortalPreviewClient(clientAccountId, deps);
  if (!client) {
    await reply.status(404).send({ ok: false, error: "client_not_found" });
    return null;
  }
  return client;
}

function suppliedClientOverride(request: FastifyRequest): boolean {
  const parsed = frontOfficeQuerySchema.safeParse(request.query);
  return Boolean(parsed.success && parsed.data.clientAccountId?.trim());
}

function rejectOverride(reply: FastifyReply) {
  return reply.status(400).send({ ok: false, error: "clientAccountId cannot be supplied" });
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

function pathClient(request: FastifyRequest): string | null {
  const { clientAccountId } = request.params as { clientAccountId?: string };
  if (!clientAccountId || !TEAM_WORKSPACE_CLIENT_ID.test(clientAccountId)) return null;
  return clientAccountId;
}
