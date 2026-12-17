/**
 * Retry replay guard for the legacy LeadCapture.io webhook lane.
 *
 * The legacy lane inserts one SourceLeadEvent per request, so a provider retry
 * of the same submission produces a second lead. That matters downstream:
 * recordExternalWebhookAttempt, recordGhlAssociationDispatchOutbox, and
 * recordCompanySheetsCampaignIntent all act on `routing_matched`, and
 * evaluateSourceLeadEventCorrelation returns early for a generated source lead
 * id. A retried form post with no provider `lead_id` therefore routes and
 * delivers a second time instead of being recognized as a duplicate.
 *
 * A retry is only collapsed when the provider named the submission. The
 * provider's own documentation says every webhook payload carries a `lead_id`,
 * that a retry and a manual resend send the same payload, and that the
 * receiving end should deduplicate on `lead_id`. That identity is exact, so
 * collapsing on it cannot discard a different submission.
 *
 * A synthesized `gen-<hash>` identity is never collapsed. It hashes route key,
 * phone, email, and a `submitted_at` that legacy intake can derive from a
 * date-only field, so two genuine submissions by one consumer on one funnel and
 * day produce the same hash. No time window fixes that: the provider retries
 * across roughly two and a half hours (immediate, 1m, 5m, 30m, 2h) and a manual
 * resend has no deadline, so any window wide enough to cover a retry is also
 * wide enough to swallow a real second submission. A form that sends no
 * provider id keeps today's behavior — one event per request, with the existing
 * correlation check — and the fix for it is to configure the id at the
 * provider, not to guess here.
 */

const REPLAY_GUARD_FLAG = "SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD";

const ENABLED_VALUES = new Set(["true", "on", "1", "yes"]);

/**
 * Off until explicitly enabled, so merging this changes no intake behavior
 * anywhere the flag is unset. Rollout turns it on one environment at a time,
 * and clearing the flag is the rollback.
 */
export function isLegacyReplayGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[REPLAY_GUARD_FLAG]?.trim().toLowerCase() ?? "";
  if (!raw) return false;
  return ENABLED_VALUES.has(raw);
}

export type LegacyIntakeIdentityOutcome =
  /** Existing event already normalized: return it untouched. */
  | "replay_existing"
  /** Existing event never normalized (interrupted first attempt): finish it in place. */
  | "resume_existing"
  /** No event this request may reuse: insert one. */
  | "create_new";

export type LegacyIntakeIdentityReason =
  | "guard_disabled"
  | "no_existing_event"
  | "provider_source_lead_id"
  /** Synthesized identity: not exact enough to collapse, so a lead is recorded. */
  | "synthesized_identity_not_collapsible";

export type LegacyIntakeIdentityDecision = {
  outcome: LegacyIntakeIdentityOutcome;
  reason: LegacyIntakeIdentityReason;
};

export type LegacyIntakeExistingEvent = {
  normalized: boolean;
};

export function decideLegacyIntakeIdentity(input: {
  guardEnabled: boolean;
  /** True when SA360 synthesized the id rather than reading a provider `lead_id`. */
  sourceLeadIdGenerated: boolean;
  existing: LegacyIntakeExistingEvent | null;
}): LegacyIntakeIdentityDecision {
  if (!input.guardEnabled) {
    return { outcome: "create_new", reason: "guard_disabled" };
  }
  if (!input.existing) {
    return { outcome: "create_new", reason: "no_existing_event" };
  }
  if (input.sourceLeadIdGenerated) {
    return { outcome: "create_new", reason: "synthesized_identity_not_collapsible" };
  }
  return {
    outcome: input.existing.normalized ? "replay_existing" : "resume_existing",
    reason: "provider_source_lead_id",
  };
}
