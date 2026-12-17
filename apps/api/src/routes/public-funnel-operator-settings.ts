import type { FastifyPluginAsync } from "fastify";

import { publicFunnelSettingsQuerySchema } from "../schemas/source-funnel-settings-admin.schema.js";
import {
  isFunnelOperatorSettingsError,
  readPublishedFunnelOperatorSettingsById,
  readPublishedFunnelOperatorSettingsByParentUrlKey,
} from "../services/source-intake/source-funnel-operator-settings.service.js";

/**
 * Public read of published funnel operator settings for hosted learn pages.
 * No authentication. Only published fields are returned.
 */
export const publicFunnelOperatorSettingsRoutes: FastifyPluginAsync = async (app) => {
  app.get("/funnel-operator-settings", async (request, reply) => {
    const parsed = publicFunnelSettingsQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.status(400).send({ ok: false, error: "invalid_query" });
    try {
      const settings = parsed.data.parentUrlKey
        ? await readPublishedFunnelOperatorSettingsByParentUrlKey(parsed.data.parentUrlKey)
        : await readPublishedFunnelOperatorSettingsById(parsed.data.sourceFunnelId!);
      reply.header("cache-control", "public, max-age=60, stale-while-revalidate=300");
      return reply.send({ ok: true, settings });
    } catch (err) {
      if (isFunnelOperatorSettingsError(err) && err.code === "source_funnel_not_found") {
        return reply.status(404).send({ ok: false, error: "source_funnel_not_found" });
      }
      return reply.status(500).send({ ok: false, error: "settings_unavailable" });
    }
  });
};