import type { FunnelViewError } from "@sa360/shared";

import type { FunnelAttribution } from "./attribution/attribution-capture.js";

export type FunnelSessionStatus = "active" | "completed" | "disqualified" | "expired";

export type FunnelContact = {
  firstName: string;
  lastName: string;
  email: string;
  phoneE164: string;
};

export type FunnelSessionGeo = {
  zip5: string;
  state: string;
  available: boolean;
  source: string;
};

export type FunnelSessionAttribution = {
  /** Immutable for the life of the session. */
  firstTouch: Readonly<FunnelAttribution>;
  /** The most recent differing capture on a resumed session. Never replaces `firstTouch`. */
  lastObserved?: Readonly<FunnelAttribution>;
  observedCount: number;
};

export type FunnelRejection = {
  stepKey: string;
  errors: FunnelViewError[];
  /** The visitor's own rejected input, echoed back to prefill the form. */
  values?: Record<string, string>;
};

export type FunnelSession = {
  sessionId: string;
  /** sha256 of the opaque cookie token. The raw token is never stored. */
  tokenHash: string;
  funnelKey: string;
  funnelVersion: number;
  brandKey: string;
  host: string;
  status: FunnelSessionStatus;
  currentStepKey: string;
  /** Visited step keys before the current one, for back navigation. */
  history: string[];
  answers: Record<string, string>;
  contact?: FunnelContact;
  geo?: FunnelSessionGeo;
  disqualification?: { key: string; stepKey: string };
  attribution: FunnelSessionAttribution;
  presentationVariant: string;
  /** Optimistic concurrency counter. Incremented on every state change. */
  revision: number;
  startedAt: string;
  lastActivityAt: string;
  expiresAt: string;
  consentViewedAt?: string;
  completedAt?: string;
  submission?: { adapter: string; reference: string; submittedAt: string };
  lastRejection?: FunnelRejection;
};

export type FunnelEventType =
  | "session_started"
  | "session_resumed"
  | "attribution_observed"
  | "step_viewed"
  | "answer_accepted"
  | "answer_rejected"
  | "step_back"
  | "geo_resolved"
  | "geo_unavailable"
  | "disqualified"
  | "consent_viewed"
  | "consent_accepted"
  | "submission_accepted"
  | "submission_failed"
  | "session_expired";

/** No PII: no names, email, phone, IP, or raw ZIP. */
export type FunnelEventData = Record<string, string | number | boolean>;

export type FunnelEventDraft = {
  type: FunnelEventType;
  stepKey?: string;
  data?: FunnelEventData;
};

export type FunnelEvent = FunnelEventDraft & {
  eventId: string;
  sessionId: string;
  funnelKey: string;
  funnelVersion: number;
  brandKey: string;
  presentationVariant: string;
  occurredAt: string;
};
