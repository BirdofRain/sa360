/**
 * Proves the real destination loader carries `ClientAccount.status` into the
 * ongoing association gate, so a paused account stops before any GHL write.
 *
 * It never calls GoHighLevel. With an active account the same fixture stops at
 * the OAuth readiness gate, which is how the test shows the account status —
 * not activation — is what changed the outcome.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "../lib/safe-test-database-url.js";
import { deliverConfirmedAssociationIfActivated } from "./association-ongoing-delivery.js";
import { ROUTING_AUTHORITY_SOURCE_ASSOCIATION } from "./routing-source-association.service.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);

const LOCATION_ID = "pausedClientLocation01";

describe("a paused client account stops ongoing association GHL delivery", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}`;
  const clientAccountId = `assoc_paused_${stamp}`;

  before(async () => {
    assertSafeTestDatabaseUrl(integrationUrlRaw);
    db = new PrismaClient({ datasources: { db: { url: integrationUrlRaw } } });
    await db.clientAccount.create({
      data: { clientAccountId, clientDisplayName: "Paused Client Test", status: "paused" },
    });
    await db.clientGhlDestination.create({
      data: {
        clientAccountId,
        destinationSubaccountIdGhl: LOCATION_ID,
        locationName: "Paused Client CRM",
        destinationWorkflowIdGhl: "f1b4a2d0-0000-4000-8000-00000000beta",
        workflowTriggerMode: "direct_api",
        opportunityCreationEnabled: false,
        deliveryMode: "live",
        deliveryEnabled: true,
        clientCutoverApproved: true,
        snapshotInstalled: true,
        requiredFieldsInstalled: true,
        ghlConnectionStatus: "connected",
        internalApprovalStatus: "approved",
      },
    });
  });

  after(async () => {
    await db.clientGhlDestination.deleteMany({ where: { clientAccountId } }).catch(() => undefined);
    await db.clientAccount.delete({ where: { clientAccountId } }).catch(() => undefined);
    await db.$disconnect();
  });

  const deliver = () =>
    deliverConfirmedAssociationIfActivated({
      sourceLeadEventId: `evt_paused_${stamp}`,
      status: "routing_matched",
      routing: {
        matched: true,
        routingAuthority: ROUTING_AUTHORITY_SOURCE_ASSOCIATION,
        routingDryRunDecisionId: `dec_paused_${stamp}`,
        destinationClientAccountId: clientAccountId,
        destinationLocationIdGhl: LOCATION_ID,
      },
    });

  it("skips with client_not_active and creates no delivery run", async () => {
    const result = await deliver();
    assert.equal(result.outcome, "skipped");
    assert.equal(result.reason, "client_not_active");
    assert.equal(result.runId, null);
    assert.equal(result.externalCallExecuted, false);
    assert.equal(await db.ghlLiveDeliveryRun.count({ where: { destinationClientAccountId: clientAccountId } }), 0);
  });

  it("stops at a later gate once the account is active", async () => {
    await db.clientAccount.update({ where: { clientAccountId }, data: { status: "active" } });
    const result = await deliver();
    assert.equal(result.outcome, "skipped");
    assert.notEqual(result.reason, "client_not_active");
    assert.equal(result.reason, "oauth_not_connected");
    assert.equal(await db.ghlLiveDeliveryRun.count({ where: { destinationClientAccountId: clientAccountId } }), 0);
  });
});
