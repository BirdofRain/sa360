import type { LifecycleEventSchema } from "../../../schemas/lifecycle-event.schema.js";

export type ConsentEvidence = {
  disclosureVersionKey: string;
  disclosureTextHash: string;
  disclosureText: string;
  sellerNames: string[];
  checkboxState: true;
  submitButtonLabel: string;
  consentedAt: string;
  /** Forwarded client IP. Marked unverified until a trusted-hop rule exists (Phase 0 section 9). */
  ipAddress?: string;
  ipTrust: "unverified";
  userAgent?: string;
  /** Funnel URL without query string or PII. */
  pageUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
};

export type FunnelSubmissionPayload = {
  /** Validated against `lifecycleEventSchema`. */
  lifecycle: LifecycleEventSchema;
  /**
   * The same lifecycle fields plus the root-level proof keys
   * `extractLeadProofPacket` reads (`consent`, `landing_page_url`, `ip_address`,
   * `user_agent`, `submitted_at`, `source_lead_id`).
   */
  proofEnvelope: Record<string, unknown>;
};

export type FunnelSubmissionResult = {
  reference: string;
  status: "accepted" | "duplicate" | "rejected";
  reason?: string;
};

export interface FunnelSubmissionAdapter {
  /** Phase 1 has one adapter. `source_intake` is added only by a later, authorized phase. */
  readonly name: "mock";
  submit(input: {
    payload: FunnelSubmissionPayload;
    idempotencyKey: string;
  }): Promise<FunnelSubmissionResult>;
}
