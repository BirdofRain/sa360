/**
 * Native funnel submission and conversion attribution contract.
 *
 * contractVersion: native_funnel_v1
 *
 * Design only. Nothing in this module writes, and nothing calls it from a
 * request path yet: `/f/{slug}` renders copy and accepts no submission, so
 * there is no live native intake to attribute. What this module fixes is the
 * shape a future native intake adapter must produce, so that when intake is
 * built it keys off the funnel identity this sprint created instead of
 * inventing a second one.
 *
 * Why the shape matters now: the core routing engine reads `SourceLeadEvent`
 * and resolves a client from `sourceProvider` plus a source key. If a native
 * submission arrived without a stable, funnel-scoped key, two duplicates of
 * one funnel would be indistinguishable downstream — exactly the isolation the
 * duplication rules exist to guarantee. Deciding the key here, while nothing
 * depends on it, keeps that decision reviewable.
 *
 * Deliberately not done here:
 * - No change to the routing engine, the webhook adapters, or delivery.
 * - No `SourceLeadSystem` enum value. Intake cannot be implemented until one
 *   exists, and that enum belongs to the Auth/Account lane. The required
 *   addition is named in `NATIVE_FUNNEL_INTAKE_BLOCKERS` rather than added.
 * - No `ClientCampaignSourceBinding` row. A native funnel is bound to a client
 *   campaign by the existing operator review path, not by being created.
 */

import {
  NATIVE_FUNNEL_CONTRACT_VERSION,
  NATIVE_FUNNEL_PROVIDER,
  nativeFunnelPublicRoute,
  normalizeNativeFunnelSlug,
} from "./native-funnel.js";

/** Prefix for the campaign/source key a native funnel submission would carry. */
export const NATIVE_FUNNEL_SOURCE_KEY_PREFIX = "sa360_funnel:" as const;

/**
 * `SourceLeadSystem` value a native intake adapter needs. It does not exist in
 * the schema yet; this is the name to add when intake is authorized.
 */
export const NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM = "sa360_native_funnel" as const;

/**
 * Everything that must be true before a native funnel can accept a real
 * submission. Each item is somebody's explicit decision, not a leftover.
 */
export const NATIVE_FUNNEL_INTAKE_BLOCKERS: readonly string[] = [
  `SourceLeadSystem needs a '${NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM}' value (Auth/Account lane owns the enum).`,
  "A native submission endpoint must exist. /f/{slug} renders copy only and posts nothing.",
  "Consent and disclosure copy for a native form must be reviewed before any field is collected.",
  "Lead delivery stays off per funnel until a client campaign binding is approved by the existing operator review path.",
  "The marketing host for /f/{slug} must be decided before a public form is advertised.",
];

/** The `SourceLeadEvent` columns a native submission would populate. */
export type NativeFunnelSubmissionAttribution = {
  contractVersion: typeof NATIVE_FUNNEL_CONTRACT_VERSION;
  /** `SourceLeadEvent.sourceProvider`. */
  sourceProvider: typeof NATIVE_FUNNEL_PROVIDER;
  /** `SourceLeadEvent.sourceSystem`. Proposed; not yet a schema value. */
  proposedSourceSystem: typeof NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM;
  /** `SourceLeadEvent.sourceType`. A native page is a form, not a webhook. */
  sourceType: "lead_form";
  /** `SourceLeadEvent.sourceRouteKey`. Funnel-scoped, so duplicates differ. */
  sourceRouteKey: string;
  /** `SourceLeadEvent.sourceCampaignId`. Same funnel-scoped key. */
  sourceCampaignId: string;
  /** `SourceLeadEvent.sourceFunnelName`. Operator-facing name, for triage only. */
  sourceFunnelName: string;
  /** Canonical identity. Never shared between a funnel and its duplicate. */
  sourceFunnelId: string;
  publicRoute: string;
  /** Published revision the visitor saw. Immutable, so the copy is recoverable. */
  publishedRevisionNumber: number;
  /** Always false: no native intake path exists yet. */
  intakeReady: false;
  /** Always false: delivery is enabled per client campaign, never by a funnel. */
  deliveryEnabled: false;
};

/**
 * Conversion attribution for a native funnel.
 *
 * A conversion is reported against the funnel identity, not the route, so
 * renaming a funnel or retiring a route cannot re-point history. `countsAvailable`
 * is false because no counts are produced by this sprint.
 */
export type NativeFunnelConversionAttribution = {
  contractVersion: typeof NATIVE_FUNNEL_CONTRACT_VERSION;
  sourceProvider: typeof NATIVE_FUNNEL_PROVIDER;
  sourceFunnelId: string;
  sourceCampaignId: string;
  /** Attribution key a conversion event would join on. */
  conversionKey: string;
  countsAvailable: false;
};

export function nativeFunnelSourceKey(slug: string): string {
  return `${NATIVE_FUNNEL_SOURCE_KEY_PREFIX}${slug}`;
}

export function nativeFunnelSubmissionAttribution(input: {
  sourceFunnelId: string;
  slug: string;
  name: string;
  publishedRevisionNumber: number;
}):
  | { ok: true; attribution: NativeFunnelSubmissionAttribution }
  | { ok: false; reason: "invalid_slug" | "unpublished" } {
  const normalized = normalizeNativeFunnelSlug(input.slug);
  if (!normalized.ok) return { ok: false, reason: "invalid_slug" };
  if (!Number.isInteger(input.publishedRevisionNumber) || input.publishedRevisionNumber < 1) {
    return { ok: false, reason: "unpublished" };
  }
  const sourceKey = nativeFunnelSourceKey(normalized.slug);
  return {
    ok: true,
    attribution: {
      contractVersion: NATIVE_FUNNEL_CONTRACT_VERSION,
      sourceProvider: NATIVE_FUNNEL_PROVIDER,
      proposedSourceSystem: NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM,
      sourceType: "lead_form",
      sourceRouteKey: sourceKey,
      sourceCampaignId: sourceKey,
      sourceFunnelName: input.name,
      sourceFunnelId: input.sourceFunnelId,
      publicRoute: nativeFunnelPublicRoute(normalized.slug),
      publishedRevisionNumber: input.publishedRevisionNumber,
      intakeReady: false,
      deliveryEnabled: false,
    },
  };
}

export function nativeFunnelConversionAttribution(input: {
  sourceFunnelId: string;
  slug: string;
}): NativeFunnelConversionAttribution | null {
  const normalized = normalizeNativeFunnelSlug(input.slug);
  if (!normalized.ok) return null;
  return {
    contractVersion: NATIVE_FUNNEL_CONTRACT_VERSION,
    sourceProvider: NATIVE_FUNNEL_PROVIDER,
    sourceFunnelId: input.sourceFunnelId,
    sourceCampaignId: nativeFunnelSourceKey(normalized.slug),
    conversionKey: `${NATIVE_FUNNEL_CONTRACT_VERSION}:${input.sourceFunnelId}`,
    countsAvailable: false,
  };
}
