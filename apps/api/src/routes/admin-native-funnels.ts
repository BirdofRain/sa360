/**
 * Operator API for native funnel drafts (native_funnel_v1).
 *
 * Every route needs the admin key and stays dark unless
 * SA360_NATIVE_FUNNEL_DRAFTS_ENABLED is exactly "true". A portal key, portal
 * assertion, or workspace key on the same request is 403 before the admin key
 * is considered, matching funnel_management_v1's gate.
 *
 * Nothing here calls LeadCapture, writes a scheduling URL, or activates lead
 * delivery. The public `/f/{slug}` read lives in public-native-funnels.ts
 * behind a second, separate flag.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/db.js";
import { resolveOnboardingStaffActor } from "../lib/onboarding-staff-actor.js";
import {
  archiveNativeFunnelBodySchema,
  createNativeFunnelBodySchema,
  duplicateNativeFunnelBodySchema,
  nativeFunnelListQuerySchema,
  nativeFunnelParamSchema,
  publishNativeFunnelBodySchema,
  renameNativeFunnelBodySchema,
  restoreNativeFunnelRevisionBodySchema,
  saveNativeFunnelDraftBodySchema,
} from "../schemas/native-funnel.schema.js";
import {
  archiveNativeFunnel,
  createNativeFunnel,
  duplicateNativeFunnel,
  isNativeFunnelDraftsEnabled,
  listNativeFunnelDrafts,
  publishNativeFunnel,
  readNativeFunnel,
  renameNativeFunnel,
  restoreNativeFunnelRevision,
  saveNativeFunnelDraft,
  type NativeFunnelListResult,
  type NativeFunnelResult,
} from "../services/native-funnel/native-funnel.service.js";

export type AdminNativeFunnelService = {
  list: typeof listNativeFunnelDrafts;
  read: typeof readNativeFunnel;
  create: typeof createNativeFunnel;
  duplicate: typeof duplicateNativeFunnel;
  rename: typeof renameNativeFunnel;
  saveDraft: typeof saveNativeFunnelDraft;
  publish: typeof publishNativeFunnel;
  restore: typeof restoreNativeFunnelRevision;
  archive: typeof archiveNativeFunnel;
};

export type AdminNativeFunnelRouteOptions = {
  env?: NodeJS.ProcessEnv;
  service?: Partial<AdminNativeFunnelService>;
};

const BASE = "/native-funnels";

export async function adminNativeFunnelRoutes(
  app: FastifyInstance,
  opts: AdminNativeFunnelRouteOptions = {}
) {
  const env = opts.env ?? process.env;
  const service: AdminNativeFunnelService = {
    list: listNativeFunnelDrafts,
    read: readNativeFunnel,
    create: createNativeFunnel,
    duplicate: duplicateNativeFunnel,
    rename: renameNativeFunnel,
    saveDraft: saveNativeFunnelDraft,
    publish: publishNativeFunnel,
    restore: restoreNativeFunnelRevision,
    archive: archiveNativeFunnel,
    ...opts.service,
  };

  async function guard(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    if (foreignCredential(request)) {
      await reply.status(403).send({ ok: false, error: "forbidden" });
      return false;
    }
    if (!(await verifyAdminApiKey(request, reply))) return false;
    if (!isNativeFunnelDraftsEnabled(env)) {
      await reply.status(404).send({ ok: false, error: "native_funnel_drafts_disabled" });
      return false;
    }
    return true;
  }

  app.get(BASE, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const query = nativeFunnelListQuerySchema.safeParse(request.query ?? {});
    if (!query.success) return reply.status(400).send({ ok: false, error: "invalid_query" });
    return respondList(reply, "list", () =>
      service.list({
        includeArchived: query.data.includeArchived === "true",
        limit: query.data.limit,
      })
    );
  });

  app.get(`${BASE}/:sourceFunnelId`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    if (!params.success) return reply.status(400).send({ ok: false, error: "invalid_request" });
    return respond(reply, "read", () => service.read(params.data.sourceFunnelId));
  });

  app.post(BASE, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const parsed = createNativeFunnelBodySchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ ok: false, error: "invalid_request" });
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "create", () => service.create({ ...parsed.data, actor }), 201);
  });

  app.post(`${BASE}/:sourceFunnelId/duplicate`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = duplicateNativeFunnelBodySchema.safeParse(request.body ?? {});
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(
      reply,
      "duplicate",
      () =>
        service.duplicate({
          sourceFunnelId: params.data.sourceFunnelId,
          requestedSlug: parsed.data.requestedSlug ?? undefined,
          requestedName: parsed.data.requestedName ?? undefined,
          actor,
        }),
      201
    );
  });

  app.post(`${BASE}/:sourceFunnelId/rename`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = renameNativeFunnelBodySchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "rename", () =>
      service.rename({ sourceFunnelId: params.data.sourceFunnelId, ...parsed.data, actor })
    );
  });

  app.put(`${BASE}/:sourceFunnelId/draft`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = saveNativeFunnelDraftBodySchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "save_draft", () =>
      service.saveDraft({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        content: parsed.data.content,
        note: parsed.data.note ?? null,
        actor,
      })
    );
  });

  app.post(`${BASE}/:sourceFunnelId/publish`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = publishNativeFunnelBodySchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "publish", () =>
      service.publish({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        note: parsed.data.note ?? null,
        actor,
      })
    );
  });

  app.post(`${BASE}/:sourceFunnelId/restore`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = restoreNativeFunnelRevisionBodySchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "restore_revision", () =>
      service.restore({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        revisionNumber: parsed.data.revisionNumber,
        note: parsed.data.note ?? null,
        actor,
      })
    );
  });

  app.post(`${BASE}/:sourceFunnelId/archive`, async (request, reply) => {
    if (!(await guard(request, reply))) return;
    const params = nativeFunnelParamSchema.safeParse(request.params);
    const parsed = archiveNativeFunnelBodySchema.safeParse(request.body);
    if (!params.success || !parsed.success) {
      return reply.status(400).send({ ok: false, error: "invalid_request" });
    }
    const actor = await resolveActor(request, reply);
    if (!actor) return;
    return respond(reply, "archive", () =>
      service.archive({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        actor,
      })
    );
  });
}

async function resolveActor(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<string | null> {
  const actor = await resolveOnboardingStaffActor(request.headers, prisma);
  if (!actor.ok) {
    await reply.status(actor.statusCode).send({ ok: false, error: actor.error });
    return null;
  }
  return actor.actor;
}

async function respond(
  reply: FastifyReply,
  operation: string,
  run: () => Promise<NativeFunnelResult>,
  successStatus = 200
) {
  try {
    const result = await run();
    if (!result.ok) {
      return reply
        .status(result.status)
        .send({ ok: false, error: result.message, code: result.code, issues: result.issues, revision: result.revision });
    }
    return reply.status(successStatus).send({ ok: true, funnel: result.funnel });
  } catch (err) {
    logger.warn("admin.native_funnel.failed", {
      operation,
      error: err instanceof Error ? err.message : "failed",
    });
    return reply.status(500).send({ ok: false, error: "Unable to complete that funnel change." });
  }
}

async function respondList(
  reply: FastifyReply,
  operation: string,
  run: () => Promise<NativeFunnelListResult>
) {
  try {
    const result = await run();
    if (!result.ok) {
      return reply.status(result.status).send({ ok: false, error: result.message, code: result.code });
    }
    return reply.send({ ok: true, contractVersion: "native_funnel_v1", funnels: result.funnels });
  } catch (err) {
    logger.warn("admin.native_funnel.failed", {
      operation,
      error: err instanceof Error ? err.message : "failed",
    });
    return reply.status(500).send({ ok: false, error: "Unable to load native funnels." });
  }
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
