import type { SourceLeadEvent, SourceLeadEventStatus } from "@prisma/client";
import { lifecycleEventSchema } from "../../schemas/lifecycle-event.schema.js";
import { prisma } from "../../lib/db.js";
import { logger } from "../../lib/logger.js";
import {
  claimSourceLeadEventByCanonicalIdentity,
  updateSourceLeadEvent,
} from "../../repositories/source-lead-event.repository.js";
import { trackCampaignInventorySafely } from "../lead-inventory/campaign-inventory-tracking.service.js";
import type { CampaignInventoryTrackingResult } from "../lead-inventory/campaign-inventory-tracking.service.js";
import { persistRoutingAndDuplicate } from "./source-intake-routing-persist.js";
import {
  canNormalizeLeadCaptureIoWebhook,
  inferLeadCaptureIoRoutingKeys,
  normalizeLeadCaptureIoWebhookToLifecyclePayload,
  type LeadCaptureIoSourceSystem,
} from "./leadcapture-io-normalizer.js";
import {
  applyLeadCaptureEndpointDefaults,
  materializeLeadCapturePayload,
  resolveLeadCaptureLeadId,
  resolveLeadCaptureRouteKey,
} from "./leadcapture-payload-resolver.js";
import { stripLeadCaptureInternalMetadata } from "../../lib/leadcapture-webhook-body.js";
import { isLegacyLeadCaptureCampaignPausedForNextGen } from "./leadcapture-nextgen-canary-gate.service.js";
import { resolveNextGenSourceIdentity } from "./leadcapture-nextgen-source-identity.js";
import { observeNextGenSourceFunnelSafely } from "./source-funnel.service.js";
import { campaignAgeReferenceDate } from "../consumer-age/campaign-dob-age.js";
import {
  decideLegacyIntakeIdentity,
  isLegacyReplayGuardEnabled,
  resolveLegacyReplayWindow,
  type LegacyIntakeIdentityDecision,
} from "./leadcapture-legacy-replay-guard.js";

export type LeadCaptureIoIntakeInput = {
  rawPayload: Record<string, unknown>;
  routeKeyFromPath?: string;
  webhookRequestLogId?: string;
  /**
   * Stable receipt instant for this event. When omitted, one clock read is
   * stored on the row and passed into normalization. Retries of the same
   * row use that stored value rather than a new clock.
   */
  receivedAt?: string;
  trackCampaignInventoryImpl?: typeof trackCampaignInventorySafely;
  observeSourceFunnelImpl?: typeof observeNextGenSourceFunnelSafely;
  claimSourceLeadEventImpl?: typeof claimSourceLeadEventByCanonicalIdentity;
  /** Test override for the replay guard flags; production reads process.env. */
  env?: NodeJS.ProcessEnv;
};

export type SourceLeadIntakeResult = {
  ok: true;
  provider: "leadcapture_io";
  sourceEventId: string;
  status: SourceLeadEventStatus;
  sourceRouteKey: string;
  sourceLeadId: string;
  sourceLeadIdGenerated?: boolean;
  normalizedLeadUid: string;
  matched: boolean;
  matchedRuleId?: string;
  destinationClientAccountId?: string;
  destinationLocationIdGhl?: string;
  routingDryRunDecisionId?: string;
  nextAction: string;
  devWarning?: string;
  inventoryTracking?: CampaignInventoryTrackingResult;
  /** True when this request was collapsed onto an earlier event instead of inserting one. */
  duplicate?: boolean;
  replayReason?: LegacyIntakeIdentityDecision["reason"];
};

function resolveLeadCaptureSourceSystem(raw: Record<string, unknown>): LeadCaptureIoSourceSystem {
  const v = typeof raw.sa360_source_system === "string" ? raw.sa360_source_system.trim() : "";
  return v === "leadcapture_io_nextgen" ? "leadcapture_io_nextgen" : "leadcapture_io_legacy";
}

function resolveLeadCaptureSourceType(raw: Record<string, unknown>): "webhook" | "lead_form" {
  const t = typeof raw.sa360_source_type === "string" ? raw.sa360_source_type.trim() : "";
  if (t === "webhook") return "webhook";
  return "lead_form";
}

function trimOrUndefined(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Report the first event for this identity without touching it. Nothing is
 * normalized, routed, enriched, or scheduled again, so a retry cannot add a
 * second delivery. `matched` restates what the stored routing decided rather
 * than re-deciding it.
 */
function presentLegacyIdempotentReplay(
  event: SourceLeadEvent,
  decision: LegacyIntakeIdentityDecision,
  sourceLeadIdGenerated: boolean
): SourceLeadIntakeResult {
  const persistedRouting = asRecord(event.routingResultJson);
  const persistedMatched =
    persistedRouting?.matched === true && Boolean(event.clientAccountIdResolved);
  return {
    ok: true,
    provider: "leadcapture_io",
    sourceEventId: event.id,
    status: event.status,
    sourceRouteKey: event.sourceRouteKey ?? "UNKNOWN_ROUTE",
    sourceLeadId: event.sourceLeadId ?? "",
    sourceLeadIdGenerated,
    normalizedLeadUid: event.sourceLeadUid ?? "",
    matched: persistedMatched,
    matchedRuleId: event.routingRuleIdResolved ?? undefined,
    destinationClientAccountId: event.clientAccountIdResolved ?? undefined,
    destinationLocationIdGhl: event.destinationLocationIdResolved ?? undefined,
    routingDryRunDecisionId: event.routingDryRunDecisionId ?? undefined,
    duplicate: true,
    replayReason: decision.reason,
    nextAction: "Idempotent replay — existing SourceLeadEvent returned.",
  };
}

/** Process LeadCapture.io webhook: store raw, normalize, route, duplicate check — no GHL delivery. */
export async function processLeadCaptureIoWebhookIntake(
  input: LeadCaptureIoIntakeInput
): Promise<SourceLeadIntakeResult> {
  const rawStored = stripLeadCaptureInternalMetadata(input.rawPayload);
  if (!canNormalizeLeadCaptureIoWebhook(rawStored, input.routeKeyFromPath)) {
    throw new Error("invalid_leadcapture_io_payload");
  }

  const raw = applyLeadCaptureEndpointDefaults(rawStored, input.routeKeyFromPath);
  const requestedReceipt = input.receivedAt?.trim() ?? "";
  const now =
    requestedReceipt && campaignAgeReferenceDate(requestedReceipt) ? new Date(requestedReceipt) : new Date();
  const routingHints = inferLeadCaptureIoRoutingKeys(raw, input.routeKeyFromPath);
  const routeKey = resolveLeadCaptureRouteKey(raw, input.routeKeyFromPath);
  if (isLegacyLeadCaptureCampaignPausedForNextGen(routeKey)) {
    throw new Error("legacy_campaign_paused_for_nextgen_canary");
  }
  const { leadId, sourceLeadIdGenerated } = resolveLeadCaptureLeadId(raw, routeKey);
  const sourceSystem = resolveLeadCaptureSourceSystem(raw);
  const sourceType = resolveLeadCaptureSourceType(raw);

  const env = input.env ?? process.env;
  const guardEnabled = isLegacyReplayGuardEnabled(env);
  const replayWindow = resolveLegacyReplayWindow(env);
  if (replayWindow.source === "invalid_env") {
    logger.warn("source_intake.leadcapture.replay_window_invalid", {
      flag: "SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS",
      fallbackSeconds: replayWindow.seconds,
    });
  }

  // The claim serializes concurrent retries of one identity on an advisory
  // lock, so only the first of a burst inserts. The decision is captured here
  // because the predicate is the only place that sees the existing row.
  let identityDecision: LegacyIntakeIdentityDecision = {
    outcome: "create_new",
    reason: guardEnabled ? "no_existing_event" : "guard_disabled",
  };
  const claimEvent = input.claimSourceLeadEventImpl ?? claimSourceLeadEventByCanonicalIdentity;
  const claim = await claimEvent(
    {
      sourceProvider: "leadcapture_io",
      sourceSystem,
      sourceType,
      sourceRouteKey: routeKey,
      sourceCampaignId: routeKey,
      sourceCampaignName: routingHints.campaignName ?? null,
      sourceFunnelName: routingHints.funnelName ?? null,
      sourceLeadId: leadId,
      sourceLeadUid: `leadcaptureio-${sourceSystem}-${leadId}`,
      webhookRequestLogId: input.webhookRequestLogId ?? null,
      status: "received",
      rawPayloadJson: rawStored as object,
      receivedAt: now,
    },
    prisma,
    (existing) => {
      identityDecision = decideLegacyIntakeIdentity({
        guardEnabled,
        sourceLeadIdGenerated,
        existing: {
          receivedAt: existing.receivedAt,
          normalized: existing.normalizedPayloadJson !== null,
        },
        now,
        windowSeconds: replayWindow.seconds,
      });
      return identityDecision.outcome !== "create_new";
    }
  );
  const event = claim.event;

  if (!claim.created && identityDecision.outcome === "replay_existing") {
    logger.info("source_intake.leadcapture.idempotent_replay", {
      sourceEventId: event.id,
      sourceRouteKey: routeKey,
      replayReason: identityDecision.reason,
      sourceLeadIdGenerated,
    });
    return presentLegacyIdempotentReplay(event, identityDecision, sourceLeadIdGenerated);
  }

  /**
   * An interrupted first attempt is finished on its own row, so the receipt
   * stored then stays the first SA360 intake timestamp. Normalization and the
   * consumer-age reference read that receipt, never the retry's clock.
   */
  const receiptAt = claim.created ? now : event.receivedAt;

  const normalized = normalizeLeadCaptureIoWebhookToLifecyclePayload(raw, {
    routeKeyFromPath: input.routeKeyFromPath,
    receivedAt: receiptAt.toISOString(),
  });
  const parsed = lifecycleEventSchema.safeParse(normalized);
  if (!parsed.success) {
    await updateSourceLeadEvent(event.id, {
      status: "needs_review",
      errorSummary: "Normalized payload failed lifecycle schema validation.",
      normalizedAt: now,
    });
    return {
      ok: true,
      provider: "leadcapture_io",
      sourceEventId: event.id,
      status: "needs_review",
      sourceRouteKey: routeKey,
      sourceLeadId: leadId,
      sourceLeadIdGenerated,
      normalizedLeadUid: normalized.contact.lead_uid,
      matched: false,
      nextAction: "Review and approve delivery in Admin C.O.C.",
    };
  }

  await updateSourceLeadEvent(event.id, {
    status: "normalized",
    normalizedPayloadJson: parsed.data as object,
    normalizedAt: now,
  });

  /**
   * Record the page/form identity this lead actually arrived from so a
   * pre-registered confirmed source stops reading "Waiting for first lead".
   * Observation never creates or changes a confirmed origin.
   */
  const observeFunnel = input.observeSourceFunnelImpl ?? observeNextGenSourceFunnelSafely;
  const funnelObservation = await observeFunnel({
    identity: resolveNextGenSourceIdentity(
      materializeLeadCapturePayload(raw, { routeKeyFromPath: input.routeKeyFromPath }),
      routeKey
    ),
    seenAt: receiptAt,
  });

  const { routing, status } = await persistRoutingAndDuplicate(
    event.id,
    parsed.data,
    raw,
    "leadcapture_io",
    sourceSystem,
    routeKey,
    leadId,
    sourceLeadIdGenerated,
    receiptAt.toISOString(),
    now,
    {
      sourceFunnelId: funnelObservation.sourceFunnel?.id ?? null,
      extraEnrichmentMetadata: {
        sourceFunnelId: funnelObservation.sourceFunnel?.id ?? null,
        sourceFunnelObserved: funnelObservation.observed,
        sourceFunnelAssociationStatus:
          funnelObservation.sourceFunnel?.associationStatus ?? null,
        sourceFunnelIdentityConflict: Boolean(funnelObservation.identityConflict),
      },
    }
  );

  const trackInventory = input.trackCampaignInventoryImpl ?? trackCampaignInventorySafely;
  const inventoryTracking = await trackInventory({
    sourceLeadEventId: event.id,
    sourceLane: "leadcapture_io",
  });

  return {
    ok: true,
    provider: "leadcapture_io",
    sourceEventId: event.id,
    status,
    sourceRouteKey: routeKey,
    sourceLeadId: leadId,
    sourceLeadIdGenerated,
    normalizedLeadUid: parsed.data.contact.lead_uid,
    matched: routing.matched,
    matchedRuleId: routing.matchedRuleId,
    destinationClientAccountId: routing.destinationClientAccountId,
    destinationLocationIdGhl: routing.destinationLocationIdGhl,
    routingDryRunDecisionId: routing.routingDryRunDecisionId,
    nextAction: "Review and approve delivery in Admin C.O.C.",
    inventoryTracking,
  };
}

export type SourceLeadIntakeServiceDeps = {
  prisma: typeof prisma;
};

export { prisma as defaultSourceLeadIntakePrisma };
