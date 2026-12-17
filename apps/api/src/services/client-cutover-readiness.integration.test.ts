/**
 * Local sa360_test proof that Client Detail readiness reads the saved delivery
 * model: a healthy confirmed-source GHL client outside the legacy allowlist is
 * configured and not legacy-applicable, an unrecorded model is unknown, and a
 * revoked connection is a destination blocker. Placeholder ciphertext is stored
 * and never asserted. Nothing here writes a delivery flag or an approval.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../lib/safe-test-database-url.js";
import { getClientCutoverReadiness } from "./client-cutover-readiness.service.js";
import { getClientDeliveryConfigSummary } from "./ghl-config-discovery/client-ghl-config.service.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);

describe("Client Detail readiness reads the saved delivery model", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}`;
  const confirmedClient = `cut_confirmed_${stamp}`;
  const unknownClient = `cut_unknown_${stamp}`;
  const brokenClient = `cut_broken_${stamp}`;
  const clients = [confirmedClient, unknownClient, brokenClient];
  const location = (clientAccountId: string) => `loc_${clientAccountId}`;
  const previousEnv = {
    client: process.env.SA360_DIRECT_DELIVERY_ALLOWED_CLIENT_IDS,
    location: process.env.SA360_DIRECT_DELIVERY_ALLOWED_LOCATION_IDS,
  };

  async function seedClient(clientAccountId: string, connectionStatus: "connected" | "revoked") {
    await db.clientAccount.create({
      data: { clientAccountId, clientDisplayName: `Readiness ${clientAccountId}`, status: "active" },
    });
    await db.clientGhlDestination.create({
      data: {
        clientAccountId,
        destinationSubaccountIdGhl: location(clientAccountId),
        locationName: "Saved test location",
        destinationWorkflowIdGhl: "wf_saved",
        workflowTriggerMode: "direct_api",
        opportunityCreationEnabled: false,
        deliveryMode: "shadow",
        deliveryEnabled: false,
        clientCutoverApproved: false,
        internalApprovalStatus: "not_reviewed",
        ghlConnectionStatus: connectionStatus,
      },
    });
    await db.ghlLocationConnection.create({
      data: {
        clientAccountId,
        locationId: location(clientAccountId),
        locationName: "Saved test location",
        accessTokenEncrypted: "enc-test-token",
        refreshTokenEncrypted: "enc-test-refresh",
        tokenExpiresAt: new Date("2027-01-01T00:00:00.000Z"),
        connectionStatus,
        lastProbeAt: new Date("2026-12-09T15:00:00.000Z"),
      },
    });
  }

  before(async () => {
    assertSafeTestDatabaseUrl(integrationUrlRaw);
    db = new PrismaClient({ datasources: { db: { url: integrationUrlRaw } } });
    process.env.SA360_DIRECT_DELIVERY_ALLOWED_CLIENT_IDS = "some_other_client";
    process.env.SA360_DIRECT_DELIVERY_ALLOWED_LOCATION_IDS = "loc_some_other_location";
    await seedClient(confirmedClient, "connected");
    await seedClient(unknownClient, "connected");
    await seedClient(brokenClient, "revoked");
    for (const clientAccountId of [confirmedClient, brokenClient]) {
      await db.sourceFunnel.create({
        data: {
          provider: "leadcapture_io",
          providerFunnelId: `funnel_${clientAccountId}`,
          parentUrlKey: `my.leadcapture.io/p/${clientAccountId}`,
          associationStatus: "confirmed",
          originClientAccountId: clientAccountId,
        },
      });
    }
  });

  after(async () => {
    if (previousEnv.client === undefined) delete process.env.SA360_DIRECT_DELIVERY_ALLOWED_CLIENT_IDS;
    else process.env.SA360_DIRECT_DELIVERY_ALLOWED_CLIENT_IDS = previousEnv.client;
    if (previousEnv.location === undefined) delete process.env.SA360_DIRECT_DELIVERY_ALLOWED_LOCATION_IDS;
    else process.env.SA360_DIRECT_DELIVERY_ALLOWED_LOCATION_IDS = previousEnv.location;
    await db.sourceFunnel.deleteMany({ where: { originClientAccountId: { in: clients } } });
    await db.ghlLocationConnection.deleteMany({ where: { clientAccountId: { in: clients } } });
    await db.clientAccount.deleteMany({ where: { clientAccountId: { in: clients } } });
    await db.$disconnect();
  });

  it("a healthy confirmed-source client outside the legacy allowlist is configured and not legacy-applicable", async () => {
    const summary = await getClientDeliveryConfigSummary(confirmedClient);
    assert.ok(!("notFound" in summary));
    if ("notFound" in summary) return;
    assert.equal(summary.destinationReadiness?.blockers.length, 0);
    assert.equal(summary.destinationReadiness?.readyForDirectCanary, true);
    assert.equal(summary.liveAuthorized, false);

    const report = await getClientCutoverReadiness(confirmedClient);
    assert.ok(!("notFound" in report));
    if ("notFound" in report) return;
    assert.equal(report.legacyDelivery.applicability, "not_applicable");
    assert.equal(report.deliveryPaths.ghlAssociation.selected, true);
    assert.equal(report.deliveryPaths.companySheets.selected, false);
    assert.equal(report.manualNextSteps.some((step) => /Run a live canary/.test(step)), false);
    assert.equal(report.blockers.some((blocker) => blocker.startsWith("Destination:")), false);
    assert.equal(report.sections.find((section) => section.key === "environment")?.complete, true);

    const destination = await db.clientGhlDestination.findUnique({ where: { clientAccountId: confirmedClient } });
    assert.equal(destination?.deliveryEnabled, false, "reading the report does not change delivery flags");
    assert.equal(destination?.internalApprovalStatus, "not_reviewed");
  });

  it("a client with no recorded delivery model and zero rules is unknown", async () => {
    const report = await getClientCutoverReadiness(unknownClient);
    assert.ok(!("notFound" in report));
    if ("notFound" in report) return;
    assert.equal(report.legacyDelivery.applicability, "unknown");
    assert.equal(report.deliveryPaths.ghlAssociation.selected, false);
    assert.equal(report.manualNextSteps.some((step) => /Run a live canary/.test(step)), false);
  });

  it("a revoked connection is a destination blocker with a reconnect action", async () => {
    const summary = await getClientDeliveryConfigSummary(brokenClient);
    assert.ok(!("notFound" in summary));
    if ("notFound" in summary) return;
    assert.ok(summary.issueCodes.includes("oauth_revoked"));
    assert.ok(summary.destinationReadiness?.blockers.includes("OAuth connection is revoked."));
    assert.equal(summary.destinationReadiness?.recommendedNextAction, "Reconnect the GHL location via OAuth.");

    const report = await getClientCutoverReadiness(brokenClient);
    assert.ok(!("notFound" in report));
    if ("notFound" in report) return;
    assert.ok(report.blockers.includes("Destination: OAuth connection is revoked."));
    assert.equal(report.legacyDelivery.applicability, "not_applicable");
  });
});
