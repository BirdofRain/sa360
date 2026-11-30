/**
 * Public read for a native funnel's published revision.
 *
 * Off unless SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED is exactly "true".
 * That flag is separate from the operator-drafts flag, so turning drafts on for
 * staff never exposes a public page.
 *
 * The response carries the immutable published revision only. A draft, an
 * archived funnel, and an unknown slug are all the same 404, so route
 * knowledge alone reveals nothing. No submission is accepted here: this is a
 * read, and lead delivery stays off.
 */

import type { FastifyInstance } from "fastify";

import { nativeFunnelSlugParamSchema } from "../schemas/native-funnel.schema.js";
import {
  isNativeFunnelPublicRenderingEnabled,
  readPublishedNativeFunnel,
} from "../services/native-funnel/native-funnel.service.js";

export type PublicNativeFunnelRouteOptions = {
  env?: NodeJS.ProcessEnv;
  read?: typeof readPublishedNativeFunnel;
};

export async function publicNativeFunnelRoutes(
  app: FastifyInstance,
  opts: PublicNativeFunnelRouteOptions = {}
) {
  const env = opts.env ?? process.env;
  const read = opts.read ?? readPublishedNativeFunnel;

  app.get("/native-funnels/:slug", async (request, reply) => {
    if (!isNativeFunnelPublicRenderingEnabled(env)) {
      return reply.status(404).send({ ok: false, error: "not_found" });
    }
    const params = nativeFunnelSlugParamSchema.safeParse(request.params);
    if (!params.success) return reply.status(404).send({ ok: false, error: "not_found" });
    const result = await read(params.data.slug);
    if (!result.ok) {
      const status = result.status === 404 ? 404 : 503;
      return reply.status(status).send({ ok: false, error: "not_found" });
    }
    return reply.send({ ok: true, contractVersion: "native_funnel_v1", funnel: result.funnel });
  });
}
