import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

import { Prisma } from "@prisma/client";

import { evaluatePplBuyerReadyEligibility } from "./ppl-buyer-ready-eligibility.js";
import {
  BUYER_CSV_COLUMNS,
  SPREADSHEET_DELIVERY_CONFIRM_PHRASE,
  SPREADSHEET_DELIVERY_EVIDENCE_NOTE,
  assertBuyerCsvColumns,
  commitBuyerCsvExport,
  extractBuyerCsvFields,
  isPplCsvExportEnabled,
  leadDateOnlyUtc,
  serializeBuyerCsv,
  sha256Hex,
} from "./buyer-csv-export.service.js";

const originalFlag = process.env.SA360_PPL_CSV_EXPORT_ENABLED;

afterEach(() => {
  if (originalFlag === undefined) delete process.env.SA360_PPL_CSV_EXPORT_ENABLED;
  else process.env.SA360_PPL_CSV_EXPORT_ENABLED = originalFlag;
});

describe("buyer-csv-export allowlist", () => {
  // Boundary:
  // - preview: no package, no BuyerDeliveredIdentity
  // - commit: immutable LeadDeliveryExportPackage only
  // - download: does not claim delivery
  // - markSpreadsheetDelivered + MARK SPREADSHEET DELIVERED: only path that
  //   writes BuyerDeliveredIdentity + MANUAL SPREADSHEET DELIVERY RECORDED evidence

  it("sends customer notification only after markSpreadsheetDelivered, never from preview/commit/download", () => {
    const src = readFileSync(new URL("./buyer-csv-export.service.ts", import.meta.url), "utf8");
    const previewAt = src.indexOf("export async function previewBuyerCsvExport");
    const commitAt = src.indexOf("export async function commitBuyerCsvExport");
    const downloadAt = src.indexOf("export async function getBuyerCsvExportDownload");
    const markAt = src.indexOf("export async function markSpreadsheetDelivered");
    const notifyCallAt = src.lastIndexOf("notifyCustomerDeliveryReleased(");
    assert.ok(previewAt >= 0 && commitAt > previewAt);
    assert.ok(downloadAt > commitAt);
    assert.ok(markAt > downloadAt);
    assert.ok(notifyCallAt > markAt);
    assert.doesNotMatch(src.slice(previewAt, markAt), /notifyCustomerDeliveryReleased/);
    assert.match(src.slice(markAt), /attachCustomerReleaseNotification/);
    assert.match(src.slice(downloadAt, markAt), /spreadsheetDeliveredAt/);
    assert.match(
      src.slice(markAt),
      /customerReleaseNotifyStatus:\s*CUSTOMER_RELEASE_NOTIFY_STATUS\.pending/
    );
    const releaseSlice = src.slice(markAt, src.indexOf("async function attachCustomerReleaseNotification"));
    assert.equal(releaseSlice.includes("for (const allocation of allocations)"), false);
    assert.match(releaseSlice, /id:\s*\{\s*in:\s*allocationIds\s*\}/);
    assert.match(releaseSlice, /status:\s*\{\s*in:\s*\["reserved", "delivering"\]\s*\}/);
    assert.match(releaseSlice, /id:\s*\{\s*in:\s*itemIds\s*\}/);
    assert.match(releaseSlice, /status:\s*\{\s*in:\s*\["reserved", "committed"\]\s*\}/);
    assert.match(releaseSlice, /allocationUpdated\.count !== allocationIds\.length/);
    assert.match(releaseSlice, /itemUpdated\.count !== itemIds\.length/);
    assert.match(releaseSlice, /identityWrite\.count !== identityRows\.length/);
    assert.equal(releaseSlice.includes("timeout:"), false);
  });

  it("requires exact spreadsheet delivery confirmation phrase", () => {
    assert.equal(SPREADSHEET_DELIVERY_CONFIRM_PHRASE, "MARK SPREADSHEET DELIVERED");
    assert.equal(SPREADSHEET_DELIVERY_EVIDENCE_NOTE, "MANUAL SPREADSHEET DELIVERY RECORDED");
  });

  it("keeps buyer_csv_v1 seven-column contract unchanged", () => {
    assert.deepEqual(BUYER_CSV_COLUMNS, [
      "first_name",
      "last_name",
      "phone",
      "email",
      "state",
      "lead_date",
      "niche",
    ]);
    assert.equal(BUYER_CSV_COLUMNS.length, 7);
  });

  it("rejects forbidden columns", () => {
    assert.doesNotThrow(() => assertBuyerCsvColumns([...BUYER_CSV_COLUMNS]));
    assert.throws(() => assertBuyerCsvColumns(["first_name", "source_agent"]), /forbidden_column/);
    assert.throws(() => assertBuyerCsvColumns(["supplier"]), /forbidden_column/);
    assert.throws(() => assertBuyerCsvColumns(["leadUid"]), /forbidden_column/);
    assert.throws(() => assertBuyerCsvColumns(["allocation", "cost"]), /forbidden_column/);
    assert.throws(() => assertBuyerCsvColumns(["proof"]), /forbidden_column/);
  });

  it("uses date-only lead_date with no time component", () => {
    const generatedAt = new Date("2024-06-15T22:45:11.123Z");
    const row = extractBuyerCsvFields({
      normalizedPayloadJson: {
        contact: {
          first_name: "Ada",
          last_name: "Lovelace",
          phone_e164: "+12025550100",
          email: "ada@example.com",
          state: "NC",
        },
      },
      generatedAt,
      nicheKey: "vet",
    });
    assert.equal(row.lead_date, "2024-06-15");
    assert.equal(leadDateOnlyUtc(generatedAt), "2024-06-15");
    assert.doesNotMatch(row.lead_date, /T|\d{2}:\d{2}/);

    const csv = serializeBuyerCsv([row]);
    assert.doesNotMatch(csv, /22:45/);
    assert.doesNotMatch(csv, /T22:45:11/);
  });

  it("escapes commas and quotes in CSV cells", () => {
    const row = extractBuyerCsvFields({
      normalizedPayloadJson: {
        contact: {
          first_name: 'Ada, "Countess"',
          last_name: 'O\'Brien, PhD',
          phone_e164: "+12025550100",
          email: "ada@example.com",
          state: "NC",
        },
      },
      generatedAt: new Date("2024-01-02T12:00:00.000Z"),
      nicheKey: "vet",
    });
    const csv = serializeBuyerCsv([row]);
    assert.match(csv, /"Ada, ""Countess"""/);
    assert.match(csv, /"O'Brien, PhD"/);
  });

  it("keeps a spaced compound surname as one full delivery cell", () => {
    const normalizedPayloadJson = {
      contact: {
        first_name: "Ada",
        last_name: "De La Cruz",
        phone_e164: "+12025550100",
        email: "ada@example.com",
        state: "NC",
      },
      lead_details: { consumer_age: 50 },
    };
    const ready = evaluatePplBuyerReadyEligibility(normalizedPayloadJson, { nicheKey: "trucker" });
    assert.equal(ready.ok, true);
    if (!ready.ok) return;
    assert.equal(ready.lastName, "De La Cruz");
    const row = extractBuyerCsvFields({
      normalizedPayloadJson,
      generatedAt: new Date("2024-01-02T12:00:00.000Z"),
      nicheKey: "trucker",
    });
    assert.equal(row.last_name, "De La Cruz");
    const csv = serializeBuyerCsv([row]);
    assert.match(csv, /^Ada,De La Cruz,/m);
    assert.equal(normalizedPayloadJson.contact.last_name, "De La Cruz");
  });

  it("produces stable checksums for identical serialization", () => {
    const row = extractBuyerCsvFields({
      normalizedPayloadJson: {
        contact: {
          first_name: "Ada",
          last_name: "Lovelace",
          phone_e164: "+12025550100",
          email: "ada@example.com",
          state: "NC",
        },
      },
      generatedAt: new Date("2024-06-15T22:45:11.123Z"),
      nicheKey: "vet",
    });
    const csv = serializeBuyerCsv([row]);
    const again = serializeBuyerCsv([row]);
    assert.equal(csv, again);
    assert.equal(sha256Hex(csv), sha256Hex(again));
    assert.equal(
      csv.split("\n")[0],
      "first_name,last_name,phone,email,state,lead_date,niche"
    );
    assert.match(csv, /"\+12025550100"/);
  });

  it("omits forbidden field names from serialized output", () => {
    const row = extractBuyerCsvFields({
      normalizedPayloadJson: {
        contact: {
          first_name: "Ada",
          last_name: "Lovelace",
          phone_e164: "+12025550100",
          email: "ada@example.com",
          state: "NC",
        },
        source_agent: "hidden-agent",
        supplier: "hidden-supplier",
        leadUid: "uid-should-not-appear",
        allocation: "alloc-should-not-appear",
        proof: "proof-should-not-appear",
        cost: "99.99",
      },
      generatedAt: new Date("2024-06-15T22:45:11.123Z"),
      nicheKey: "vet",
    });
    const csv = serializeBuyerCsv([row]);
    assert.doesNotMatch(csv, /source_agent/i);
    assert.doesNotMatch(csv, /supplier/i);
    assert.doesNotMatch(csv, /leadUid/i);
    assert.doesNotMatch(csv, /allocation/i);
    assert.doesNotMatch(csv, /proof/i);
    assert.doesNotMatch(csv, /cost/i);
    assert.doesNotMatch(csv, /hidden-agent|hidden-supplier|uid-should-not-appear|99\.99/);
  });

  it("keeps CSV generation outside the package-insert transaction", () => {
    const src = readFileSync(new URL("./buyer-csv-export.service.ts", import.meta.url), "utf8");
    const start = src.indexOf("const transactionStarted = Date.now();");
    const end = src.indexOf('logger.info("buyer_csv_export.commit_timing"');
    assert.ok(start > 0 && end > start);
    const transactionSlice = src.slice(start, end);
    assert.equal(transactionSlice.includes("buildCsvForActiveSchema"), false);
    assert.equal(transactionSlice.includes("normalizedPayloadJson"), false);
    assert.match(transactionSlice, /lockExportableAllocations/);
    assert.match(src, /ORDER BY id\s+FOR UPDATE/);
    assert.match(transactionSlice, /timeout: BUYER_CSV_COMMIT_TRANSACTION_TIMEOUT_MS/);
    assert.match(transactionSlice, /export_snapshot_changed/);
  });

  it("refuses to persist when the locked allocation snapshot changes", async () => {
    process.env.SA360_PPL_CSV_EXPORT_ENABLED = "true";
    const allocation = {
      id: "alloc_1",
      status: "reserved" as const,
      sourceLeadEventId: "evt_1",
      leadInventoryItemId: "item_1",
      sourceLeadEvent: {
        receivedAt: new Date("2024-01-01T00:00:00.000Z"),
        normalizedPayloadJson: {
          contact: {
            first_name: "Ada",
            last_name: "Lovelace",
            phone_e164: "+12025550100",
            email: "ada@example.com",
            state: "NC",
          },
          lead_details: { consumer_age: 68, niche: { branch_of_service: "Army", primary_concern: "burial" } },
        },
        rawPayloadJson: {},
        enrichmentMetadataJson: {},
      },
      leadInventoryItem: {
        id: "item_1",
        generatedAt: new Date("2024-06-15T00:00:00.000Z"),
        nicheKey: "vet",
        status: "reserved",
        normalizedState: "NC",
        metadataJson: {},
      },
    };
    let reads = 0;
    const created: unknown[] = [];
    const db = {
      leadOrder: {
        findUnique: async () => ({
          id: "ord_1",
          clientAccountId: "acct_a",
          clientDisplayName: "Valley Vet",
          orderNumber: "LO-1075",
          requestedQuantity: 1,
          nicheKey: "vet",
          statesJson: ["NC"],
          campaignType: "aged",
          notes: null,
        }),
      },
      leadAllocation: {
        findMany: async () => {
          reads += 1;
          if (reads === 1) return [allocation];
          return [{ ...allocation, status: "released" as const }];
        },
      },
      leadDeliveryExportPackage: {
        findUnique: async () => null,
        create: async (args: { data: unknown }) => {
          created.push(args.data);
          return { id: "pkg_should_not_exist", ...(args.data as object) };
        },
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    };
    const result = await commitBuyerCsvExport(
      { orderId: "ord_1", idempotencyKey: "k-snapshot" },
      db as never
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "export_snapshot_changed");
    assert.deepEqual(created, []);
  });

  it("replays the stored package when a concurrent insert loses the idempotency key", async () => {
    process.env.SA360_PPL_CSV_EXPORT_ENABLED = "true";
    const allocation = {
      id: "alloc_1",
      status: "reserved" as const,
      sourceLeadEventId: "evt_1",
      leadInventoryItemId: "item_1",
      sourceLeadEvent: {
        receivedAt: new Date("2024-01-01T00:00:00.000Z"),
        normalizedPayloadJson: {
          contact: {
            first_name: "Ada",
            last_name: "Lovelace",
            phone_e164: "+12025550100",
            email: "ada@example.com",
            state: "NC",
          },
          lead_details: { consumer_age: 68, niche: { branch_of_service: "Army" } },
        },
        rawPayloadJson: {},
        enrichmentMetadataJson: {},
      },
      leadInventoryItem: {
        id: "item_1",
        generatedAt: new Date("2024-06-15T00:00:00.000Z"),
        nicheKey: "vet",
        status: "reserved",
        normalizedState: "NC",
        metadataJson: {},
      },
    };
    const stored = {
      id: "pkg_existing",
      leadOrderId: "ord_1",
      clientAccountId: "acct_a",
      rowCount: 1,
      contentSha256: "abc",
      fieldSchemaVersion: "buyer_csv_v4",
      allocationIdsJson: ["alloc_1"],
      metadataJson: { niche: "vet", commerceAgeBucketKey: null },
    };
    let lookups = 0;
    const db = {
      leadOrder: {
        findUnique: async () => ({
          id: "ord_1",
          clientAccountId: "acct_a",
          clientDisplayName: "Valley Vet",
          orderNumber: "LO-1075",
          requestedQuantity: 1,
          nicheKey: "vet",
          statesJson: ["NC"],
          campaignType: "aged",
          notes: null,
        }),
      },
      leadAllocation: { findMany: async () => [allocation] },
      leadDeliveryExportPackage: {
        findUnique: async () => {
          lookups += 1;
          return lookups === 1 ? null : stored;
        },
        create: async () => {
          throw new Error("create should not be reached after P2002");
        },
      },
      $transaction: async () => {
        throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
          meta: { target: ["idempotencyKey"] },
        });
      },
    };
    const result = await commitBuyerCsvExport(
      { orderId: "ord_1", idempotencyKey: "k-race" },
      db as never
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.idempotentReplay, true);
    assert.equal(result.exportId, "pkg_existing");
    assert.equal(result.rowCount, 1);
  });

  it("gates on isPplCsvExportEnabled / SA360_PPL_CSV_EXPORT_ENABLED", () => {
    delete process.env.SA360_PPL_CSV_EXPORT_ENABLED;
    assert.equal(isPplCsvExportEnabled(), false);
    process.env.SA360_PPL_CSV_EXPORT_ENABLED = "false";
    assert.equal(isPplCsvExportEnabled(), false);
    process.env.SA360_PPL_CSV_EXPORT_ENABLED = "true";
    assert.equal(isPplCsvExportEnabled(), true);
  });
});
