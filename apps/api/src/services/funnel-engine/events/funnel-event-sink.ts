import { randomUUID } from "node:crypto";

import type { FunnelEvent, FunnelEventDraft, FunnelSession } from "../types.js";

/**
 * Append-only analytics sink (Phase 0 section 6.11). Events never carry names,
 * email, phone, IP address, raw ZIP, or raw attribution values beyond the
 * analytics allowlist (`campaign_id`, `adset_id`, `ad_id`, `utm_campaign`,
 * `placement`).
 */
export interface FunnelEventSink {
  emit(session: FunnelSession, drafts: readonly FunnelEventDraft[], now: Date): void;
}

export const NOOP_FUNNEL_EVENT_SINK: FunnelEventSink = { emit() {} };

/** Bounded in-memory sink for the proof of concept and tests. Nothing is durable. */
export class InMemoryFunnelEventSink implements FunnelEventSink {
  private readonly buffer: FunnelEvent[] = [];

  constructor(private readonly maxEvents = 5_000) {}

  emit(session: FunnelSession, drafts: readonly FunnelEventDraft[], now: Date): void {
    for (const draft of drafts) {
      this.buffer.push({
        ...draft,
        eventId: randomUUID(),
        sessionId: session.sessionId,
        funnelKey: session.funnelKey,
        funnelVersion: session.funnelVersion,
        brandKey: session.brandKey,
        presentationVariant: session.presentationVariant,
        occurredAt: now.toISOString(),
      });
    }
    if (this.buffer.length > this.maxEvents) this.buffer.splice(0, this.buffer.length - this.maxEvents);
  }

  list(): readonly FunnelEvent[] {
    return this.buffer;
  }

  clear(): void {
    this.buffer.length = 0;
  }
}
