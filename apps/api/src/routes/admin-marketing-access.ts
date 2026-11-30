/**
 * Marketing operator access probe.
 *
 * GET /admin/v1/marketing/access
 *
 * A shared admin key with no staff assertion is the shared administrator.
 * A staff assertion must belong to marketing_operator or admin_coc.
 * The response names the actor and the capability matrix. It does not return
 * funnels, leads, clients, credentials, or counts.
 */

import type { FastifyPluginAsync, FastifyRequest } from "fastify";

import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import {
  marketingAccessBody,
  resolveMarketingAccessActor,
  SHARED_ADMIN_ACTOR,
  type MarketingScopeDeps,
} from "../lib/marketing-operator-scope.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";

const OBSERVER_ROLE_HEADER = "x-sa360-admin-role";
const OBSERVER_ROLE = "SA360_OBSERVER";

export const adminMarketingAccessRoutes: FastifyPluginAsync<MarketingScopeDeps> = async (app, opts) => {
  app.get("/marketing/access", async (request, reply) => {
    if (foreignCredential(request)) {
      await reply.status(403).send({ ok: false, error: "forbidden" });
      return;
    }
    const actor = await resolveMarketingAccessActor(request.headers, opts);
    if (!actor.ok) {
      await reply.status(actor.statusCode).send({ ok: false, error: actor.error });
      return;
    }
    if (actor.actor === SHARED_ADMIN_ACTOR && !(await verifyAdminApiKey(request, reply))) return;
    return reply.send(marketingAccessBody(actor));
  });
};

function foreignCredential(request: FastifyRequest): boolean {
  const role = headerValue(request, OBSERVER_ROLE_HEADER);
  return Boolean(
    headerValue(request, CLIENT_PORTAL_KEY_HEADER) ||
      headerValue(request, CLIENT_PORTAL_ASSERTION_HEADER) ||
      headerValue(request, WORKSPACE_KEY_HEADER) ||
      role === OBSERVER_ROLE
  );
}

function headerValue(request: FastifyRequest, name: string): string | null {
  const raw = request.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
