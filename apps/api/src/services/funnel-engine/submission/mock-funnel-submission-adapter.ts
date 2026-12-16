import { createHash } from "node:crypto";

import { lifecycleEventSchema } from "../../../schemas/lifecycle-event.schema.js";
import type {
  FunnelSubmissionAdapter,
  FunnelSubmissionPayload,
  FunnelSubmissionResult,
} from "./funnel-submission-adapter.js";

export type MockAdapterLogger = { info(summary: Record<string, unknown>, message: string): void };

export type MockSubmissionSummary = {
  adapter: "mock";
  reference: string;
  funnelKey: string;
  funnelVersion: string;
  brandKey: string;
  presentationVariant: string;
  state: string;
  hasFirstTouchAttribution: boolean;
  hasSubsequentTouch: boolean;
  consentVersion: string;
};

const MAX_TRACKED_KEYS = 1_000;

/**
 * The only submission adapter in Phase 1. It validates the payload against the
 * strict lifecycle schema, logs a redacted summary (no names, email, phone, IP,
 * ZIP, or attribution values), and returns a synthetic reference.
 *
 * It has no database client, queue producer, HTTP client, or reference to any
 * delivery, routing, or GHL module, and the isolation test keeps it that way.
 */
export class MockFunnelSubmissionAdapter implements FunnelSubmissionAdapter {
  readonly name = "mock" as const;
  private readonly seen = new Map<string, string>();
  private readonly summaries: MockSubmissionSummary[] = [];
  private callCount = 0;

  constructor(private readonly logger?: MockAdapterLogger) {}

  async submit(input: { payload: FunnelSubmissionPayload; idempotencyKey: string }): Promise<FunnelSubmissionResult> {
    this.callCount += 1;
    const existing = this.seen.get(input.idempotencyKey);
    if (existing) return { reference: existing, status: "duplicate" };

    const lifecycle = lifecycleEventSchema.parse(input.payload.lifecycle);
    const reference = `mock_${createHash("sha256").update(input.idempotencyKey, "utf8").digest("hex").slice(0, 16)}`;
    this.seen.set(input.idempotencyKey, reference);
    if (this.seen.size > MAX_TRACKED_KEYS) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    const routing = (lifecycle.routing ?? {}) as Record<string, unknown>;
    const consent = (input.payload.proofEnvelope.consent ?? {}) as Record<string, unknown>;
    const summary: MockSubmissionSummary = {
      adapter: "mock",
      reference,
      funnelKey: String(routing.funnel_key ?? ""),
      funnelVersion: String(routing.funnel_version ?? ""),
      brandKey: String(routing.brand_key ?? ""),
      presentationVariant: String(routing.presentation_variant ?? ""),
      state: lifecycle.contact.state ?? "",
      hasFirstTouchAttribution: Boolean(lifecycle.attribution?.campaign_id || lifecycle.attribution?.fbclid),
      hasSubsequentTouch: routing.subsequent_touch !== undefined,
      consentVersion: String(consent.consent_version ?? ""),
    };
    this.summaries.push(summary);
    if (this.summaries.length > 50) this.summaries.shift();
    this.logger?.info({ ...summary }, "funnel mock submission accepted");
    return { reference, status: "accepted" };
  }

  get trackedKeys(): number {
    return this.seen.size;
  }

  /** Number of `submit` calls, including duplicates. */
  get submitCalls(): number {
    return this.callCount;
  }

  /** Redacted, bounded summaries only. The payload itself is not retained. */
  get redactedSummaries(): readonly MockSubmissionSummary[] {
    return this.summaries;
  }
}
