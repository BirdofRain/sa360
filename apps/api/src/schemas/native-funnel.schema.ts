import { z } from "zod";

/**
 * Request shapes for native funnel drafts (native_funnel_v1).
 *
 * Every body is `.strict()`: an unknown key — including `schedulingUrl`,
 * `leadDeliveryEnabled`, or `credentials` — is a 400 rather than something the
 * service silently drops. Content is re-validated in the shared contract, so
 * the lengths here are only an outer bound on request size.
 */

export const nativeFunnelParamSchema = z
  .object({ sourceFunnelId: z.string().trim().min(1).max(128) })
  .strict();

export const nativeFunnelSlugParamSchema = z
  .object({ slug: z.string().trim().min(1).max(80) })
  .strict();

export const nativeFunnelListQuerySchema = z
  .object({
    includeArchived: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

const contentSchema = z
  .object({
    headline: z.string().max(400),
    subheadline: z.string().max(800).optional(),
    bodyCopy: z.array(z.string().max(1200)).max(16).optional(),
    ctaLabel: z.string().max(400),
  })
  .strict();

const expectedRevision = z.number().int().min(1);

const note = z.string().max(400).nullable().optional();

export const createNativeFunnelBodySchema = z
  .object({
    name: z.string().max(400),
    slug: z.string().max(80),
    templateKey: z.string().max(80),
  })
  .strict();

export const duplicateNativeFunnelBodySchema = z
  .object({
    requestedSlug: z.string().max(80).nullable().optional(),
    requestedName: z.string().max(400).nullable().optional(),
  })
  .strict();

export const renameNativeFunnelBodySchema = z
  .object({ expectedRevision, name: z.string().max(400) })
  .strict();

export const saveNativeFunnelDraftBodySchema = z
  .object({ expectedRevision, content: contentSchema, note })
  .strict();

export const publishNativeFunnelBodySchema = z.object({ expectedRevision, note }).strict();

export const restoreNativeFunnelRevisionBodySchema = z
  .object({ expectedRevision, revisionNumber: z.number().int().min(1), note })
  .strict();

export const archiveNativeFunnelBodySchema = z.object({ expectedRevision }).strict();

export type CreateNativeFunnelBody = z.infer<typeof createNativeFunnelBodySchema>;
export type SaveNativeFunnelDraftBody = z.infer<typeof saveNativeFunnelDraftBodySchema>;
