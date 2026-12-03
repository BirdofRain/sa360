/**
 * Large-order buyer CSV commit. LO-1075 (1,830 leads) expired Prisma's default
 * 5s interactive transaction inside exports/commit, before the package insert.
 * These tests run the commit path, not only Approve & Release.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { logger } from "../../lib/logger.js";
import {
  assertExplicitTestDatabaseTarget,
  assertSafeTestDatabaseUrl,
} from "../../lib/safe-test-database-url.js";
import type { SendTransactionalEmailInput } from "../../lib/transactional-email.js";
import {
  commitBuyerCsvExport,
  markSpreadsheetDelivered,
  previewBuyerCsvExport,
  sha256Hex,
} from "./buyer-csv-export.service.js";

const integrationUrlRaw =
  process.env.SA360_PPL_INTEGRATION_DATABASE_URL?.trim() ||
  process.env.SA360_TEST_DATABASE_URL?.trim() ||
  "";
const runIntegration = Boolean(integrationUrlRaw);
const SIZES = [1_200, 1_830, 2_500, 5_000] as const;

type TimingRow = {
  rowCount: number;
  prepareMs: number;
  transactionMs: number;
  totalMs: number;
  queryCount: number;
  previewMs: number;
  releaseMs: number | null;
  csvRows: number;
  uniqueAllocations: number;
  inventoryCommitted: number;
};

describe("buyer CSV large-order export commit", { skip: !runIntegration, timeout: 600_000 }, () => {
  let db: PrismaClient;
  const stamp = `${Date.now()}`;
  const clientAccountId = `lgexp_${stamp}`;
  const createdOrderIds: string[] = [];
  const timings: TimingRow[] = [];
  let queryCount = 0;
  const originalInfo = logger.info;

  before(async () => {
    const integrationUrl = assertSafeTestDatabaseUrl(integrationUrlRaw);
    process.env.DATABASE_URL = integrationUrl;
    assertExplicitTestDatabaseTarget();
    process.env.SA360_PPL_CSV_EXPORT_ENABLED = "true";
    process.env.SA360_PPL_OPERATOR_REVIEW_ENABLED = "false";
    process.env.SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED = "true";
    process.env.SA360_COMPANY_GOOGLE_SHEETS_EXECUTION_ENABLED = "false";
    db = new PrismaClient({
      datasources: { db: { url: integrationUrl } },
      log: [{ emit: "event", level: "query" }],
    });
    (db as unknown as { $on: (event: "query", callback: () => void) => void }).$on("query", () => {
      queryCount += 1;
    });
    logger.info = ((...args: unknown[]) => originalInfo(...args)) as typeof logger.info;
  });

  after(async () => {
    logger.info = originalInfo;
    if (!db) return;
    await db.buyerDeliveredIdentity.deleteMany({ where: { clientAccountId } });
    await db.companySheetsDispatchIntent.deleteMany({ where: { clientAccountId } });
    await db.companySheetsDeliveryJob.deleteMany({ where: { clientAccountId } });
    if (createdOrderIds.length > 0) {
      await db.leadDeliveryExportPackage.deleteMany({ where: { leadOrderId: { in: createdOrderIds } } });
      await db.leadAllocation.deleteMany({ where: { leadOrderId: { in: createdOrderIds } } });
    }
    await db.leadInventoryItem.deleteMany({
      where: { inventoryLot: { lotKey: { startsWith: `lgexp-${stamp}` } } },
    });
    await db.sourceLeadEvent.deleteMany({ where: { sourceLeadId: { startsWith: `lgexp-${stamp}-` } } });
    await db.inventoryLot.deleteMany({ where: { lotKey: { startsWith: `lgexp-${stamp}` } } });
    await db.leadOrder.deleteMany({ where: { id: { in: createdOrderIds } } });
    await db.$disconnect();
  });

  async function seedReservedOrder(rowCount: number, label: string) {
    const order = await db.leadOrder.create({
      data: {
        orderNumber: `LGEXP-${label}-${stamp}`,
        clientAccountId,
        clientDisplayName: "Large Export",
        status: "active",
        nicheKey: "vet",
        statesJson: ["FL"],
        leadVolume: rowCount,
        deliveryCadence: "manual_csv_fulfillment",
        campaignType: "large_export_test",
        crmPackage: "manual_csv_only",
        createdByRole: "admin",
        submittedAt: new Date(),
        activatedAt: new Date(),
        orderKind: "pay_per_lead",
        fulfillmentMode: "pooled_matching",
        requestedQuantity: rowCount,
        proposedQuantity: rowCount,
        reservedQuantity: rowCount,
        fulfilledQuantity: 0,
        paymentConfirmationStatus: "confirmed",
      },
    });
    createdOrderIds.push(order.id);
    const lot = await db.inventoryLot.create({
      data: {
        lotKey: `lgexp-${stamp}-${label}`,
        displayName: `Large export ${label}`,
        sourceProvider: "manual_import",
        sourceLane: "aged_inventory_bulk_csv",
        nicheKey: "vet",
        inventoryClass: "aged",
        status: "active",
      },
    });
    const receivedAt = new Date("2024-06-01T00:00:00.000Z");
    const events = Array.from({ length: rowCount }, (_, index) => ({
      sourceProvider: "manual_import" as const,
      sourceSystem: "csv_import" as const,
      sourceType: "bulk_import" as const,
      sourceLeadId: `lgexp-${stamp}-${label}-${index}`,
      receivedAt,
      rawPayloadJson: {},
      normalizedPayloadJson: {
        contact: {
          first_name: "Ada",
          last_name: "Lovelace",
          phone_e164: `+1202555${String(index).padStart(4, "0")}`,
          email: `${label}-${index}@large-export.test`,
          state: "FL",
        },
        lead_details: {
          consumer_age: 68,
          niche: { branch_of_service: "Army", primary_concern: "burial" },
        },
      },
      enrichmentMetadataJson: {},
    }));
    for (let offset = 0; offset < events.length; offset += 500) {
      await db.sourceLeadEvent.createMany({ data: events.slice(offset, offset + 500) });
    }
    const storedEvents = await db.sourceLeadEvent.findMany({
      where: { sourceLeadId: { startsWith: `lgexp-${stamp}-${label}-` } },
      select: { id: true },
      orderBy: { sourceLeadId: "asc" },
    });
    assert.equal(storedEvents.length, rowCount);
    const items = storedEvents.map((event, index) => ({
      inventoryLotId: lot.id,
      sourceLeadEventId: event.id,
      generatedAt: new Date(Date.UTC(2024, 0, 1) + index * 1000),
      normalizedState: "FL",
      nicheKey: "vet",
      sourceProvider: "manual_import" as const,
      sourceLane: "aged_inventory_bulk_csv",
      inventoryClass: "aged" as const,
      status: "reserved" as const,
      reservedAt: new Date("2026-12-03T20:06:15.000Z"),
    }));
    for (let offset = 0; offset < items.length; offset += 500) {
      await db.leadInventoryItem.createMany({ data: items.slice(offset, offset + 500) });
    }
    const storedItems = await db.leadInventoryItem.findMany({
      where: { inventoryLotId: lot.id },
      select: { id: true, sourceLeadEventId: true },
    });
    const allocations = storedItems.map((item, index) => ({
      sourceLeadEventId: item.sourceLeadEventId,
      leadOrderId: order.id,
      leadInventoryItemId: item.id,
      clientAccountId,
      status: "reserved" as const,
      allocationPolicyVersion: "large-export-test",
      idempotencyKey: `lgexp-${stamp}-${label}-alloc-${index}`,
      reservedAt: new Date("2026-12-03T20:06:15.000Z"),
    }));
    for (let offset = 0; offset < allocations.length; offset += 500) {
      await db.leadAllocation.createMany({ data: allocations.slice(offset, offset + 500) });
    }
    const allocationCount = await db.leadAllocation.count({ where: { leadOrderId: order.id } });
    assert.equal(allocationCount, rowCount);
    return order;
  }

  it("commits 1,200, 1,830, 2,500, and 5,000 leads inside the insert budget", async () => {
    const captured: Array<Record<string, unknown>> = [];
    logger.info = ((...args: unknown[]) => {
      if (args[0] === "buyer_csv_export.commit_timing" && args[1] && typeof args[1] === "object") {
        captured.push(args[1] as Record<string, unknown>);
      }
      return originalInfo(...args);
    }) as typeof logger.info;

    for (const rowCount of SIZES) {
      const order = await seedReservedOrder(rowCount, `n${rowCount}`);
      const previewStarted = Date.now();
      const preview = await previewBuyerCsvExport({ orderId: order.id }, db);
      const previewMs = Date.now() - previewStarted;
      assert.equal(preview.ok, true, JSON.stringify(preview));
      if (!preview.ok || !("rowCount" in preview)) return;
      assert.equal(preview.rowCount, rowCount);

      queryCount = 0;
      const started = Date.now();
      const exported = await commitBuyerCsvExport(
        { orderId: order.id, idempotencyKey: `lgexp-${stamp}-export-${rowCount}`, createdBy: "large-export-test" },
        db
      );
      const totalMs = Date.now() - started;
      const commitQueryCount = queryCount;
      assert.equal(exported.ok, true, JSON.stringify(exported));
      if (!exported.ok) return;
      assert.equal(exported.idempotentReplay, false);
      assert.equal(exported.rowCount, rowCount);
      const timing = captured.at(-1);
      assert.ok(timing);
      assert.equal(timing?.rowCount, rowCount);
      assert.ok(Number(timing?.transactionMs) < 5_000, `insert transaction ${timing?.transactionMs}ms`);

      const stored = await db.leadDeliveryExportPackage.findUniqueOrThrow({ where: { id: exported.exportId } });
      const csvRows = stored.csvContent.trimEnd().split("\n").length - 1;
      assert.equal(csvRows, rowCount);
      assert.equal(stored.rowCount, rowCount);
      assert.equal(stored.contentSha256, sha256Hex(stored.csvContent));
      assert.equal(stored.contentSha256, exported.contentSha256);
      assert.equal(stored.spreadsheetDeliveredAt, null);
      assert.equal(stored.customerReleaseNotifyStatus, null);
      const allocationIds = stored.allocationIdsJson as string[];
      assert.equal(allocationIds.length, rowCount);
      assert.equal(new Set(allocationIds).size, rowCount);
      assert.equal(await db.leadAllocation.count({ where: { leadOrderId: order.id, status: "reserved" } }), rowCount);
      assert.equal(await db.leadInventoryItem.count({
        where: { leadAllocations: { some: { leadOrderId: order.id } }, status: "reserved" },
      }), rowCount);
      assert.equal(await db.buyerDeliveredIdentity.count({ where: { clientAccountId, leadAllocationId: { in: allocationIds } } }), 0);

      const replay = await commitBuyerCsvExport(
        { orderId: order.id, idempotencyKey: `lgexp-${stamp}-export-${rowCount}` },
        db
      );
      assert.equal(replay.ok, true);
      if (!replay.ok) return;
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.exportId, exported.exportId);
      assert.equal(await db.leadDeliveryExportPackage.count({ where: { leadOrderId: order.id } }), 1);

      let releaseMs: number | null = null;
      let inventoryCommitted = 0;
      if (rowCount === 1_830) {
        const sendCalls: SendTransactionalEmailInput[] = [];
        const releaseStarted = Date.now();
        const [first, second] = await Promise.all([
          markSpreadsheetDelivered(
            {
              exportId: exported.exportId,
              confirmationPhrase: "MARK SPREADSHEET DELIVERED",
              idempotencyKey: `lgexp-${stamp}-release-a`,
              deliveredBy: "large-export-test",
            },
            db,
            { send: async (input) => {
              sendCalls.push(input);
              return { ok: true, id: "should-not-send" };
            } }
          ),
          markSpreadsheetDelivered(
            {
              exportId: exported.exportId,
              confirmationPhrase: "MARK SPREADSHEET DELIVERED",
              idempotencyKey: `lgexp-${stamp}-release-b`,
              deliveredBy: "large-export-test",
            },
            db,
            { send: async () => ({ ok: true, id: "should-not-send" }) }
          ),
        ]);
        releaseMs = Date.now() - releaseStarted;
        assert.equal(first.ok, true, JSON.stringify(first));
        assert.equal(second.ok, true, JSON.stringify(second));
        if (!first.ok || !second.ok) return;
        assert.equal([first, second].filter((result) => !result.idempotentReplay).length, 1);
        assert.equal(sendCalls.length, 0);
        assert.ok(releaseMs < 5_000, `1830 release took ${releaseMs}ms`);
        inventoryCommitted = await db.leadInventoryItem.count({
          where: { leadAllocations: { some: { leadOrderId: order.id } }, status: "committed" },
        });
        assert.equal(inventoryCommitted, rowCount);
        assert.equal(await db.leadAllocation.count({ where: { leadOrderId: order.id, status: "committed" } }), rowCount);
        assert.equal(await db.buyerDeliveredIdentity.count({ where: { leadAllocationId: { in: allocationIds } } }), rowCount);
        assert.equal(await db.companySheetsDispatchIntent.count({ where: { exportPackageId: exported.exportId } }), 0);
        assert.equal(await db.companySheetsDeliveryJob.count({ where: { exportPackageId: exported.exportId } }), 0);
        const releasedPackage = await db.leadDeliveryExportPackage.findUniqueOrThrow({ where: { id: exported.exportId } });
        assert.ok(releasedPackage.spreadsheetDeliveredAt);
        assert.equal(releasedPackage.customerReleaseNotifyStatus, "skipped");
        const lost = await markSpreadsheetDelivered(
          {
            exportId: exported.exportId,
            confirmationPhrase: "MARK SPREADSHEET DELIVERED",
            idempotencyKey: releasedPackage.spreadsheetDeliveryIdempotencyKey ?? `lgexp-${stamp}-release-a`,
            deliveredBy: "large-export-test",
          },
          db,
          { send: async (input) => {
            sendCalls.push(input);
            return { ok: true, id: "should-not-send" };
          } }
        );
        assert.equal(lost.ok, true);
        if (!lost.ok) return;
        assert.equal(lost.idempotentReplay, true);
        assert.equal(sendCalls.length, 0);
        assert.equal(await db.buyerDeliveredIdentity.count({ where: { leadAllocationId: { in: allocationIds } } }), rowCount);
      }

      timings.push({
        rowCount,
        prepareMs: Number(timing?.prepareMs),
        transactionMs: Number(timing?.transactionMs),
        totalMs,
        queryCount: commitQueryCount,
        previewMs,
        releaseMs,
        csvRows,
        uniqueAllocations: new Set(allocationIds).size,
        inventoryCommitted,
      });
    }

    mkdirSync("/opt/cursor/artifacts", { recursive: true });
    writeFileSync(
      "/opt/cursor/artifacts/lo-1075-export-timings.json",
      JSON.stringify({ sizes: timings, note: "transactionMs is the package-insert interactive transaction" }, null, 2)
    );
  });

  it("keeps a concurrent second package from doubling a release, and rolls a changed snapshot back", async () => {
    const order = await seedReservedOrder(40, "race");
    const [first, second] = await Promise.all([
      commitBuyerCsvExport({ orderId: order.id, idempotencyKey: `lgexp-${stamp}-race-a` }, db),
      commitBuyerCsvExport({ orderId: order.id, idempotencyKey: `lgexp-${stamp}-race-b` }, db),
    ]);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(second.ok, true, JSON.stringify(second));
    if (!first.ok || !second.ok) return;
    assert.equal(first.exportId === second.exportId, false);
    assert.equal(await db.leadDeliveryExportPackage.count({ where: { leadOrderId: order.id } }), 2);
    assert.equal(await db.leadAllocation.count({ where: { leadOrderId: order.id, status: "reserved" } }), 40);

    const sendCalls: SendTransactionalEmailInput[] = [];
    const released = await markSpreadsheetDelivered(
      {
        exportId: first.exportId,
        confirmationPhrase: "MARK SPREADSHEET DELIVERED",
        idempotencyKey: `lgexp-${stamp}-race-release`,
        deliveredBy: "large-export-test",
      },
      db,
      { send: async (input) => {
        sendCalls.push(input);
        return { ok: true, id: "no" };
      } }
    );
    assert.equal(released.ok, true, JSON.stringify(released));
    const secondRelease = await markSpreadsheetDelivered(
      {
        exportId: second.exportId,
        confirmationPhrase: "MARK SPREADSHEET DELIVERED",
        idempotencyKey: `lgexp-${stamp}-race-release-2`,
        deliveredBy: "large-export-test",
      },
      db,
      { send: async (input) => {
        sendCalls.push(input);
        return { ok: true, id: "no" };
      } }
    );
    assert.equal(secondRelease.ok, false);
    if (secondRelease.ok) return;
    assert.equal(secondRelease.code, "release_row_count");
    assert.equal(sendCalls.length, 0);
    const identities = await db.buyerDeliveredIdentity.count({
      where: { leadAllocationId: { in: first.allocationIds } },
    });
    assert.equal(identities, 40);
    const secondPackage = await db.leadDeliveryExportPackage.findUniqueOrThrow({ where: { id: second.exportId } });
    assert.equal(secondPackage.spreadsheetDeliveredAt, null);
    assert.equal(await db.companySheetsDispatchIntent.count({ where: { leadOrderId: order.id } }), 0);
    assert.equal(await db.companySheetsDeliveryJob.count({ where: { leadOrderId: order.id } }), 0);

    const fresh = await seedReservedOrder(8, "shift");
    let releaseLock: () => void = () => undefined;
    const locked = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const holder = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "LeadAllocation" WHERE "leadOrderId" = ${fresh.id} FOR UPDATE`;
        releaseLock();
        await new Promise((resolve) => setTimeout(resolve, 800));
        const one = await tx.leadAllocation.findFirstOrThrow({
          where: { leadOrderId: fresh.id, status: "reserved" },
          select: { id: true },
        });
        await tx.leadAllocation.update({ where: { id: one.id }, data: { status: "released" } });
      },
      { maxWait: 5_000, timeout: 20_000 }
    );
    await locked;
    const shifted = await commitBuyerCsvExport(
      { orderId: fresh.id, idempotencyKey: `lgexp-${stamp}-shift` },
      db
    );
    await holder;
    assert.equal(shifted.ok, false, JSON.stringify(shifted));
    if (shifted.ok) return;
    assert.equal(shifted.code, "export_snapshot_changed");
    assert.equal(await db.leadDeliveryExportPackage.count({ where: { leadOrderId: fresh.id } }), 0);
    assert.equal(await db.leadAllocation.count({ where: { leadOrderId: fresh.id, status: "reserved" } }), 7);
    assert.equal(await db.leadAllocation.count({ where: { leadOrderId: fresh.id, status: "released" } }), 1);
    const freshAllocationIds = (
      await db.leadAllocation.findMany({ where: { leadOrderId: fresh.id }, select: { id: true } })
    ).map((row) => row.id);
    assert.equal(
      await db.buyerDeliveredIdentity.count({ where: { leadAllocationId: { in: freshAllocationIds } } }),
      0
    );
  });
});
