import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { logger } from "../lib/logger.js";
import { resolveOnboardingStaffActor } from "../lib/onboarding-staff-actor.js";
import { prisma } from "../lib/db.js";
import {
  publishFunnelOperatorSettingsBodySchema,
  saveFunnelOperatorSettingsBodySchema,
  sourceFunnelSettingsParamSchema,
} from "../schemas/source-funnel-settings-admin.schema.js";
import {
  isFunnelOperatorSettingsEnabled,
  isFunnelOperatorSettingsError,
  publishFunnelOperatorSettings,
  readFunnelOperatorSettingsAdmin,
  rollbackFunnelOperatorSettings,
  saveFunnelOperatorSettingsDraft,
} from "../services/source-intake/source-funnel-operator-settings.service.js";

async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  return verifyAdminApiKey(request, reply);
}

function disabled(reply: FastifyReply) {
  return reply.status(404).send({ ok: false, error: "funnel_operator_settings_disabled" });
}

function statusFor(code: string): number {
  if (code === "source_funnel_not_found" || code === "settings_not_found") return 404;
  if (code === "revision_mismatch") return 409;
  if (code === "actor_rejected") return 403;
  if (code === "no_published_settings") return 409;
  return 400;
}

function operatorMessage(code: string): string {
  switch (code) {
    case "scheduling_url_required":
      return "Enter an https scheduling link before saving or publishing.";
    case "scheduling_url_not_https":
      return "Scheduling links must use https.";
    case "scheduling_url_invalid":
      return "That scheduling link is not a valid URL.";
    case "scheduling_url_too_long":
      return "Scheduling link is too long.";
    case "cta_label_required":
      return "Enter CTA label text when the CTA is enabled.";
    case "cta_label_too_long":
      return "CTA label is too long.";
    case "revision_mismatch":
      return "These settings changed elsewhere. Reload and try again.";
    case "no_published_settings":
      return "Nothing is published yet, so there is nothing to roll back to.";
    case "source_funnel_not_found":
      return "LeadCapture source not found.";
    default:
      return "Unable to save funnel settings.";
  }
}

export const adminSourceFunnelSettingsRoutes: FastifyPluginAsync = async (app) => {
  app.get("/source-funnels/:sourceFunnelId/operator-settings", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const params = sourceFunnelSettingsParamSchema.safeParse(request.params);
    if (!params.success) return reply.status(400).send({ ok: false, error: "Invalid request" });
    try {
      const settings = await readFunnelOperatorSettingsAdmin(params.data.sourceFunnelId);
      return reply.send({ ok: true, settings });
    } catch (err) {
      if (isFunnelOperatorSettingsError(err)) {
        return reply.status(statusFor(err.code)).send({ ok: false, error: operatorMessage(err.code), code: err.code });
      }
      logger.warn("admin.source_funnel.settings_read_failed", {
        sourceFunnelId: params.data.sourceFunnelId,
        error: err instanceof Error ? err.message : "read_failed",
      });
      return reply.status(500).send({ ok: false, error: "Unable to load funnel settings." });
    }
  });

  app.put("/source-funnels/:sourceFunnelId/operator-settings", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    if (!isFunnelOperatorSettingsEnabled()) return disabled(reply);
    const params = sourceFunnelSettingsParamSchema.safeParse(request.params);
    const parsed = saveFunnelOperatorSettingsBodySchema.safeParse(request.body ?? {});
    if (!params.success || !parsed.success) return reply.status(400).send({ ok: false, error: "Invalid request" });
    const actor = await resolveOnboardingStaffActor(request.headers, prisma);
    if (!actor.ok) return reply.status(actor.statusCode).send({ ok: false, error: actor.error });
    try {
      const settings = await saveFunnelOperatorSettingsDraft({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        actor: actor.actor,
        schedulingUrl: parsed.data.schedulingUrl,
        ctaEnabled: parsed.data.ctaEnabled,
        ctaLabel: parsed.data.ctaLabel,
      });
      return reply.send({ ok: true, settings });
    } catch (err) {
      if (isFunnelOperatorSettingsError(err)) {
        return reply.status(statusFor(err.code)).send({ ok: false, error: operatorMessage(err.code), code: err.code });
      }
      logger.warn("admin.source_funnel.settings_save_failed", {
        sourceFunnelId: params.data.sourceFunnelId,
        error: err instanceof Error ? err.message : "save_failed",
      });
      return reply.status(500).send({ ok: false, error: "Unable to save funnel settings." });
    }
  });

  app.post("/source-funnels/:sourceFunnelId/operator-settings/publish", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    if (!isFunnelOperatorSettingsEnabled()) return disabled(reply);
    const params = sourceFunnelSettingsParamSchema.safeParse(request.params);
    const parsed = publishFunnelOperatorSettingsBodySchema.safeParse(request.body ?? {});
    if (!params.success || !parsed.success) return reply.status(400).send({ ok: false, error: "Invalid request" });
    const actor = await resolveOnboardingStaffActor(request.headers, prisma);
    if (!actor.ok) return reply.status(actor.statusCode).send({ ok: false, error: actor.error });
    try {
      const settings = await publishFunnelOperatorSettings({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        actor: actor.actor,
      });
      return reply.send({ ok: true, settings });
    } catch (err) {
      if (isFunnelOperatorSettingsError(err)) {
        return reply.status(statusFor(err.code)).send({ ok: false, error: operatorMessage(err.code), code: err.code });
      }
      logger.warn("admin.source_funnel.settings_publish_failed", {
        sourceFunnelId: params.data.sourceFunnelId,
        error: err instanceof Error ? err.message : "publish_failed",
      });
      return reply.status(500).send({ ok: false, error: "Unable to publish funnel settings." });
    }
  });

  app.post("/source-funnels/:sourceFunnelId/operator-settings/rollback", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    if (!isFunnelOperatorSettingsEnabled()) return disabled(reply);
    const params = sourceFunnelSettingsParamSchema.safeParse(request.params);
    const parsed = publishFunnelOperatorSettingsBodySchema.safeParse(request.body ?? {});
    if (!params.success || !parsed.success) return reply.status(400).send({ ok: false, error: "Invalid request" });
    const actor = await resolveOnboardingStaffActor(request.headers, prisma);
    if (!actor.ok) return reply.status(actor.statusCode).send({ ok: false, error: actor.error });
    try {
      const settings = await rollbackFunnelOperatorSettings({
        sourceFunnelId: params.data.sourceFunnelId,
        expectedRevision: parsed.data.expectedRevision,
        actor: actor.actor,
      });
      return reply.send({ ok: true, settings });
    } catch (err) {
      if (isFunnelOperatorSettingsError(err)) {
        return reply.status(statusFor(err.code)).send({ ok: false, error: operatorMessage(err.code), code: err.code });
      }
      logger.warn("admin.source_funnel.settings_rollback_failed", {
        sourceFunnelId: params.data.sourceFunnelId,
        error: err instanceof Error ? err.message : "rollback_failed",
      });
      return reply.status(500).send({ ok: false, error: "Unable to roll back funnel settings." });
    }
  });
};