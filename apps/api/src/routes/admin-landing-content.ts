import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";
import {
  publishLandingContent,
  readLandingContent,
  readPublishedLandingContent,
  rollbackLandingContent,
  saveLandingDraft,
  type LandingContentFailure,
  type LandingContentView,
} from "../services/landing-content.service.js";

const PAGE = "/marketing/landing-pages/aged-vet-leads";

function headerValue(request: FastifyRequest, name: string): string | null {
  const raw = request.headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function foreignCredential(request: FastifyRequest): boolean {
  return Boolean(
    headerValue(request, CLIENT_PORTAL_KEY_HEADER) ||
      headerValue(request, CLIENT_PORTAL_ASSERTION_HEADER) ||
      headerValue(request, WORKSPACE_KEY_HEADER)
  );
}

async function authorize(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (foreignCredential(request)) {
    await reply.status(403).send({ ok: false, error: "forbidden" });
    return false;
  }
  return verifyAdminApiKey(request, reply);
}

function expectedGeneration(body: unknown): number | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = (body as { expectedGeneration?: unknown }).expectedGeneration;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1_000_000) return null;
  return value;
}

function sendResult(
  reply: FastifyReply,
  result: LandingContentView | LandingContentFailure | Awaited<ReturnType<typeof readPublishedLandingContent>>
) {
  if ("ok" in result && result.ok === false) {
    return reply.status(result.status).send({
      ok: false,
      error: result.code,
      message: result.message,
      ...(result.issues ? { issues: result.issues } : {}),
      ...(result.generation !== undefined ? { generation: result.generation } : {}),
    });
  }
  return reply.send({ ok: true, ...result });
}

export async function adminLandingContentRoutes(app: FastifyInstance) {
  app.get(PAGE, async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    return sendResult(reply, await readLandingContent());
  });

  app.get(`${PAGE}/published`, async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    return sendResult(reply, await readPublishedLandingContent());
  });

  app.put(`${PAGE}/draft`, async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    const generation = expectedGeneration(request.body);
    if (generation === null || !request.body || typeof request.body !== "object") {
      return reply.status(400).send({ ok: false, error: "invalid_content", message: "Save the draft with a generation." });
    }
    return sendResult(
      reply,
      await saveLandingDraft({
        expectedGeneration: generation,
        content: (request.body as { content?: unknown }).content,
      })
    );
  });

  app.post(`${PAGE}/publish`, async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    const generation = expectedGeneration(request.body);
    if (generation === null) {
      return reply.status(400).send({ ok: false, error: "conflict", message: "Publish the saved draft with its generation." });
    }
    const note = request.body && typeof request.body === "object" ? (request.body as { note?: unknown }).note : undefined;
    return sendResult(reply, await publishLandingContent({ expectedGeneration: generation, note }));
  });

  app.post(`${PAGE}/rollback`, async (request, reply) => {
    if (!(await authorize(request, reply))) return;
    const generation = expectedGeneration(request.body);
    const revision =
      request.body && typeof request.body === "object" ? (request.body as { revision?: unknown }).revision : undefined;
    if (generation === null || typeof revision !== "number") {
      return reply.status(400).send({ ok: false, error: "unknown_revision", message: "Choose a saved revision." });
    }
    const note = (request.body as { note?: unknown }).note;
    return sendResult(reply, await rollbackLandingContent({ expectedGeneration: generation, revision, note }));
  });
}
