import { z } from "zod";

import { FUNNEL_CTA_LABEL_MAX_LENGTH, FUNNEL_SCHEDULING_URL_MAX_LENGTH } from "@sa360/shared";

export const sourceFunnelSettingsParamSchema = z
  .object({
    sourceFunnelId: z.string().trim().min(1).max(80),
  })
  .strict();

export const saveFunnelOperatorSettingsBodySchema = z
  .object({
    expectedRevision: z.number().int().min(1),
    schedulingUrl: z.string().trim().max(FUNNEL_SCHEDULING_URL_MAX_LENGTH).nullable(),
    ctaEnabled: z.boolean(),
    ctaLabel: z.string().trim().max(FUNNEL_CTA_LABEL_MAX_LENGTH).nullable(),
  })
  .strict();

export const publishFunnelOperatorSettingsBodySchema = z
  .object({
    expectedRevision: z.number().int().min(1),
  })
  .strict();

export const publicFunnelSettingsQuerySchema = z
  .object({
    parentUrlKey: z.string().trim().min(3).max(500).optional(),
    sourceFunnelId: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.parentUrlKey) !== Boolean(value.sourceFunnelId), {
    message: "Provide exactly one of parentUrlKey or sourceFunnelId.",
  });