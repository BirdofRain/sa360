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
 * Identity precision decides how long a match can be trusted. A provider
 * `lead_id` names one submission for as long as the row exists. A generated id
 * is a content hash over route key + phone + email + submitted_at, and legacy
 * submitted_at can be synthesized from a date-only field, so two genuine
 * submissions by the same consumer on the same funnel and day collide. A
 * generated id therefore only collapses inside a bounded retry window; past it,
 * intake keeps today's behavior and records a separate lead.
 *
 * Inside the window that collision is not distinguishable from a retry, so a
 * second genuine submission matching every hash input is collapsed and the
 * lead is not recorded. That is why the guard stays off for any route whose
 * forms do not send `lead_id` or `ref_id` until a provider id is configured.
 */

const REPLAY_GUARD_FLAG = "SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD";
const REPLAY_WINDOW_FLAG = "SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS";

/** Covers provider retry/backoff schedules without spanning a resubmission. */
export const DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS = 900;

const ENABLED_VALUES = new Set(["true", "on", "1", "yes"]);

/**
 * Off until explicitly enabled, so merging this changes no intake behavior
 * anywhere the flag is unset. Rollout turns it on one environment at a time,
 * starting with isolated staging, and clearing the flag is the rollback.
 */
export function isLegacyReplayGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[REPLAY_GUARD_FLAG]?.trim().toLowerCase() ?? "";
  if (!raw) return false;
  return ENABLED_VALUES.has(raw);
}

export type LegacyReplayWindow = {
  seconds: number;
  /** `invalid_env` keeps intake running on the default and asks the caller to log. */
  source: "default" | "env" | "invalid_env";
};

export function resolveLegacyReplayWindow(
  env: NodeJS.ProcessEnv = process.env
): LegacyReplayWindow {
  const raw = env[REPLAY_WINDOW_FLAG]?.trim() ?? "";
  if (!raw) return { seconds: DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS, source: "default" };
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { seconds: DEFAULT_LEGACY_REPLAY_WINDOW_SECONDS, source: "invalid_env" };
  }
  return { seconds: Math.floor(parsed), source: "env" };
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
  | "generated_fingerprint_within_window"
  | "generated_fingerprint_window_elapsed";

export type LegacyIntakeIdentityDecision = {
  outcome: LegacyIntakeIdentityOutcome;
  reason: LegacyIntakeIdentityReason;
};

export type LegacyIntakeExistingEvent = {
  receivedAt: Date;
  normalized: boolean;
};

export function decideLegacyIntakeIdentity(input: {
  guardEnabled: boolean;
  /** True when SA360 synthesized the id rather than reading a provider `lead_id`. */
  sourceLeadIdGenerated: boolean;
  existing: LegacyIntakeExistingEvent | null;
  now: Date;
  windowSeconds: number;
}): LegacyIntakeIdentityDecision {
  if (!input.guardEnabled) {
    return { outcome: "create_new", reason: "guard_disabled" };
  }
  if (!input.existing) {
    return { outcome: "create_new", reason: "no_existing_event" };
  }

  let reason: LegacyIntakeIdentityReason;
  if (!input.sourceLeadIdGenerated) {
    reason = "provider_source_lead_id";
  } else if (withinReplayWindow(input.existing.receivedAt, input.now, input.windowSeconds)) {
    reason = "generated_fingerprint_within_window";
  } else {
    return { outcome: "create_new", reason: "generated_fingerprint_window_elapsed" };
  }

  return {
    outcome: input.existing.normalized ? "replay_existing" : "resume_existing",
    reason,
  };
}

/**
 * A clock that moved backwards, or a stored receipt in the future, must not
 * widen the window, so the comparison uses absolute distance.
 */
function withinReplayWindow(receivedAt: Date, now: Date, windowSeconds: number): boolean {
  const receipt = receivedAt.getTime();
  const current = now.getTime();
  if (!Number.isFinite(receipt) || !Number.isFinite(current)) return false;
  return Math.abs(current - receipt) <= windowSeconds * 1000;
}
