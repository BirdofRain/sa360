import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";

import { prisma } from "../lib/db.js";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { assertSafeTestDatabaseUrl } from "../lib/safe-test-database-url.js";
import { adminTeamWorkspaceRoutes } from "./admin-team-workspace.js";
import { clientPortalRoutes } from "./client-portal.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);
const ADMIN_KEY = "team-preview-integration-key";
const PORTAL_KEY = "team-preview-integration-portal-key";

describe("staff portal preview reads local fixtures", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  let app: FastifyInstance;
  const suffix = `${Date.now()}`;
  const liveId = `acct_preview_live_${suffix}`;
  const agedId = `acct_preview_aged_${suffix}`;
  const otherId = `acct_preview_other_${suffix}`;
  const ids = [liveId, agedId, otherId];
  let liveLeadId = "";
  let otherLeadId = "";
  let awaitingOrderId = "";
  let releasedOrderId = "";
  let otherOrderId = "";
  let previousAdminKey: string | undefined;
  let previousAdminAlias: string | undefined;
  let previousWorkspace: string | undefined;
  let previousPortalKey: string | undefined;

  before(async () => {
    const url = assertSafeTestDatabaseUrl(integrationUrlRaw);
    db = new PrismaClient({ datasources: { db: { url } } });
    previousAdminKey = process.env.ADMIN_API_KEY;
    previousAdminAlias = process.env.SA360_ADMIN_KEY;
    previousWorkspace = process.env.SA360_TEAM_WORKSPACE_ENABLED;
    previousPortalKey = process.env.CLIENT_PORTAL_API_KEY;
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    delete process.env.SA360_ADMIN_KEY;
    process.env.SA360_TEAM_WORKSPACE_ENABLED = "true";
    process.env.CLIENT_PORTAL_API_KEY = PORTAL_KEY;

    await db.clientAccount.create({
      data: {
        clientAccountId: liveId,
        clientDisplayName: "North Fixture Delivery",
        portalDisplayName: "North Fixture",
        status: "onboarding",
        portalEnabled: false,
        portalLoginEmail: null,
      },
    });
    await db.clientAccount.create({
      data: {
        clientAccountId: agedId,
        clientDisplayName: "South Fixture Aged",
        status: "onboarding",
        portalEnabled: false,
        portalLoginEmail: null,
      },
    });
    await db.clientAccount.create({
      data: {
        clientAccountId: otherId,
        clientDisplayName: "Other Fixture Buyer",
        status: "active",
        portalEnabled: true,
        portalLoginEmail: `other-fixture-${suffix}@example.test`,
      },
    });

    liveLeadId = await createDeliveredLead(db, liveId, `live_${suffix}`);
    otherLeadId = await createDeliveredLead(db, otherId, `other_${suffix}`);

    const awaiting = await db.leadOrder.create({
      data: orderData(agedId, `LO-PREVIEW-WAIT-${suffix}`, "South Fixture Aged"),
    });
    awaitingOrderId = awaiting.id;
    await db.leadDeliveryExportPackage.create({
      data: packageData(awaiting.id, agedId, `preview-wait-${suffix}`, null),
    });
    const released = await db.leadOrder.create({
      data: orderData(agedId, `LO-PREVIEW-REL-${suffix}`, "South Fixture Aged"),
    });
    releasedOrderId = released.id;
    await db.leadDeliveryExportPackage.create({
      data: packageData(released.id, agedId, `preview-rel-${suffix}`, new Date("2026-08-20T15:00:00.000Z")),
    });
    const otherOrder = await db.leadOrder.create({
      data: orderData(otherId, `LO-PREVIEW-OTHER-${suffix}`, "Other Fixture Buyer"),
    });
    otherOrderId = otherOrder.id;

    app = Fastify({ logger: false });
    await app.register(adminTeamWorkspaceRoutes, {
      prefix: "/admin/v1",
      db: prisma,
      env: { ...process.env, SA360_TEAM_WORKSPACE_ENABLED: "true", ADMIN_API_KEY: ADMIN_KEY },
    });
    await app.register(clientPortalRoutes, { prefix: "/client/v1", tenantDeps: { db: prisma } });
  });

  after(async () => {
    await app?.close();
    await db.leadDeliveryExportPackage.deleteMany({ where: { clientAccountId: { in: ids } } });
    await db.leadOrder.deleteMany({ where: { clientAccountId: { in: ids } } });
    await db.leadDeliveryPlan.deleteMany({ where: { destinationClientAccountId: { in: ids } } });
    await db.sourceLeadEvent.deleteMany({ where: { clientAccountIdResolved: { in: ids } } });
    await db.routingDryRunDecision.deleteMany({ where: { destinationClientAccountId: { in: ids } } });
    await db.clientAccount.deleteMany({ where: { clientAccountId: { in: ids } } });
    await db.$disconnect();
    restore("ADMIN_API_KEY", previousAdminKey);
    restore("SA360_ADMIN_KEY", previousAdminAlias);
    restore("SA360_TEAM_WORKSPACE_ENABLED", previousWorkspace);
    restore("CLIENT_PORTAL_API_KEY", previousPortalKey);
  });

  it("opens an unactivated client with delivery history and no linked email", async () => {
    const before = await snapshotClient(db, liveId);
    const preview = await staffGet(app, liveId, "/portal-preview");
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().client.displayName, "North Fixture");
    assert.equal(preview.json().client.clientAccountId, liveId);

    const leads = await staffGet(app, liveId, "/portal-preview/lead-delivery?limit=50");
    assert.equal(leads.statusCode, 200);
    const items = leads.json().items as Array<{ id: string }>;
    assert.ok(items.some((item) => item.id === liveLeadId));
    assert.equal(items.some((item) => item.id === otherLeadId), false);

    const detail = await staffGet(app, liveId, `/portal-preview/lead-delivery/${liveLeadId}`);
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().item.id, liveLeadId);

    const again = await staffGet(app, liveId, "/portal-preview");
    assert.equal(again.statusCode, 200);
    assert.deepEqual(await snapshotClient(db, liveId), before);

    const publicLead = await app.inject({
      method: "GET",
      url: `/client/v1/lead-delivery?clientAccountId=${liveId}&limit=50`,
      headers: { [CLIENT_PORTAL_KEY_HEADER]: PORTAL_KEY },
    });
    assert.equal(publicLead.statusCode, 403);
  });

  it("shows an aged-only buyer the released order and hides the one still awaiting release", async () => {
    const beforeOrders = await db.leadOrder.findMany({
      where: { clientAccountId: agedId },
      select: { id: true, status: true, updatedAt: true },
      orderBy: { id: "asc" },
    });
    const beforePackages = await db.leadDeliveryExportPackage.findMany({
      where: { clientAccountId: agedId },
      select: {
        id: true,
        spreadsheetDeliveredAt: true,
        customerReleaseNotifyStatus: true,
        contentSha256: true,
      },
      orderBy: { id: "asc" },
    });
    const orders = await staffGet(app, agedId, "/portal-preview/lead-orders");
    assert.equal(orders.statusCode, 200);
    const orderItems = orders.json().items as Array<{ id: string }>;
    assert.ok(orderItems.some((item) => item.id === awaitingOrderId));
    assert.ok(orderItems.some((item) => item.id === releasedOrderId));

    const waiting = await staffGet(app, agedId, `/portal-preview/lead-orders/${awaitingOrderId}`);
    assert.equal(waiting.statusCode, 200);
    assert.deepEqual(waiting.json().exports.items, []);
    const ready = await staffGet(app, agedId, `/portal-preview/lead-orders/${releasedOrderId}`);
    assert.equal(ready.statusCode, 200);
    const releasedItems = ready.json().exports.items as Array<{ releasedAt?: string; csvContent?: string }>;
    assert.equal(releasedItems.length, 1);
    assert.equal(releasedItems[0]?.releasedAt, "2026-08-20T15:00:00.000Z");
    assert.equal(JSON.stringify(ready.json()).includes("first_name,last_name"), false);

    const leads = await staffGet(app, agedId, "/portal-preview/lead-delivery?limit=50");
    assert.equal(leads.statusCode, 200);
    assert.deepEqual(leads.json().items, []);

    assert.deepEqual(
      await db.leadOrder.findMany({
        where: { clientAccountId: agedId },
        select: { id: true, status: true, updatedAt: true },
        orderBy: { id: "asc" },
      }),
      beforeOrders
    );
    assert.deepEqual(
      await db.leadDeliveryExportPackage.findMany({
        where: { clientAccountId: agedId },
        select: {
          id: true,
          spreadsheetDeliveredAt: true,
          customerReleaseNotifyStatus: true,
          contentSha256: true,
        },
        orderBy: { id: "asc" },
      }),
      beforePackages
    );
  });

  it("matches the customer portal for an activated client and hides another client's records", async () => {
    const before = await snapshotClient(db, otherId);
    const leadBefore = await db.sourceLeadEvent.findUnique({
      where: { id: otherLeadId },
      select: { id: true, status: true, deliveredAt: true },
    });

    const staffLeads = await staffGet(app, otherId, "/portal-preview/lead-delivery?limit=50");
    const publicLeads = await app.inject({
      method: "GET",
      url: `/client/v1/lead-delivery?clientAccountId=${encodeURIComponent(otherId)}&limit=50`,
      headers: { [CLIENT_PORTAL_KEY_HEADER]: PORTAL_KEY },
    });
    assert.equal(staffLeads.statusCode, 200);
    assert.equal(publicLeads.statusCode, 200);
    assert.deepEqual(staffLeads.json().items, publicLeads.json().items);

    const staffOrders = await staffGet(app, otherId, "/portal-preview/lead-orders");
    const publicOrders = await app.inject({
      method: "GET",
      url: `/client/v1/lead-orders?clientAccountId=${encodeURIComponent(otherId)}&limit=50`,
      headers: { [CLIENT_PORTAL_KEY_HEADER]: PORTAL_KEY },
    });
    assert.equal(staffOrders.statusCode, 200);
    assert.equal(publicOrders.statusCode, 200);
    assert.deepEqual(staffOrders.json().items, publicOrders.json().items);

    const mismatchLead = await staffGet(app, liveId, `/portal-preview/lead-delivery/${otherLeadId}`);
    assert.equal(mismatchLead.statusCode, 404);
    assert.equal(JSON.stringify(mismatchLead.json()).includes(otherLeadId), false);
    const mismatchOrder = await staffGet(app, agedId, `/portal-preview/lead-orders/${otherOrderId}`);
    assert.equal(mismatchOrder.statusCode, 404);
    assert.equal(JSON.stringify(mismatchOrder.json()).includes(otherOrderId), false);

    assert.deepEqual(await snapshotClient(db, otherId), before);
    assert.deepEqual(
      await db.sourceLeadEvent.findUnique({
        where: { id: otherLeadId },
        select: { id: true, status: true, deliveredAt: true },
      }),
      leadBefore
    );
  });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function staffGet(app: FastifyInstance, clientAccountId: string, suffix: string) {
  return app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${encodeURIComponent(clientAccountId)}${suffix}`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
}

async function snapshotClient(db: PrismaClient, clientAccountId: string) {
  return db.clientAccount.findUnique({
    where: { clientAccountId },
    select: {
      clientAccountId: true,
      status: true,
      portalEnabled: true,
      portalLoginEmail: true,
      updatedAt: true,
    },
  });
}

function orderData(clientAccountId: string, orderNumber: string, clientDisplayName: string) {
  return {
    orderNumber,
    clientAccountId,
    clientDisplayName,
    status: "submitted" as const,
    nicheKey: "vet",
    statesJson: ["TX"],
    leadVolume: 10,
    campaignType: "Aged leads",
    crmPackage: "fixture",
    createdByRole: "admin" as const,
    submittedAt: new Date("2026-08-01T15:00:00.000Z"),
  };
}

function packageData(
  leadOrderId: string,
  clientAccountId: string,
  key: string,
  spreadsheetDeliveredAt: Date | null
) {
  return {
    leadOrderId,
    clientAccountId,
    rowCount: 1,
    contentSha256: `sha-${key}`,
    idempotencyKey: key,
    fieldSchemaVersion: "buyer_csv_v1",
    allocationIdsJson: [`alloc_${key}`],
    csvContent: "first_name,last_name\nAda,Lovelace\n",
    spreadsheetDeliveredAt,
    spreadsheetDeliveredBy: spreadsheetDeliveredAt ? "fixture_operator" : null,
    spreadsheetDeliveryIdempotencyKey: spreadsheetDeliveredAt ? `delivered-${key}` : null,
  };
}

async function createDeliveredLead(db: PrismaClient, clientAccountId: string, key: string) {
  const leadUid = `lead_${key}`;
  const decision = await db.routingDryRunDecision.create({
    data: {
      masterClientAccountId: "lal_master_vet",
      sourceLeadUid: leadUid,
      matched: true,
      confidence: "confirmed_source",
      matchReason: "fixture",
      destinationClientAccountId: clientAccountId,
      destinationSubaccountIdGhl: `loc_${key}`,
      routingEventNameInternal: "routing_matched",
      attributionSnapshot: { routingAuthority: "source_association" },
    },
  });
  await db.leadDeliveryPlan.create({
    data: {
      routingDryRunDecisionId: decision.id,
      masterClientAccountId: "lal_master_vet",
      sourceLeadUid: leadUid,
      destinationClientAccountId: clientAccountId,
      destinationSubaccountIdGhl: `loc_${key}`,
      deliveryMode: "live",
      status: "ready",
    },
  });
  const source = await db.sourceLeadEvent.create({
    data: {
      sourceProvider: "leadcapture_io",
      sourceSystem: "leadcapture_io_nextgen",
      sourceType: "webhook",
      sourceLeadUid: leadUid,
      sourceCampaignName: "Fixture campaign",
      clientAccountIdResolved: clientAccountId,
      destinationLocationIdResolved: `loc_${key}`,
      status: "delivered",
      rawPayloadJson: { contact: { first_name: "Fixture", last_name: "Buyer" } },
      normalizedPayloadJson: {
        contact: { first_name: "Fixture", last_name: "Buyer", email: `${leadUid}@example.test` },
      },
      routingResultJson: { matched: true },
      routingDryRunDecisionId: decision.id,
      deliveredAt: new Date("2026-08-02T15:00:00.000Z"),
      routedAt: new Date("2026-08-02T15:00:00.000Z"),
      receivedAt: new Date("2026-08-02T15:00:00.000Z"),
    },
  });
  return source.id;
}
