import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../../lib/safe-test-database-url.js";
import { recordGhlAssociationDispatchOutbox } from "../ghl-association-dispatch/ghl-association-dispatch.js";
import { ROUTING_AUTHORITY_SOURCE_ASSOCIATION } from "../routing-source-association.service.js";
import {
  processLeadCaptureIoWebhookIntake,
  type LeadCaptureIoIntakeInput,
} from "./source-lead-intake.service.js";
import type { CampaignInventoryTrackingResult } from "../lead-inventory/campaign-inventory-tracking.service.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);
const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../fixtures/leadcaptureio");

function loadFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(fixtureDir, name), "utf8")) as Record<string, unknown>;
}

/** A legacy post carrying no `lead_id` or `ref_id`, so identity is the `gen-` hash. */
function syntheticIdentityFormPost(overrides: Record<string, unknown>): Record<string, unknown> {
  const raw = loadFixture("leadcaptureio-webhook-sample-legacy-native-form.json");
  delete raw.ref_id;
  delete raw.lead_id;
  return { ...raw, ...overrides };
}

function intakeDeps(): Pick<LeadCaptureIoIntakeInput, "trackCampaignInventoryImpl" | "observeSourceFunnelImpl"> {
  return {
    trackCampaignInventoryImpl: async ({ sourceLeadEventId }) =>
      ({ ok: false, code: "not_normalized", sourceLeadEventId, reasons: ["stubbed_in_test"] }) satisfies
        CampaignInventoryTrackingResult,
    observeSourceFunnelImpl: async () => ({ observed: false, sourceFunnel: null }),
  };
}

/**
 * Replay safety is only worth anything if a retry cannot produce a second
 * delivery. These cases therefore count the delivery intent a configured
 * destination would receive, rather than only counting lead rows.
 *
 * All three intent recorders key on `sourceLeadEventId`
 * (`association:<id>`, `campaign:<client>:<id>`, and the external-webhook
 * `clientAccountId_sourceLeadEventId` unique), so the number of intents a
 * destination can receive is the number of distinct SourceLeadEvent rows that
 * reach `routing_matched`. Each case asserts both halves: how many events N
 * retries resolved to, and how many intents those events produce at a real
 * destination through the real recorder.
 *
 * Nothing here is allowed to leave the box. `fetch` is trapped for the whole
 * file and every case asserts it was never called, so "external delivery
 * disabled" is measured rather than assumed.
 */
describe("Legacy LeadCapture replay delivery-intent safety", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const clientAccountId = `legacy_intent_${stamp}`;
  const routeKey = `LCIO_LEGACY_VET_LIFE_INTENT_${stamp}_VET_FEX`;
  const createdRuleIds: string[] = [];
  const outboxKeys: string[] = [];

  const realFetch = globalThis.fetch;
  let outboundCalls: string[] = [];

  /**
   * Records the delivery intent the configured destination would receive for
   * one intake event, through the production recorder and its real
   * idempotency key. The destination is never activated, so
   * `deliverConfirmedAssociationIfActivated` could only ever return
   * `destination_not_activated`; this records the intent and sends nothing.
   */
  async function recordIntent(destinationLocationIdGhl: string, sourceLeadEventId: string): Promise<void> {
    outboxKeys.push(`association:${sourceLeadEventId}`);
    await recordGhlAssociationDispatchOutbox(
      {
        sourceLeadEventId,
        status: "routing_matched",
        routing: {
          matched: true,
          routingAuthority: ROUTING_AUTHORITY_SOURCE_ASSOCIATION,
          routingDryRunDecisionId: null,
          destinationClientAccountId: clientAccountId,
          destinationLocationIdGhl,
        },
        resolvedAt: new Date(),
      },
      db,
      { SA360_GHL_ONGOING_DELIVERY_ENABLED: "true" }
    );
  }

  /** Each case configures its own destination, so an intent count is that case's. */
  async function intentCount(destinationLocationIdGhl: string): Promise<number> {
    return db.ghlAssociationDispatchOutbox.count({
      where: { clientAccountId, destinationLocationIdGhl },
    });
  }

  async function eventCount(sourceLeadUid: string): Promise<number> {
    return db.sourceLeadEvent.count({ where: { sourceLeadUid } });
  }

  before(async () => {
    const databaseUrl = assertSafeTestDatabaseUrl(integrationUrlRaw);
    process.env.DATABASE_URL = databaseUrl;
    db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

    globalThis.fetch = (async (input: unknown) => {
      const target = typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
      outboundCalls.push(target);
      throw new Error(`blocked outbound request in test: ${target}`);
    }) as typeof fetch;

    await db.clientAccount.create({
      data: { clientAccountId, clientDisplayName: "Legacy Replay Intent Test", status: "active" },
    });
    const rule = await db.campaignRoutingRule.create({
      data: {
        masterClientAccountId: "leadcapture_io",
        clientAccountId,
        clientDisplayName: "Legacy Replay Intent Test",
        matchType: "campaign_id",
        campaignId: routeKey,
        sourcePlatform: "leadcapture_io",
        sourceType: "leadcapture_form",
        active: true,
        deliveryEnabled: false,
      },
    });
    createdRuleIds.push(rule.id);
  });

  beforeEach(() => {
    // Staging turns the guard on explicitly; it ships off.
    process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD = "true";
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS;
    outboundCalls = [];
  });

  after(async () => {
    globalThis.fetch = realFetch;
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD;
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS;
    const events = await db.sourceLeadEvent.findMany({
      where: { sourceRouteKey: routeKey },
      select: { id: true, sourceLeadUid: true },
    });
    const uids = events.map((row) => row.sourceLeadUid).filter((uid): uid is string => Boolean(uid));
    await db.ghlAssociationDispatchOutbox.deleteMany({ where: { idempotencyKey: { in: outboxKeys } } });
    if (uids.length > 0) await db.routingDryRunDecision.deleteMany({ where: { sourceLeadUid: { in: uids } } });
    await db.sourceLeadEvent.deleteMany({ where: { sourceRouteKey: routeKey } });
    await db.campaignRoutingRule.deleteMany({ where: { id: { in: createdRuleIds } } });
    await db.clientAccount.deleteMany({ where: { clientAccountId } });
    await db.$disconnect();
  });

  it("repeated provider ids resolve to the original event and one delivery intent", async () => {
    const destination = `loc_provider_${stamp}`;
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_provider_${stamp}`;
    raw.phone_number = `1941551${stamp.slice(-4)}`;
    raw.email = `provider.${stamp}@example.test`;

    const first = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() });
    assert.equal(first.duplicate ?? false, false);
    assert.equal(first.status, "routing_matched");
    await recordIntent(destination, first.sourceEventId);

    // Two further retries of the same provider id, as a webhook sender would.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const retry = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() });
      assert.equal(retry.duplicate, true, "a repeated provider id must be reported as a replay");
      assert.equal(retry.replayReason, "provider_source_lead_id");
      assert.equal(retry.sourceEventId, first.sourceEventId, "the retry must resolve to the original event");
      await recordIntent(destination, retry.sourceEventId);
    }

    assert.equal(await eventCount(first.normalizedLeadUid), 1, "three posts must leave one lead");
    assert.equal(await intentCount(destination), 1, "three posts must leave one delivery intent");
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");
  });

  it("concurrent retries produce one delivery intent per destination", async () => {
    const destination = `loc_concurrent_${stamp}`;
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_concurrent_${stamp}`;
    raw.phone_number = `1941552${stamp.slice(-4)}`;
    raw.email = `concurrent.${stamp}@example.test`;

    // Four simultaneous deliveries of one submission, which is what a sender
    // retrying on timeout actually produces.
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() }))
    );
    // The advisory lock serializes the claim, so no attempt errors out. A
    // concurrent retry is not rejected and does not become a second lead.
    const rejected = results.filter((r) => r.status === "rejected");
    assert.deepEqual(rejected, [], "concurrent retries must not error");
    const settled = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));

    const eventIds = new Set(settled.map((r) => r.sourceEventId));
    assert.equal(eventIds.size, 1, "concurrent retries must all resolve to one event");

    for (const id of eventIds) await recordIntent(destination, id);

    assert.equal(await eventCount(settled[0].normalizedLeadUid), 1, "concurrent retries must leave one lead");
    assert.equal(await intentCount(destination), 1, "concurrent retries must leave one delivery intent");
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");

    // The bounded cost, asserted rather than described. Attempts that arrive
    // before the first one finishes normalizing all resume the same event, so
    // each repeats routing and writes its own decision row. That is redundant
    // work and a noisier decision log, not a second lead or a second delivery.
    const decisions = await db.routingDryRunDecision.count({
      where: { sourceLeadUid: settled[0].normalizedLeadUid },
    });
    assert.equal(decisions, settled.length, "each concurrent attempt records its own routing decision");
    // They are reported as ordinary intakes, not replays, because none of them
    // found a normalized event. Only a retry arriving after intake finished is
    // labelled a replay.
    assert.deepEqual(
      settled.filter((r) => r.duplicate === true),
      [],
      "a retry racing the first attempt is resumed, not reported as a replay"
    );
  });

  it("a retry after interrupted intake resumes the event instead of adding one", async () => {
    const destination = `loc_interrupted_${stamp}`;
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_interrupted_${stamp}`;
    raw.phone_number = `1941553${stamp.slice(-4)}`;
    raw.email = `interrupted.${stamp}@example.test`;

    // Interrupted intake: the event row exists, normalization never ran.
    const orphan = await db.sourceLeadEvent.create({
      data: {
        sourceProvider: "leadcapture_io",
        sourceSystem: "leadcapture_io_legacy",
        sourceType: "lead_form",
        sourceLeadId: `lc_interrupted_${stamp}`,
        // The uid is written when the event is inserted, so an interruption
        // after the insert leaves it already populated.
        sourceLeadUid: `leadcaptureio-leadcapture_io_legacy-lc_interrupted_${stamp}`,
        sourceRouteKey: routeKey,
        status: "received",
        rawPayloadJson: raw as object,
        receivedAt: new Date(Date.now() - 60_000),
      },
    });
    assert.equal(orphan.normalizedPayloadJson, null);

    const retry = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() });
    assert.equal(retry.sourceEventId, orphan.id, "the retry must resume the interrupted event");
    assert.equal(retry.duplicate ?? false, false, "a resumed event is completed, not reported as a replay");
    assert.equal(retry.status, "routing_matched");
    await recordIntent(destination, retry.sourceEventId);

    const stored = await db.sourceLeadEvent.findUniqueOrThrow({ where: { id: orphan.id } });
    assert.notEqual(stored.normalizedPayloadJson, null, "the resumed event must now be normalized");
    assert.equal(
      stored.receivedAt.toISOString(),
      orphan.receivedAt.toISOString(),
      "the first SA360 intake timestamp must survive the resume"
    );
    assert.equal(await eventCount(retry.normalizedLeadUid), 1, "a resumed retry must leave one lead");
    assert.equal(await intentCount(destination), 1, "a resumed retry must leave one delivery intent");
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");
  });

  it("a generated id retried inside the window yields one intent, and outside it yields two", async () => {
    const destination = `loc_window_${stamp}`;
    const inWindow = syntheticIdentityFormPost({
      sa360_route_key: routeKey,
      phone_number: `1941554${stamp.slice(-4)}`,
      email: `window.${stamp}@example.test`,
    });

    const first = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...inWindow }, routeKeyFromPath: routeKey, ...intakeDeps() });
    assert.equal(first.sourceLeadIdGenerated, true, "this post must have no provider id");
    await recordIntent(destination, first.sourceEventId);

    const within = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...inWindow }, routeKeyFromPath: routeKey, ...intakeDeps() });
    assert.equal(within.duplicate, true);
    assert.equal(within.replayReason, "generated_fingerprint_within_window");
    assert.equal(within.sourceEventId, first.sourceEventId);
    await recordIntent(destination, within.sourceEventId);

    assert.equal(await eventCount(first.normalizedLeadUid), 1, "a retry inside the window must leave one lead");
    const afterWindowRetries = await intentCount(destination);
    assert.equal(afterWindowRetries, 1, "a retry inside the window must leave one delivery intent");

    // Age the receipt past the 900s window, which is what a delayed retry sees.
    await db.sourceLeadEvent.update({
      where: { id: first.sourceEventId },
      data: { receivedAt: new Date(Date.now() - 1_800_000) },
    });

    const elapsed = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...inWindow }, routeKeyFromPath: routeKey, ...intakeDeps() });
    assert.equal(elapsed.duplicate ?? false, false, "past the window intake keeps its pre-guard behavior");
    assert.notEqual(elapsed.sourceEventId, first.sourceEventId);
    await recordIntent(destination, elapsed.sourceEventId);

    assert.equal(await eventCount(first.normalizedLeadUid), 2, "past the window a second lead is recorded");
    assert.equal(await intentCount(destination), 2, "past the window a second delivery intent is recorded");
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");
  });

  /**
   * The cost of the window, stated as a test rather than a caveat. A `gen-` id
   * hashes route key, phone, email, and submitted_at, and legacy submitted_at
   * can be day-precision, so two genuine submissions with the same contact
   * details on one funnel and day are not distinguishable from a retry. Inside
   * the window the second one is discarded. This is why the guard stays off for
   * routes whose forms send no `lead_id`.
   */
  it("two genuine submissions sharing every hash input collapse inside the window", async () => {
    const destination = `loc_shared_${stamp}`;
    const shared = {
      sa360_route_key: routeKey,
      phone_number: `1941555${stamp.slice(-4)}`,
      email: `shared.${stamp}@example.test`,
      submitted_at: "2026-11-30",
    };
    const firstSubmission = syntheticIdentityFormPost({ ...shared, first_name: "Dana" });
    // A different person on the same household phone and email, same day.
    const secondSubmission = syntheticIdentityFormPost({ ...shared, first_name: "Jordan" });

    const first = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...firstSubmission }, routeKeyFromPath: routeKey, ...intakeDeps() });
    assert.equal(first.sourceLeadIdGenerated, true);
    const second = await processLeadCaptureIoWebhookIntake({ rawPayload: { ...secondSubmission }, routeKeyFromPath: routeKey, ...intakeDeps() });

    assert.equal(second.duplicate, true, "the distinct submission is treated as a retry");
    assert.equal(second.sourceEventId, first.sourceEventId);
    assert.equal(await eventCount(first.normalizedLeadUid), 1, "the second genuine submission is not recorded");
    await recordIntent(destination, first.sourceEventId);
    await recordIntent(destination, second.sourceEventId);
    assert.equal(await intentCount(destination), 1, "the destination hears about one of the two people");

    const stored = await db.sourceLeadEvent.findUniqueOrThrow({ where: { id: first.sourceEventId } });
    const storedRaw = stored.rawPayloadJson as Record<string, unknown> | null;
    assert.equal(storedRaw?.first_name, "Dana", "the stored lead is the first submission; the second is lost");
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");
  });
});
