import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import type { PrismaClient, SourceLeadEvent } from "@prisma/client";

import { prisma } from "../../lib/db.js";
import { assertExplicitTestDatabaseTarget } from "../../lib/safe-test-database-url.js";
import { buildFacebookLeadUid } from "./facebook-lead-normalizer.js";
import { META_HISTORICAL_LEAD_IMPORT_CONFIRMATION } from "./meta-historical-lead-recovery.contract.js";
import { historicalReportContainsSecret } from "./meta-historical-lead-recovery.service.js";
import { importHistoricalMetaLeads, type HistoricalMetaLeadImportDeps } from "./meta-historical-lead-import.service.js";
import { previewHistoricalMetaLeads } from "./meta-historical-lead-recovery.service.js";

const integrationUrl = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrl);
const IMPORT_AT = new Date("2026-12-02T18:00:00.000Z");
const SUBMITTED_RAW = "2020-01-15T00:00:00+0000";
const SUBMITTED_ISO = "2020-01-15T00:00:00.000Z";
const EMAIL = "historical.import@example.test";
const PHONE = "+15555550123";
const DISCLAIMER = "I agree to be contacted about this historical form";

function stamp(): string {
  return `${Date.now()}${Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, "0")}`;
}

function facebookId(marker: string, value: string): string {
  return `${marker}${value}`.replace(/\D/g, "").slice(0, 16);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function graphLead(id: string, formId: string, created: string | null, formOnLead = formId) {
  return {
    id,
    ...(created ? { created_time: created } : {}),
    ad_id: "888888888888881",
    ad_name: "Recovered ad",
    adset_id: "888888888888882",
    adset_name: "Recovered set",
    campaign_id: "888888888888883",
    campaign_name: "Recovered campaign",
    form_id: formOnLead,
    field_data: [
      { name: "email", values: [EMAIL] },
      { name: "phone_number", values: [PHONE] },
      { name: "coverage_need", values: ["final expense"] },
    ],
    custom_disclaimer_responses: [{ checkbox_key: "consent", is_checked: true, text: DISCLAIMER }],
    is_organic: false,
    platform: "fb",
  };
}

function snapshot(row: SourceLeadEvent): string {
  return JSON.stringify({
    status: row.status,
    receivedAt: row.receivedAt.toISOString(),
    clientAccountIdResolved: row.clientAccountIdResolved,
    rawPayloadJson: row.rawPayloadJson,
    normalizedPayloadJson: row.normalizedPayloadJson,
    enrichmentMetadataJson: row.enrichmentMetadataJson,
    sourceCampaignId: row.sourceCampaignId,
  });
}

describe("historical Meta lead import", { skip: !runIntegration }, () => {
  let db: PrismaClient;
  const leadgenIds: string[] = [];

  before(async () => {
    assertExplicitTestDatabaseTarget();
    db = prisma;
    await db.$queryRaw`SELECT 1`;
  });

  after(async () => {
    if (leadgenIds.length === 0) return;
    const events = await db.sourceLeadEvent.findMany({
      where: { sourceLeadId: { in: leadgenIds } },
      select: { id: true },
    });
    const ids = events.map((event) => event.id);
    if (ids.length > 0) {
      await db.leadInventoryItem.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.fulfillmentOutbox.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.leadAllocation.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.companySheetsDispatchIntent.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.ghlAssociationDispatchOutbox.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.externalWebhookDeliveryAttempt.deleteMany({ where: { sourceLeadEventId: { in: ids } } });
      await db.sourceLeadEvent.deleteMany({ where: { id: { in: ids } } });
    }
  });

  function track(id: string): string {
    leadgenIds.push(id);
    return id;
  }

  async function seed(input: {
    id: string;
    formId: string;
    settled: boolean;
    intakeMethod?: string;
    complete?: boolean;
    status?: "received" | "normalized";
  }): Promise<SourceLeadEvent> {
    const complete = input.complete !== false;
    return db.sourceLeadEvent.create({
      data: {
        sourceProvider: "facebook",
        sourceSystem: "meta_lead_ads",
        sourceType: "webhook",
        sourceRouteKey: input.formId,
        sourceLeadId: input.id,
        sourceLeadUid: buildFacebookLeadUid(input.id),
        status: input.status ?? (input.settled ? "normalized" : "received"),
        rawPayloadJson: { seeded: input.id },
        normalizedPayloadJson: input.settled
          ? {
              schema_version: "sa360.facebook_capture.v1",
              contact: complete ? { email: EMAIL, phone: PHONE, first_name: "Seed" } : {},
              source: {
                leadgen_id: input.id,
                ...(complete ? { form_id: input.formId, submitted_at: "2024-01-01T00:00:00.000Z" } : {}),
                received_at: "2024-01-02T00:00:00.000Z",
              },
            }
          : undefined,
        enrichmentMetadataJson: input.settled
          ? {
              intakeMethod: input.intakeMethod ?? "meta_lead_ads",
              intakeProvenance: input.intakeMethod === "zapier_facebook" ? "zapier" : "meta",
              captureOnly: true,
              captureSettled: true,
              submittedAt: complete ? "2024-01-01T00:00:00.000Z" : null,
            }
          : undefined,
        receivedAt: new Date("2024-01-02T00:00:00.000Z"),
      },
    });
  }

  async function assertNoDelivery(eventId: string, leadUid: string): Promise<void> {
    const stored = await db.sourceLeadEvent.findUnique({
      where: { id: eventId },
      include: { leadInventoryItem: true, fulfillmentOutboxItems: true },
    });
    assert.ok(stored);
    assert.equal(stored.leadInventoryItem, null);
    assert.equal(stored.fulfillmentOutboxItems.length, 0);
    assert.equal(stored.routingDryRunDecisionId, null);
    assert.equal(stored.deliveredAt, null);
    assert.equal(stored.bulkImportId, null);
    assert.equal(await db.leadAllocation.count({ where: { sourceLeadEventId: eventId } }), 0);
    assert.equal(await db.companySheetsDispatchIntent.count({ where: { sourceLeadEventId: eventId } }), 0);
    assert.equal(await db.ghlAssociationDispatchOutbox.count({ where: { sourceLeadEventId: eventId } }), 0);
    assert.equal(await db.externalWebhookDeliveryAttempt.count({ where: { sourceLeadEventId: eventId } }), 0);
    assert.equal(await db.metaDispatchAttempt.count({ where: { eventUuid: leadUid } }), 0);
  }

  it("dedupes canonical rows, keeps submission time, and writes no delivery side effects", async () => {
    const marker = stamp();
    const pageId = facebookId("81", marker);
    const formId = facebookId("82", marker);
    const otherFormId = facebookId("83", marker);
    const newA = track(facebookId("84", marker));
    const newB = track(facebookId("85", marker));
    const zapierId = track(facebookId("86", marker));
    const metaId = track(facebookId("87", marker));
    const incompleteId = track(facebookId("88", marker));
    const unsettledId = track(facebookId("89", marker));
    const outsideId = track(facebookId("71", marker));
    const missingTimeId = track(facebookId("72", marker));
    const mismatchId = track(facebookId("73", marker));

    const zapier = await seed({ id: zapierId, formId, settled: true, intakeMethod: "zapier_facebook" });
    const meta = await seed({ id: metaId, formId, settled: true, intakeMethod: "meta_lead_ads" });
    const incomplete = await seed({ id: incompleteId, formId, settled: true, complete: false });
    const unsettled = await seed({ id: unsettledId, formId, settled: false });
    const beforeSnapshots = {
      zapier: snapshot(zapier),
      meta: snapshot(meta),
      incomplete: snapshot(incomplete),
      unsettled: snapshot(unsettled),
    };
    const clientsBefore = await db.clientAccount.count();
    const funnelsBefore = await db.sourceFunnel.count();
    const ghlBefore = await db.ghlLiveDeliveryRun.count();

    const leads = [
      graphLead(newA, formId, SUBMITTED_RAW),
      graphLead(newB, formId, SUBMITTED_RAW),
      graphLead(zapierId, formId, SUBMITTED_RAW),
      graphLead(metaId, formId, SUBMITTED_RAW),
      graphLead(incompleteId, formId, SUBMITTED_RAW),
      graphLead(unsettledId, formId, SUBMITTED_RAW),
      graphLead(outsideId, formId, "2019-01-01T00:00:00+0000"),
      graphLead(missingTimeId, formId, null),
      graphLead(mismatchId, formId, SUBMITTED_RAW, otherFormId),
    ];
    const fetchImpl: HistoricalMetaLeadImportDeps["fetchImpl"] = async (url, init) => {
      const href = String(url);
      assert.equal(href.includes("access_token="), false);
      assert.equal(new Headers(init?.headers).get("authorization")?.startsWith("Bearer "), true);
      const path = new URL(href).pathname;
      if (path.endsWith("/leadgen_forms")) {
        return json({ data: [{ id: formId, name: "Historical form", status: "ACTIVE" }] });
      }
      assert.match(path, /\/leads$/);
      return json({ data: leads });
    };
    const deps: HistoricalMetaLeadImportDeps = {
      fetchImpl,
      sleep: async () => {},
      getPageTokenConfigImpl: () => ({
        accessToken: null,
        accessTokenPageId: null,
        unboundPageTokenEnabled: false,
        appSecret: "historical-import-app-secret",
        graphApiVersion: "v25.0",
      }),
      resolvePageTokenImpl: async () => ({
        ok: true,
        accessToken: "EAABHistoricalImportPageTokenNotReal",
        scope: "page_bound",
        source: "stored_page",
        credentialKind: "page_access_token",
        credentialId: "cred_historical",
        tokenFingerprint: "fp_hist",
      }),
      settleDeps: {
        captureIntakeEnabledImpl: () => true,
        resolveAssociationImpl: async () => ({
          outcome: "ambiguous",
          clientAccountId: null,
          sourceFunnelId: null,
          pageId,
          formId,
          explanation: "Confirmed owners disagree. Historical import leaves ownership unresolved.",
        }),
      },
    };

    const preview = await previewHistoricalMetaLeads(
      {
        recoveryEnabled: true,
        pageIds: [pageId],
        createdAfter: "2020-01-01T00:00:00.000Z",
        createdBefore: "2020-02-01T00:00:00.000Z",
        now: IMPORT_AT,
      },
      deps
    );
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.counts.potentiallyRecoverable, 2);
    assert.equal(preview.counts.existingZapier, 1);
    assert.equal(preview.counts.existingMeta, 1);
    assert.equal(preview.counts.existingIncomplete, 1);
    assert.equal(preview.counts.unresolvedExisting, 1);
    assert.equal(preview.counts.outsideDateRange, 1);
    assert.equal(preview.counts.missingCreatedTime, 1);
    assert.equal(preview.counts.formIdentityMismatches, 1);
    assert.equal(preview.writes.sourceLeadEventsCreated, 0);
    assert.equal(await db.sourceLeadEvent.count({ where: { sourceLeadId: { in: [newA, newB] } } }), 0);

    const imported = await importHistoricalMetaLeads(
      {
        recoveryEnabled: true,
        importEnabled: true,
        confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
        pageIds: [pageId],
        createdAfter: "2020-01-01T00:00:00.000Z",
        createdBefore: "2020-02-01T00:00:00.000Z",
        now: IMPORT_AT,
        concurrency: 2,
      },
      deps
    );
    assert.equal(imported.ok, true);
    if (!imported.ok) return;
    assert.equal(imported.counts.imported, 2);
    assert.equal(imported.writes.deliveryJobsEnqueued, 0);
    assert.equal(imported.writes.clientsCreated, 0);
    assert.equal(imported.writes.sourceAssociationsCreated, 0);
    assert.equal(historicalReportContainsSecret(imported, EMAIL), false);
    assert.equal(historicalReportContainsSecret(imported, PHONE), false);
    assert.equal(historicalReportContainsSecret(imported, DISCLAIMER), false);

    const createdRows = await db.sourceLeadEvent.findMany({
      where: { sourceLeadId: { in: [newA, newB] } },
      orderBy: { sourceLeadId: "asc" },
    });
    assert.equal(createdRows.length, 2);
    for (const row of createdRows) {
      assert.equal(row.sourceType, "api_import");
      assert.equal(row.receivedAt.toISOString(), IMPORT_AT.toISOString());
      assert.equal(row.clientAccountIdResolved, null);
      assert.notEqual(row.receivedAt.toISOString(), SUBMITTED_ISO);
      const normalized = row.normalizedPayloadJson as { source?: Record<string, unknown>; custom_fields?: Record<string, string> };
      assert.equal(normalized.source?.submitted_at, SUBMITTED_ISO);
      assert.equal(normalized.source?.received_at, IMPORT_AT.toISOString());
      assert.equal(normalized.source?.ad_id, "888888888888881");
      assert.equal(normalized.source?.campaign_id, "888888888888883");
      assert.equal(normalized.custom_fields?.coverage_need, "final expense");
      const raw = row.rawPayloadJson as { graphLead?: { custom_disclaimer_responses?: Array<{ text?: string }> } };
      assert.equal(raw.graphLead?.custom_disclaimer_responses?.[0]?.text, DISCLAIMER);
      const enrichment = row.enrichmentMetadataJson as {
        intakeMethod?: string;
        intakeProvenance?: string;
        association?: { outcome?: string };
        historicalImport?: Record<string, unknown>;
        metaLeadgenFetch?: { liveDelivery?: boolean; capiDispatched?: boolean };
      };
      assert.equal(enrichment.intakeMethod, "meta_lead_ads");
      assert.equal(enrichment.intakeProvenance, "meta");
      assert.equal(enrichment.association?.outcome, "ambiguous");
      assert.equal(enrichment.historicalImport?.provenance, "meta_historical_lead_import");
      assert.equal(enrichment.historicalImport?.graphCreatedTime, SUBMITTED_RAW);
      assert.equal(enrichment.historicalImport?.importedAt, IMPORT_AT.toISOString());
      assert.equal(enrichment.historicalImport?.consentEvidence, "custom_disclaimer_responses");
      assert.equal(enrichment.metaLeadgenFetch?.liveDelivery, false);
      assert.equal(enrichment.metaLeadgenFetch?.capiDispatched, false);
      await assertNoDelivery(row.id, row.sourceLeadUid ?? "");
    }

    for (const [id, beforeSnap] of [
      [zapier.id, beforeSnapshots.zapier],
      [meta.id, beforeSnapshots.meta],
      [incomplete.id, beforeSnapshots.incomplete],
      [unsettled.id, beforeSnapshots.unsettled],
    ] as const) {
      const current = await db.sourceLeadEvent.findUniqueOrThrow({ where: { id } });
      assert.equal(snapshot(current), beforeSnap);
    }
    assert.equal(await db.sourceLeadEvent.count({ where: { sourceLeadId: { in: [outsideId, missingTimeId, mismatchId] } } }), 0);
    assert.equal(await db.clientAccount.count(), clientsBefore);
    assert.equal(await db.sourceFunnel.count(), funnelsBefore);
    assert.equal(await db.ghlLiveDeliveryRun.count(), ghlBefore);
  });

  it("concurrent imports of one leadgen id create a single row", async () => {
    const marker = stamp();
    const pageId = facebookId("91", marker);
    const formId = facebookId("92", marker);
    const leadId = track(facebookId("93", marker));
    const fetchImpl: HistoricalMetaLeadImportDeps["fetchImpl"] = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/leadgen_forms")) return json({ data: [{ id: formId, name: "Concurrent", status: "ACTIVE" }] });
      return json({ data: [graphLead(leadId, formId, SUBMITTED_RAW)] });
    };
    const deps: HistoricalMetaLeadImportDeps = {
      fetchImpl,
      sleep: async () => {},
      getPageTokenConfigImpl: () => ({
        accessToken: null,
        accessTokenPageId: null,
        unboundPageTokenEnabled: false,
        appSecret: null,
        graphApiVersion: "v25.0",
      }),
      resolvePageTokenImpl: async () => ({
        ok: true,
        accessToken: "EAABConcurrentHistoricalTokenNotReal",
        scope: "page_bound",
        source: "stored_page",
        credentialKind: "page_access_token",
      }),
    };
    const input = {
      recoveryEnabled: true,
      importEnabled: true,
      confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
      pageIds: [pageId],
      now: IMPORT_AT,
    };
    const [first, second] = await Promise.all([
      importHistoricalMetaLeads(input, deps),
      importHistoricalMetaLeads(input, deps),
    ]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    if (!first.ok || !second.ok) return;
    assert.equal(first.counts.imported + second.counts.imported, 1);
    assert.equal(await db.sourceLeadEvent.count({ where: { sourceLeadId: leadId } }), 1);
  });
});
