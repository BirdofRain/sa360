import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import Fastify from "fastify";
import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../../lib/safe-test-database-url.js";
import { adminSourceFunnelRoutes } from "../../routes/admin-source-funnels.js";
import { isOriginClientBuyerIneligible } from "../ppl-fulfillment/origin-client-exclusion.js";
import { processLeadCaptureNextGenLeadCreated } from "./leadcapture-nextgen-intake.service.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);

const HEADER = "x-sa360-admin-key";
const ADMIN_KEY = "admin-niche-assoc-4a1a";
const CLIENT = "mp_niche_4a1a";
const OTHER = "other_niche_4a1a";
const MORTGAGE_URL = "https://go.themortgageprotectionadvisors.com/learn-mp-michael-panza-4a1a?utm_source=test";
const MORTGAGE_KEY = "go.themortgageprotectionadvisors.com/learn-mp-michael-panza-4a1a";
const NURSE_URL = "https://healthcareworker.familylegacyprotection.com/learn-michael-panza-4a1a";
const NURSE_KEY = "healthcareworker.familylegacyprotection.com/learn-michael-panza-4a1a";
const PARENT_KEYS = [MORTGAGE_KEY, NURSE_KEY];

function leadId(suffix: string): string {
  return `4a1a1111-2222-4333-8444-${suffix.padStart(12, "0")}`;
}

function payload(input: {
  leadId: string;
  parentUrl: string;
  phone: string;
  email: string;
  homeowner?: string;
}): Record<string, unknown> {
  return {
    provider: "leadcapture_io",
    sa360_source_system: "leadcapture_io_nextgen",
    sa360_source_platform: "leadcapture_io",
    lead_id: input.leadId,
    submitted_at: "2026-12-01T15:00:00.000Z",
    first_name: "Michael",
    last_name: "Panza",
    email: input.email,
    phone: input.phone,
    state: "FL",
    parent_url: input.parentUrl,
    funnel_name: "Michael Panza page",
    homeowner: input.homeowner,
    house_type: input.homeowner ? "Single Family" : undefined,
  };
}

describe("source Lead Type classification without delivery", { skip: !runIntegration, concurrency: 1 }, () => {
  let db: PrismaClient;
  let app: Awaited<ReturnType<typeof Fastify>>;
  const createdEventIds: string[] = [];
  const prevAdminKey = process.env.ADMIN_API_KEY;
  let mortgageFunnelId = "";
  let nurseFunnelId = "";

  async function admin(url: string, body?: unknown) {
    return app.inject({
      method: "POST",
      url,
      headers: { [HEADER]: ADMIN_KEY },
      payload: body,
    });
  }

  before(async () => {
    const url = assertSafeTestDatabaseUrl(integrationUrlRaw);
    process.env.DATABASE_URL = url;
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    db = new PrismaClient({ datasources: { db: { url } } });
    await cleanup();
    await db.clientAccount.createMany({
      data: [
        {
          clientAccountId: CLIENT,
          clientDisplayName: "Michael Panza Niche Fixture",
          status: "onboarding",
          primaryNicheKeys: ["VET"],
          primaryProductTypes: ["life_insurance"],
        },
        {
          clientAccountId: OTHER,
          clientDisplayName: "Other Niche Client",
          status: "onboarding",
          primaryNicheKeys: ["NURSE"],
        },
      ],
    });
    app = Fastify({ logger: false });
    await app.register(adminSourceFunnelRoutes, { prefix: "/admin/v1" });

    const mortgage = await admin(`/admin/v1/clients/${CLIENT}/source-funnels`, {
      pageUrlOrSlug: MORTGAGE_URL,
    });
    assert.equal(mortgage.statusCode, 201);
    const mortgageBody = mortgage.json() as {
      parentUrlKey: string;
      item: { id: string; originClientAccountId: string; associationStatus: string };
    };
    assert.equal(mortgageBody.parentUrlKey, MORTGAGE_KEY);
    assert.equal(mortgageBody.item.originClientAccountId, CLIENT);
    assert.equal(mortgageBody.item.associationStatus, "confirmed");
    mortgageFunnelId = mortgageBody.item.id;

    const nurse = await admin(`/admin/v1/clients/${CLIENT}/source-funnels`, { pageUrlOrSlug: NURSE_URL });
    assert.equal(nurse.statusCode, 201);
    nurseFunnelId = (nurse.json() as { item: { id: string } }).item.id;
  });

  after(async () => {
    await cleanup();
    await app?.close();
    await db?.$disconnect();
    if (prevAdminKey !== undefined) process.env.ADMIN_API_KEY = prevAdminKey;
    else delete process.env.ADMIN_API_KEY;
  });

  async function cleanup() {
    if (!db) return;
    if (createdEventIds.length > 0) {
      await db.leadInventoryItem.deleteMany({ where: { sourceLeadEventId: { in: createdEventIds } } });
      await db.ghlAssociationDispatchOutbox.deleteMany({ where: { sourceLeadEventId: { in: createdEventIds } } });
      await db.companySheetsDispatchIntent.deleteMany({ where: { sourceLeadEventId: { in: createdEventIds } } });
      await db.externalWebhookDeliveryAttempt.deleteMany({ where: { sourceLeadEventId: { in: createdEventIds } } });
      await db.fulfillmentOutbox.deleteMany({ where: { sourceLeadEventId: { in: createdEventIds } } });
      await db.sourceLeadEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    await db.leadInventoryItem.deleteMany({
      where: { originClientAccountId: { in: [CLIENT, OTHER] } },
    });
    const funnels = await db.sourceFunnel.findMany({
      where: {
        OR: [
          { originClientAccountId: { in: [CLIENT, OTHER] } },
          { provider: "leadcapture_io", parentUrlKey: { in: PARENT_KEYS } },
        ],
      },
      select: { id: true },
    });
    if (funnels.length > 0) {
      await db.sourceFunnelLeadTypeAudit.deleteMany({
        where: { sourceFunnelId: { in: funnels.map((row) => row.id) } },
      });
    }
    await db.clientCampaign.deleteMany({ where: { clientAccountId: { in: [CLIENT, OTHER] } } });
    await db.sourceFunnel.deleteMany({
      where: {
        OR: [
          { originClientAccountId: { in: [CLIENT, OTHER] } },
          { provider: "leadcapture_io", parentUrlKey: { in: PARENT_KEYS } },
        ],
      },
    });
    await db.clientAccount.deleteMany({ where: { clientAccountId: { in: [CLIENT, OTHER] } } });
  }

  it("saves each new Lead Type and rejects an unknown value without changing the other source", async () => {
    for (const [id, key, label] of [
      [mortgageFunnelId, "mortgage_web_form", "Mortgage Web Form"],
      [nurseFunnelId, "nurse_web_form", "Nurse Web Form"],
      [mortgageFunnelId, "vet_mortgage_web_form", "Vet Mortgage Web Form"],
      [mortgageFunnelId, "final_expense_web_form", "Final Expense Web Form"],
      [mortgageFunnelId, "health_web_form", "Health Web Form"],
      [mortgageFunnelId, "iul_web_form", "IUL Web Form"],
      [mortgageFunnelId, "mortgage_web_form", "Mortgage Web Form"],
    ] as const) {
      const saved = await admin(`/admin/v1/source-funnels/${id}/lead-type`, { leadTypeKey: key });
      assert.equal(saved.statusCode, 200, key);
      const body = saved.json() as { item: { leadTypeKey: string; leadTypeLabel: string; originClientAccountId: string } };
      assert.equal(body.item.leadTypeKey, key);
      assert.equal(body.item.leadTypeLabel, label);
      assert.equal(body.item.originClientAccountId, CLIENT);
    }

    const invalid = await admin(`/admin/v1/source-funnels/${mortgageFunnelId}/lead-type`, {
      leadTypeKey: "widget_web_form",
    });
    assert.equal(invalid.statusCode, 400);
    const mortgage = await db.sourceFunnel.findUniqueOrThrow({ where: { id: mortgageFunnelId } });
    const nurse = await db.sourceFunnel.findUniqueOrThrow({ where: { id: nurseFunnelId } });
    assert.equal(mortgage.leadTypeKey, "mortgage_web_form");
    assert.equal(nurse.leadTypeKey, "nurse_web_form");
    assert.equal(nurse.originClientAccountId, CLIENT);
  });

  it("blocks a cross-tenant association and classifies inactive-delivery leads independently", async () => {
    const campaignsBefore = await db.clientCampaign.count({ where: { clientAccountId: CLIENT } });
    const conflict = await admin(`/admin/v1/clients/${OTHER}/source-funnels`, { pageUrlOrSlug: MORTGAGE_URL });
    assert.equal(conflict.statusCode, 409);
    const conflictBody = conflict.json() as { item: { originClientAccountId: string; leadTypeKey: string | null } };
    assert.equal(conflictBody.item.originClientAccountId, CLIENT);
    assert.equal(conflictBody.item.leadTypeKey, "mortgage_web_form");

    const mortgageLeadId = leadId("1");
    const first = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload({
        leadId: mortgageLeadId,
        parentUrl: MORTGAGE_URL,
        phone: "5550148101",
        email: "mp-mortgage-4a1a@example.test",
        homeowner: "Yes",
      }),
      stageOverride: "inventory_only",
    });
    createdEventIds.push(first.sourceEventId);
    const replay = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload({
        leadId: mortgageLeadId,
        parentUrl: MORTGAGE_URL,
        phone: "5550148101",
        email: "mp-mortgage-4a1a@example.test",
        homeowner: "Yes",
      }),
      stageOverride: "inventory_only",
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.sourceEventId, first.sourceEventId);

    const nurseResult = await processLeadCaptureNextGenLeadCreated({
      rawPayload: payload({
        leadId: leadId("2"),
        parentUrl: NURSE_URL,
        phone: "5550148102",
        email: "mp-nurse-4a1a@example.test",
      }),
      stageOverride: "inventory_only",
    });
    createdEventIds.push(nurseResult.sourceEventId);

    const mortgageEvent = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: first.sourceEventId },
      include: { leadInventoryItem: true, fulfillmentOutboxItems: true },
    });
    const nurseEvent = await db.sourceLeadEvent.findUniqueOrThrow({
      where: { id: nurseResult.sourceEventId },
      include: { leadInventoryItem: true, fulfillmentOutboxItems: true },
    });
    const normalized = mortgageEvent.normalizedPayloadJson as {
      routing?: {
        niche_key?: string;
        source_association_niche?: { status?: string; leadTypeLabel?: string; campaignNicheKey?: string };
      };
      lead_details?: { niche?: { homeowner?: string; house_type?: string } };
    };

    assert.equal(first.intakeStage, "inventory_only");
    assert.equal(first.matched, false);
    assert.equal(first.shadowOutboxEnsured, false);
    assert.equal(mortgageEvent.status, "normalized");
    assert.notEqual(mortgageEvent.status, "delivered");
    assert.equal(mortgageEvent.clientAccountIdResolved, null);
    assert.equal(mortgageEvent.fulfillmentOutboxItems.length, 0);
    assert.equal(normalized.routing?.niche_key, "mortgage_protection");
    assert.equal(normalized.routing?.source_association_niche?.status, "resolved");
    assert.equal(normalized.routing?.source_association_niche?.leadTypeLabel, "Mortgage Web Form");
    assert.equal(normalized.routing?.source_association_niche?.campaignNicheKey, "MTG");
    assert.equal(normalized.lead_details?.niche?.homeowner, "Yes");
    assert.equal(normalized.lead_details?.niche?.house_type, "Single Family");
    assert.equal(mortgageEvent.leadInventoryItem?.nicheKey, "mortgage_protection");
    assert.equal(mortgageEvent.leadInventoryItem?.originClientAccountId, CLIENT);
    assert.notEqual(mortgageEvent.leadInventoryItem?.nicheKey, "vet");
    assert.notEqual(mortgageEvent.leadInventoryItem?.nicheKey, "vet_fex");
    assert.equal(isOriginClientBuyerIneligible(mortgageEvent.leadInventoryItem?.originClientAccountId, CLIENT), true);

    const nurseNormalized = nurseEvent.normalizedPayloadJson as { routing?: { niche_key?: string } };
    assert.equal(nurseNormalized.routing?.niche_key, "nurse_life");
    assert.equal(nurseEvent.leadInventoryItem?.nicheKey, "nurse_life");
    assert.equal(nurseEvent.leadInventoryItem?.originClientAccountId, CLIENT);
    assert.notEqual(nurseEvent.leadInventoryItem?.id, mortgageEvent.leadInventoryItem?.id);
    assert.equal(nurseEvent.fulfillmentOutboxItems.length, 0);

    const inventoryCount = await db.leadInventoryItem.count({
      where: { sourceLeadEventId: first.sourceEventId },
    });
    assert.equal(inventoryCount, 1);
    assert.equal(await db.ghlAssociationDispatchOutbox.count({ where: { sourceLeadEventId: { in: createdEventIds } } }), 0);
    assert.equal(await db.companySheetsDispatchIntent.count({ where: { sourceLeadEventId: { in: createdEventIds } } }), 0);
    assert.equal(await db.externalWebhookDeliveryAttempt.count({ where: { sourceLeadEventId: { in: createdEventIds } } }), 0);
    assert.equal(await db.clientGhlDestination.count({ where: { clientAccountId: CLIENT } }), 0);

    const client = await db.clientAccount.findUniqueOrThrow({ where: { clientAccountId: CLIENT } });
    assert.equal(client.status, "onboarding");
    assert.deepEqual(client.primaryNicheKeys, ["VET"]);
    assert.equal(await db.clientCampaign.count({ where: { clientAccountId: CLIENT } }), campaignsBefore);

    const sources = await db.sourceFunnel.findMany({
      where: { id: { in: [mortgageFunnelId, nurseFunnelId] } },
    });
    const byId = new Map(sources.map((row) => [row.id, row]));
    assert.equal(byId.get(mortgageFunnelId)?.leadTypeKey, "mortgage_web_form");
    assert.equal(byId.get(nurseFunnelId)?.leadTypeKey, "nurse_web_form");
    assert.equal(byId.get(mortgageFunnelId)?.originClientAccountId, CLIENT);
    assert.equal(byId.get(nurseFunnelId)?.originClientAccountId, CLIENT);
  });
});
