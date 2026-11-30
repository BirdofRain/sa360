import { z } from "zod";

export const funnelManagementCatalogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().trim().min(1).max(128).optional(),
});

const presentationSchema = z
  .object({
    headline: z.string().max(200).optional(),
    subheadline: z.string().max(400).optional(),
    ctaLabel: z.string().max(160).optional(),
  })
  .strict();

export const funnelDuplicationPlanBodySchema = z
  .object({
    sourceFunnelId: z.string().trim().min(1).max(128),
    hosting: z.enum(["leadcapture_hosted", "sa360_hosted", "unmanaged_provider"]),
    templateRef: z.string().trim().min(1).max(80).nullable(),
    contentRef: z.string().trim().min(1).max(80).nullable(),
    scheduling: z
      .object({
        schedulingUrl: z.string().max(2048).nullable(),
        ctaEnabled: z.boolean(),
        ctaLabel: z.string().max(120).nullable(),
      })
      .strict()
      .nullable(),
    presentation: presentationSchema.nullable(),
    publicRoute: z.string().max(300).nullable(),
    providerFunnelId: z.string().max(128).nullable(),
    requestedPublicRoute: z.string().max(300),
    existingPublicRoutes: z.array(z.string().max(300)).max(200),
  })
  .strict();

export type FunnelDuplicationPlanBody = z.infer<typeof funnelDuplicationPlanBodySchema>;
