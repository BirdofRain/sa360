import { z } from "zod";

import { CAMPAIGN_LEAD_TYPE_KEYS, CANONICAL_US_STATE_CODES } from "@sa360/shared";

/**
 * Zod schema for the private funnel configuration. Everything here is
 * server-side only. Every object is `.strict()`, so a branch condition that
 * names attribution, IP, user agent, referrer, or host is a schema error, and
 * a presentation variant cannot set anything outside `PresentationCopy`
 * (Phase 0 sections 6.4, 6.6, and 9).
 */

export const FUNNEL_KEY_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const STEP_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const RESERVED_VARIANT_KEY = "default";

const stepKeySchema = z.string().regex(STEP_KEY_PATTERN);
const stateCodeSchema = z.enum(CANONICAL_US_STATE_CODES);
const httpPathOrUrlSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(\/[^\s]*|https:\/\/[^\s]+)$/, "must be an absolute path or https URL");

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | {
      answer: string;
      op: "eq" | "neq" | "in" | "not_in" | "exists";
      value?: string | string[];
    }
  | { geo: "available" | "unavailable" }
  | { geoState: "in" | "not_in"; value: Array<(typeof CANONICAL_US_STATE_CODES)[number]> };

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(conditionSchema).min(1).max(8) }).strict(),
    z.object({ any: z.array(conditionSchema).min(1).max(8) }).strict(),
    z.object({ not: conditionSchema }).strict(),
    z
      .object({
        answer: stepKeySchema,
        op: z.enum(["eq", "neq", "in", "not_in", "exists"]),
        value: z.union([z.string().max(64), z.array(z.string().max(64)).min(1).max(16)]).optional(),
      })
      .strict()
      .superRefine((cond, ctx) => {
        const scalarOps = cond.op === "eq" || cond.op === "neq";
        const listOps = cond.op === "in" || cond.op === "not_in";
        if (scalarOps && typeof cond.value !== "string") {
          ctx.addIssue({ code: "custom", message: `${cond.op} requires a string value` });
        }
        if (listOps && !Array.isArray(cond.value)) {
          ctx.addIssue({ code: "custom", message: `${cond.op} requires an array value` });
        }
        if (cond.op === "exists" && cond.value !== undefined) {
          ctx.addIssue({ code: "custom", message: "exists takes no value" });
        }
      }),
    z.object({ geo: z.enum(["available", "unavailable"]) }).strict(),
    z
      .object({
        geoState: z.enum(["in", "not_in"]),
        value: z.array(stateCodeSchema).min(1).max(51),
      })
      .strict(),
  ])
);

export const stepTargetSchema = z.union([
  z.object({ goto: stepKeySchema }).strict(),
  z.object({ disqualify: z.string().min(1).max(40) }).strict(),
  z.object({ complete: z.literal(true) }).strict(),
]);
export type StepTarget = z.infer<typeof stepTargetSchema>;

export const branchRuleSchema = z.object({ when: conditionSchema, then: stepTargetSchema }).strict();
export type BranchRule = z.infer<typeof branchRuleSchema>;

export const leadMappingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("coverage_amount") }).strict(),
  z.object({ kind: z.literal("niche"), field: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }).strict(),
]);
export type LeadMapping = z.infer<typeof leadMappingSchema>;

export const CONTACT_FIELD_NAMES = ["firstName", "lastName", "email", "phone"] as const;
export type ContactFieldName = (typeof CONTACT_FIELD_NAMES)[number];

export const contactFieldSchema = z
  .object({
    name: z.enum(CONTACT_FIELD_NAMES),
    label: z.string().min(1).max(60),
    type: z.enum(["text", "email", "tel"]),
    inputMode: z.string().min(1).max(20),
    autocomplete: z.string().min(1).max(30),
    maxLength: z.number().int().min(1).max(254),
    validation: z
      .object({
        pattern: z.enum(["name", "email", "us_phone"]),
        minLength: z.number().int().min(1).max(254).optional(),
        maxLength: z.number().int().min(1).max(254).optional(),
      })
      .strict(),
  })
  .strict();
export type ContactFieldConfig = z.infer<typeof contactFieldSchema>;

const stepBase = {
  key: stepKeySchema,
  prompt: z.string().min(1).max(200),
  helpText: z.string().max(300).optional(),
  required: z.literal(true),
  next: z.array(branchRuleSchema).max(12),
  defaultNext: stepTargetSchema,
  leadMapping: leadMappingSchema.optional(),
};

export const funnelStepSchema = z.discriminatedUnion("type", [
  z.object({ ...stepBase, type: z.literal("zip") }).strict(),
  z
    .object({
      ...stepBase,
      type: z.literal("single_choice"),
      options: z
        .array(z.object({ value: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().min(1).max(80) }).strict())
        .min(2)
        .max(12),
    })
    .strict(),
  z
    .object({
      ...stepBase,
      type: z.literal("contact"),
      fields: z.array(contactFieldSchema).min(1).max(6),
    })
    .strict(),
  z.object({ ...stepBase, type: z.literal("consent") }).strict(),
]);
export type FunnelStepConfig = z.infer<typeof funnelStepSchema>;
export type ZipStepConfig = Extract<FunnelStepConfig, { type: "zip" }>;
export type ChoiceStepConfig = Extract<FunnelStepConfig, { type: "single_choice" }>;
export type ContactStepConfig = Extract<FunnelStepConfig, { type: "contact" }>;
export type ConsentStepConfig = Extract<FunnelStepConfig, { type: "consent" }>;

export const presentationCopySchema = z
  .object({
    headline: z.string().min(1).max(140),
    subheadline: z.string().max(280).optional(),
    heroImageUrl: httpPathOrUrlSchema.optional(),
    offerBullets: z.array(z.string().min(1).max(140)).max(6).optional(),
  })
  .strict();
export type PresentationCopyConfig = z.infer<typeof presentationCopySchema>;

export const presentationVariantSchema = z
  .object({
    variantKey: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
    match: z
      .object({
        utm_campaign: z.string().min(1).max(256).optional(),
        campaign_id: z.string().min(1).max(128).optional(),
        adset_id: z.string().min(1).max(128).optional(),
        ad_id: z.string().min(1).max(128).optional(),
      })
      .strict()
      .refine((match) => Object.values(match).some((v) => v !== undefined), "match needs at least one key"),
    copy: presentationCopySchema.partial(),
  })
  .strict();
export type PresentationVariantConfig = z.infer<typeof presentationVariantSchema>;

export const funnelConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    entryStepKey: stepKeySchema,
    steps: z.array(funnelStepSchema).min(2).max(24),
    presentation: z
      .object({
        default: presentationCopySchema,
        variants: z.array(presentationVariantSchema).max(50),
      })
      .strict(),
    consent: z
      .object({
        disclosureVersionKey: z.string().min(1).max(80),
        submitButtonLabel: z.string().min(1).max(60),
        /** `{{brand}}`, `{{legalEntity}}`, and `{{sellers}}` are substituted at render time. */
        disclosureTemplate: z.string().min(1).max(4000),
        sellerNames: z.array(z.string().min(1).max(120)).min(1).max(10),
        completion: z
          .object({ headline: z.string().min(1).max(140), body: z.string().min(1).max(600) })
          .strict(),
      })
      .strict(),
    disqualifications: z.record(
      z.string().min(1).max(40),
      z.object({ headline: z.string().min(1).max(140), body: z.string().min(1).max(600) }).strict()
    ),
    sessionTtlHours: z.number().int().min(1).max(720),
  })
  .strict();
export type FunnelConfig = z.infer<typeof funnelConfigSchema>;

export const funnelBrandSchema = z
  .object({
    brandKey: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
    displayName: z.string().min(1).max(80),
    legalEntityName: z.string().min(1).max(120),
    supportEmail: z.string().max(120).optional(),
    supportPhone: z.string().max(40).optional(),
    privacyPolicyUrl: httpPathOrUrlSchema,
    termsUrl: httpPathOrUrlSchema,
    theme: z
      .object({
        primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        logoUrl: httpPathOrUrlSchema.optional(),
        fontFamily: z.enum(["inter", "system"]).optional(),
      })
      .strict(),
    domains: z
      .array(
        z
          .object({
            hostname: z.string().regex(/^[a-z0-9.-]{1,120}$/),
            defaultFunnelKey: z.string().regex(FUNNEL_KEY_PATTERN),
            status: z.enum(["active", "disabled"]),
          })
          .strict()
      )
      .min(1)
      .max(20),
  })
  .strict();
export type FunnelBrandConfig = z.infer<typeof funnelBrandSchema>;

export const funnelDefinitionSchema = z
  .object({
    funnelKey: z.string().regex(FUNNEL_KEY_PATTERN),
    brandKey: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
    leadTypeKey: z.enum(CAMPAIGN_LEAD_TYPE_KEYS),
    status: z.enum(["draft", "active", "retired"]),
    publishedVersion: z.number().int().positive().nullable(),
  })
  .strict();
export type FunnelDefinition = z.infer<typeof funnelDefinitionSchema>;

export type FunnelVersion = {
  funnelKey: string;
  version: number;
  status: "draft" | "published" | "retired";
  /** sha256 of canonical JSON. */
  configHash: string;
  config: FunnelConfig;
};
