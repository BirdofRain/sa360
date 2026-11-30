import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../../lib/safe-test-database-url.js";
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

/**
 * A legacy form post that supplies neither `lead_id` nor its `ref_id` alias, so
 * `resolveLeadCaptureLeadId` synthesizes `gen-<hash>`. Every committed legacy
 * fixture carries one of those keys, so this shape is built here rather than
 * read from disk.
 */
function syntheticIdentityFormPost(overrides: Record<string, unknown>): Record<string, unknown> {
  const raw = loadFixture("leadcaptureio-webhook-sample-legacy-native-form.json");
  delete raw.ref_id;
  delete raw.lead_id;
  return { ...raw, ...overrides };
}

/**
 * Inventory and funnel observation are separately owned pipelines with their own
 * identity rules. They are stubbed so these assertions speak only about whether
 * intake created a second lead and ran routing a second time.
 */
function intakeDeps(): Pick<
  LeadCaptureIoIntakeInput,
  "trackCampaignInventoryImpl" | "observeSourceFunnelImpl"
> {
  return {
    trackCampaignInventoryImpl: async ({ sourceLeadEventId }) =>
      ({
        ok: false,
        code: "not_normalized",
        sourceLeadEventId,
        reasons: ["stubbed_in_test"],
      }) satisfies CampaignInventoryTrackingResult,
    observeSourceFunnelImpl: async () => ({ observed: false, sourceFunnel: null }),
  };
}

describe("Legacy LeadCapture webhook retry replay", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const clientAccountId = `legacy_replay_${stamp}`;
  const routeKey = `LCIO_LEGACY_VET_LIFE_REPLAY_${stamp}_VET_FEX`;
  const unmatchedRouteKey = `LCIO_LEGACY_VET_LIFE_NOASSOC_${stamp}_VET_FEX`;
  const createdRuleIds: string[] = [];

  before(async () => {
    const databaseUrl = assertSafeTestDatabaseUrl(integrationUrlRaw);
    process.env.DATABASE_URL = databaseUrl;
    db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await db.clientAccount.create({
      data: {
        clientAccountId,
        clientDisplayName: "Legacy Replay Guard Test",
        status: "active",
      },
    });
    // Legacy intake stamps attribution.campaign_id with the route key, so an
    // exact campaign_id rule is what produces `routing_matched`.
    const rule = await db.campaignRoutingRule.create({
      data: {
        masterClientAccountId: "leadcapture_io",
        clientAccountId,
        clientDisplayName: "Legacy Replay Guard Test",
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
    // The guard ships off. Every replay assertion below therefore opts in
    // explicitly, the same way an enabled environment would.
    process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD = "true";
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS;
  });

  after(async () => {
    const events = await db.sourceLeadEvent.findMany({
      where: { sourceRouteKey: { in: [routeKey, unmatchedRouteKey] } },
      select: { id: true, sourceLeadUid: true },
    });
    const eventIds = events.map((row) => row.id);
    const leadUids = events.map((row) => row.sourceLeadUid).filter((v): v is string => Boolean(v));
    if (eventIds.length > 0) {
      await db.leadInventoryItem.deleteMany({ where: { sourceLeadEventId: { in: eventIds } } });
      await db.sourceLeadEvent.deleteMany({ where: { id: { in: eventIds } } });
    }
    if (leadUids.length > 0) {
      await db.routingDryRunDecision.deleteMany({ where: { sourceLeadUid: { in: leadUids } } });
    }
    if (createdRuleIds.length > 0) {
      await db.campaignRoutingRule.deleteMany({ where: { id: { in: createdRuleIds } } });
    }
    await db.clientAccount.deleteMany({ where: { clientAccountId } });
    await db?.$disconnect();
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD;
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS;
  });

  async function countEvents(sourceLeadUid: string): Promise<number> {
    return db.sourceLeadEvent.count({ where: { sourceLeadUid } });
  }

  async function countRoutingPasses(sourceLeadUid: string): Promise<number> {
    return db.routingDryRunDecision.count({ where: { sourceLeadUid } });
  }

  it("collapses a retry carrying a provider lead_id onto the first event", async () => {
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_provider_${stamp}`;
    raw.email = `provider.${stamp}@example.test`;

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    assert.equal(first.status, "routing_matched");
    assert.equal(first.matched, true);
    assert.equal(first.destinationClientAccountId, clientAccountId);
    assert.notEqual(first.duplicate, true);

    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });

    assert.equal(second.duplicate, true);
    assert.equal(second.replayReason, "provider_source_lead_id");
    assert.equal(second.sourceEventId, first.sourceEventId);
    // The replay restates the stored routing rather than re-deciding it.
    assert.equal(second.status, "routing_matched");
    assert.equal(second.matched, true);
    assert.equal(second.destinationClientAccountId, clientAccountId);

    assert.equal(await countEvents(first.normalizedLeadUid), 1);
    assert.equal(await countRoutingPasses(first.normalizedLeadUid), 1);
  });

  it("collapses a retry of a form post whose identity SA360 synthesized", async () => {
    // The exposed case: evaluateSourceLeadEventCorrelation returns early for a
    // generated id, so without the guard the retry stays `routing_matched` and
    // schedules delivery a second time.
    const raw = syntheticIdentityFormPost({
      sa360_route_key: routeKey,
      phone_number: `1941555${stamp.slice(-4)}`,
      email: `native.${stamp}@example.test`,
    });

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });
    assert.equal(first.sourceLeadIdGenerated, true);
    assert.ok(first.sourceLeadId.startsWith("gen-"), `expected generated id, got ${first.sourceLeadId}`);

    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });

    assert.equal(second.duplicate, true);
    assert.equal(second.replayReason, "generated_fingerprint_within_window");
    assert.equal(second.sourceEventId, first.sourceEventId);
    assert.equal(await countEvents(first.normalizedLeadUid), 1);
    assert.equal(await countRoutingPasses(first.normalizedLeadUid), 1);

    // The surviving lead must not be poisoned into a duplicate hold by its own retry.
    const stored = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
    });
    assert.notEqual(stored.status, "duplicate_blocked");
  });

  it("keeps the first SA360 intake receipt and the original generation timestamp distinct across a retry", async () => {
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_times_${stamp}`;
    raw.email = `times.${stamp}@example.test`;
    raw.submitted_at = "2026-06-12T14:30:00.000Z";

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    const afterFirst = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    await processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() });

    const afterRetry = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
    });

    // receivedAt is the first SA360 intake timestamp; a retry must not advance it.
    assert.equal(afterRetry.receivedAt.toISOString(), afterFirst.receivedAt.toISOString());

    const sourceIntake = (
      afterRetry.normalizedPayloadJson as unknown as {
        routing: { source_intake: { submitted_at?: string; generated_at?: string } };
      }
    ).routing.source_intake;
    assert.equal(sourceIntake.submitted_at, "2026-06-12T14:30:00.000Z");
    assert.equal(sourceIntake.generated_at, "2026-06-12T14:30:00.000Z");
    assert.notEqual(sourceIntake.generated_at, afterRetry.receivedAt.toISOString());
  });

  it("leaves the stored normalized payload byte-identical on replay", async () => {
    // One deep comparison covers DOB/DATE handling, consumer age, niche, custom
    // questions, and preserved unmapped fields: a replay rewrites none of them.
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy-real-aliases.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_payload_${stamp}`;

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    const before = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
    });

    await processLeadCaptureIoWebhookIntake({ rawPayload: { ...raw }, ...intakeDeps() });

    const afterRetry = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
    });
    assert.deepEqual(afterRetry.normalizedPayloadJson, before.normalizedPayloadJson);
    assert.equal(afterRetry.status, before.status);
    assert.equal(
      afterRetry.normalizedAt?.toISOString(),
      before.normalizedAt?.toISOString()
    );
  });

  it("records a separate lead when a generated fingerprint recurs after the window", async () => {
    process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS = "0";
    const raw = syntheticIdentityFormPost({
      sa360_route_key: routeKey,
      phone_number: `1941556${stamp.slice(-4)}`,
      email: `window.${stamp}@example.test`,
    });

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });

    assert.notEqual(second.duplicate, true);
    assert.notEqual(second.sourceEventId, first.sourceEventId);
    assert.equal(await countEvents(first.normalizedLeadUid), 2);
  });

  it("keeps pre-guard duplication while the flag is unset", async () => {
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD;
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_killswitch_${stamp}`;
    raw.email = `killswitch.${stamp}@example.test`;

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });

    assert.notEqual(second.sourceEventId, first.sourceEventId);
    assert.equal(await countEvents(first.normalizedLeadUid), 2);
    // Pre-guard behavior for a provider lead_id: the retry is held, not delivered.
    assert.equal(second.status, "duplicate_blocked");
  });

  it("shows the pre-guard exposure: a synthesized identity retried twice both reached routing_matched", async () => {
    /**
     * With the guard off, both the original and the retry settle at
     * `routing_matched`, which is the exact status recordExternalWebhookAttempt,
     * recordGhlAssociationDispatchOutbox, and recordCompanySheetsCampaignIntent
     * act on. A provider lead_id would have been held at `duplicate_blocked`
     * instead; a synthesized one is not, so the retry scheduled delivery again.
     */
    delete process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD;
    const raw = syntheticIdentityFormPost({
      sa360_route_key: routeKey,
      phone_number: `1941557${stamp.slice(-4)}`,
      email: `exposure.${stamp}@example.test`,
    });

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });
    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });

    assert.equal(first.sourceLeadIdGenerated, true);
    assert.notEqual(second.sourceEventId, first.sourceEventId);
    assert.equal(first.status, "routing_matched");
    assert.equal(second.status, "routing_matched");
    assert.equal(await countEvents(first.normalizedLeadUid), 2);

    // And with the guard on, the same retry schedules nothing further.
    process.env.SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD = "true";
    const guarded = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      routeKeyFromPath: routeKey,
      ...intakeDeps(),
    });
    assert.equal(guarded.duplicate, true);
    assert.equal(await countEvents(first.normalizedLeadUid), 2);
  });

  it("replays an unmatched lead into the same review row", async () => {
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = unmatchedRouteKey;
    raw.lead_id = `lc_replay_unmatched_${stamp}`;
    raw.email = `unmatched.${stamp}@example.test`;

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    assert.equal(first.matched, false);
    assert.equal(first.status, "routing_unmatched");

    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    assert.equal(second.duplicate, true);
    assert.equal(second.sourceEventId, first.sourceEventId);
    assert.equal(second.status, "routing_unmatched");
    assert.equal(second.matched, false);
    assert.equal(second.destinationClientAccountId, undefined);
    assert.equal(await countEvents(first.normalizedLeadUid), 1);
  });

  it("replays an incomplete lead without creating a second review row", async () => {
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_incomplete_${stamp}`;
    delete raw.phone;
    delete raw.email;

    const first = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    assert.equal(first.status, "needs_review");

    const second = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });
    assert.equal(second.duplicate, true);
    assert.equal(second.status, "needs_review");
    assert.equal(second.sourceEventId, first.sourceEventId);
    assert.equal(await countEvents(first.normalizedLeadUid), 1);
  });

  it("finishes an interrupted first attempt in place instead of inserting a second lead", async () => {
    const raw = loadFixture("leadcaptureio-webhook-sample-legacy.json");
    raw.sa360_route_key = routeKey;
    raw.lead_id = `lc_replay_resume_${stamp}`;
    raw.email = `resume.${stamp}@example.test`;

    // Stand in for a request that inserted its event and then died before
    // normalization: the row exists at `received` with no normalized payload.
    const orphanReceivedAt = new Date();
    const orphan = await db.sourceLeadEvent.create({
      data: {
        sourceProvider: "leadcapture_io",
        sourceSystem: "leadcapture_io_legacy",
        sourceType: "lead_form",
        sourceRouteKey: routeKey,
        sourceCampaignId: routeKey,
        sourceLeadId: raw.lead_id as string,
        sourceLeadUid: `leadcaptureio-leadcapture_io_legacy-${raw.lead_id as string}`,
        status: "received",
        rawPayloadJson: raw as object,
        receivedAt: orphanReceivedAt,
      },
    });

    const resumed = await processLeadCaptureIoWebhookIntake({
      rawPayload: { ...raw },
      ...intakeDeps(),
    });

    assert.equal(resumed.sourceEventId, orphan.id);
    assert.notEqual(resumed.duplicate, true);
    assert.equal(resumed.status, "routing_matched");
    assert.equal(await countEvents(orphan.sourceLeadUid as string), 1);

    const stored = await db.sourceLeadEvent.findUniqueOrThrow({ where: { id: orphan.id } });
    assert.ok(stored.normalizedPayloadJson, "resumed event should be normalized");
    // The receipt recorded by the interrupted attempt stays the first intake time.
    assert.equal(stored.receivedAt.toISOString(), orphanReceivedAt.toISOString());
  });
});
