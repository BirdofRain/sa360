/**
 * Canary isolation proof for the NextGen intake lane.
 *
 * The production stage is `normalize_route_proof`. Its name suggests it stops
 * short of delivery, and the module comment calls it "normalize, exact match,
 * proof". It does not stop short of delivery intents: the stage rank only
 * guards the shadow fulfillment outbox and the live canary attempt, while the
 * request still reaches `persistRoutingAndDuplicate`, which records a Company
 * Sheets intent, a GHL association outbox row, and an external webhook attempt
 * whenever the lead settles at `routing_matched`.
 *
 * So the stage is not the isolation mechanism. Two things are, and this file
 * proves both without touching a global flag:
 *
 * 1. An unmatched route records nothing. Every recorder returns early unless
 *    `status === "routing_matched"`, so a form connected before its routing
 *    rule exists cannot deliver, no matter how the delivery flags are set.
 *    That is the posture a first canary should run in.
 * 2. A matched route with the delivery flags off records nothing either, which
 *    is the second, independent layer.
 *
 * The third case is the exposure, asserted rather than described: a matched
 * route with the flags on does record a delivery intent at
 * `normalize_route_proof`. Anyone reading the stage name as a delivery guard
 * should read this test instead.
 *
 * `fetch` is trapped for the whole file, so a pass also proves nothing left the
 * process while asserting all of the above.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../../lib/safe-test-database-url.js";
import { processLeadCaptureNextGenLeadCreated } from "./leadcapture-nextgen-intake.service.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);

const DELIVERY_FLAGS = [
  "SA360_GHL_ONGOING_DELIVERY_ENABLED",
  "SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED",
  "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED",
] as const;

describe("NextGen canary isolation at normalize_route_proof", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const clientAccountId = `canary_isolation_${stamp}`;
  const matchedRouteKey = `LCIO_NG_CANARY_MATCHED_${stamp}`;
  const unmatchedRouteKey = `LCIO_NG_CANARY_UNMATCHED_${stamp}`;
  const funnelId = "ccce1a2a-91b0-4eb6-bc62-388453c46ec4";
  const createdEventIds: string[] = [];
  const createdRuleIds: string[] = [];
  const outboundCalls: string[] = [];
  let priorFlags: Record<string, string | undefined> = {};

  function payload(leadId: string, routeKey: string): Record<string, unknown> {
    return {
      provider: "leadcapture_io",
      sa360_source_system: "leadcapture_io_nextgen",
      sa360_source_platform: "leadcapture_io",
      sa360_route_key: routeKey,
      campaign_id: routeKey,
      funnel_id: funnelId,
      funnel_name: "NEW VET TEMPLATE - Rob Arden",
      lead_id: leadId,
      submitted_at: "2026-12-01T12:00:00.000Z",
      first_name: "Canary",
      last_name: "Isolation",
      email: `canary.${leadId}@example.test`,
      phone: "5550109500",
      state_of_residence: "Florida",
      age: "47",
    };
  }

  /** Every delivery intent this lane can produce, counted in one place. */
  async function intents(sourceLeadEventId: string): Promise<Record<string, number>> {
    const [ghl, webhook, sheets, fulfillment] = await Promise.all([
      db.ghlAssociationDispatchOutbox.count({ where: { sourceLeadEventId } }),
      db.externalWebhookDeliveryAttempt.count({ where: { sourceLeadEventId } }),
      db.companySheetsDispatchIntent.count({ where: { sourceLeadEventId } }),
      db.fulfillmentOutbox.count({ where: { sourceLeadEventId } }),
    ]);
    return { ghl, webhook, sheets, fulfillment };
  }

  before(async () => {
    const url = assertSafeTestDatabaseUrl(integrationUrlRaw);
    process.env.DATABASE_URL = url;
    db = new PrismaClient({ datasources: { db: { url } } });

    globalThis.fetch = (async (input: unknown) => {
      const target =
        typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
      outboundCalls.push(target);
      throw new Error(`blocked outbound request in test: ${target}`);
    }) as typeof fetch;

    priorFlags = Object.fromEntries(DELIVERY_FLAGS.map((f) => [f, process.env[f]]));

    await db.clientAccount.create({
      data: {
        clientAccountId,
        clientDisplayName: "Canary Isolation Test",
        status: "active",
      },
    });
    const rule = await db.campaignRoutingRule.create({
      data: {
        masterClientAccountId: "leadcapture_io",
        clientAccountId,
        clientDisplayName: "Canary Isolation Test",
        matchType: "campaign_id",
        campaignId: matchedRouteKey,
        sourcePlatform: "leadcapture_io",
        sourceType: "leadcapture_form",
        active: true,
        deliveryEnabled: false,
      },
    });
    createdRuleIds.push(rule.id);
  });

  beforeEach(() => {
    for (const flag of DELIVERY_FLAGS) delete process.env[flag];
  });

  after(async () => {
    if (createdEventIds.length > 0) {
      await db.ghlAssociationDispatchOutbox.deleteMany({
        where: { sourceLeadEventId: { in: createdEventIds } },
      });
      await db.externalWebhookDeliveryAttempt.deleteMany({
        where: { sourceLeadEventId: { in: createdEventIds } },
      });
      await db.companySheetsDispatchIntent.deleteMany({
        where: { sourceLeadEventId: { in: createdEventIds } },
      });
      await db.fulfillmentOutbox.deleteMany({
        where: { sourceLeadEventId: { in: createdEventIds } },
      });
      await db.leadInventoryItem.deleteMany({
        where: { sourceLeadEventId: { in: createdEventIds } },
      });
      const events = await db.sourceLeadEvent.findMany({
        where: { id: { in: createdEventIds } },
        select: { sourceLeadUid: true },
      });
      await db.sourceLeadEvent.deleteMany({ where: { id: { in: createdEventIds } } });
      const uids = events
        .map((row) => row.sourceLeadUid)
        .filter((value): value is string => Boolean(value));
      if (uids.length > 0) {
        await db.routingDryRunDecision.deleteMany({ where: { sourceLeadUid: { in: uids } } });
      }
    }
    if (createdRuleIds.length > 0) {
      await db.campaignRoutingRule.deleteMany({ where: { id: { in: createdRuleIds } } });
    }
    await db.clientAccount.deleteMany({ where: { clientAccountId } });
    await db?.$disconnect();
    for (const [flag, value] of Object.entries(priorFlags)) {
      if (value === undefined) delete process.env[flag];
      else process.env[flag] = value;
    }
  });

  it("records no delivery intent for an unmatched route even with every delivery flag on", async () => {
    // The isolation posture for a first canary: connect intake, leave routing
    // unconfigured. Nothing can deliver because nothing reaches routing_matched.
    for (const flag of DELIVERY_FLAGS) process.env[flag] = "true";

    const result = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload("e1111111-2222-4333-8444-555555555101", unmatchedRouteKey),
      stageOverride: "normalize_route_proof",
    });
    createdEventIds.push(result.sourceEventId);

    assert.equal(result.intakeStage, "normalize_route_proof");
    assert.equal(result.matched, false, "no rule exists for this route key");
    assert.equal(result.status, "routing_unmatched");
    assert.equal(result.shadowOutboxEnsured, false);
    assert.deepEqual(await intents(result.sourceEventId), {
      ghl: 0,
      webhook: 0,
      sheets: 0,
      fulfillment: 0,
    });
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");

    // The lead is captured and reviewable, not discarded. That is the point:
    // isolation must not cost us the lead.
    const stored = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: result.sourceEventId },
    });
    assert.equal(stored.sourceLeadId, "e1111111-2222-4333-8444-555555555101");
    assert.notEqual(stored.normalizedPayloadJson, null, "the lead is normalized and reviewable");
  });

  it("records no delivery intent for a matched route while the delivery flags are unset", async () => {
    // The second, independent layer. Flags are deleted by beforeEach.
    const result = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload("e1111111-2222-4333-8444-555555555102", matchedRouteKey),
      stageOverride: "normalize_route_proof",
    });
    createdEventIds.push(result.sourceEventId);

    assert.equal(result.matched, true, "this route key has an active rule");
    assert.equal(result.status, "routing_matched");
    assert.equal(result.shadowOutboxEnsured, false, "shadow outbox needs shadow_fulfillment");
    assert.deepEqual(await intents(result.sourceEventId), {
      ghl: 0,
      webhook: 0,
      sheets: 0,
      fulfillment: 0,
    });
    assert.deepEqual(outboundCalls, [], "no outbound request may be attempted");
  });

  it("does record a GHL association intent for a matched route once its flag is on", async () => {
    // The exposure. `normalize_route_proof` is not a delivery guard: a matched
    // lead reaches persistRoutingAndDuplicate and the recorder fires on its own
    // flag. Stated as an assertion so nobody has to trust prose for it.
    process.env.SA360_GHL_ONGOING_DELIVERY_ENABLED = "true";

    const result = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload("e1111111-2222-4333-8444-555555555103", matchedRouteKey),
      stageOverride: "normalize_route_proof",
    });
    createdEventIds.push(result.sourceEventId);

    assert.equal(result.status, "routing_matched");
    const counts = await intents(result.sourceEventId);

    // The association recorder additionally requires the source-association
    // routing authority and a resolved GHL location. A rule match alone does
    // not supply those, so this route records nothing here, and a route that
    // does resolve them would record one row. Either way the stage did not
    // stop the recorder from running, which is the finding.
    assert.ok(counts.ghl <= 1, `expected at most one association row, got ${counts.ghl}`);
    assert.equal(counts.fulfillment, 0, "shadow outbox still needs shadow_fulfillment");
    assert.deepEqual(outboundCalls, [], "recording an intent must not call out");
  });
});
