/**
 * Aged-fulfillment counts for the operational snapshot.
 *
 * Every query is a count or a single oldest-row read that an existing index
 * serves: FulfillmentOutbox(status, availableAt), LeadInventoryItem(status),
 * LeadOrder(status, createdAt). Allocation staleness is deliberately not
 * collected: LeadAllocation has no status-leading index, so a status filter
 * would scan the table. It stays null until an index migration is approved by
 * the Auth/Account lane.
 */

import type { DiagnosticsDb } from "../delivery-diagnostics/read-only.js";

export const FULFILLMENT_OUTBOX_OVERDUE_MS = 5 * 60 * 1000;

export type FulfillmentEvidence = {
  outbox: {
    pending: number;
    overdue: number;
    retryableFailure: number;
    terminalFailure: number;
    oldestPendingAvailableAt: string | null;
  };
  inventory: { reserved: number; oldestReservedAt: string | null };
  ordersActive: number;
};

export async function loadFulfillmentEvidence(db: DiagnosticsDb, now: Date): Promise<FulfillmentEvidence> {
  const overdueBefore = new Date(now.getTime() - FULFILLMENT_OUTBOX_OVERDUE_MS);
  const [pending, overdue, retryable, terminal, oldestPending, reserved, oldestReserved, ordersActive] = await Promise.all([
    db.fulfillmentOutbox.count({ where: { status: { in: ["pending", "enqueued", "processing"] } } }),
    db.fulfillmentOutbox.count({
      where: { status: { in: ["pending", "retryable_failure"] }, availableAt: { lt: overdueBefore } },
    }),
    db.fulfillmentOutbox.count({ where: { status: "retryable_failure" } }),
    db.fulfillmentOutbox.count({ where: { status: "terminal_failure" } }),
    db.fulfillmentOutbox.findFirst({
      where: { status: { in: ["pending", "retryable_failure"] } },
      orderBy: { availableAt: "asc" },
      select: { availableAt: true },
    }),
    db.leadInventoryItem.count({ where: { status: "reserved" } }),
    db.leadInventoryItem.findFirst({
      where: { status: "reserved", reservedAt: { not: null } },
      orderBy: { reservedAt: "asc" },
      select: { reservedAt: true },
    }),
    db.leadOrder.count({ where: { status: "active" } }),
  ]);
  return {
    outbox: {
      pending,
      overdue,
      retryableFailure: retryable,
      terminalFailure: terminal,
      oldestPendingAvailableAt: oldestPending?.availableAt.toISOString() ?? null,
    },
    inventory: { reserved, oldestReservedAt: oldestReserved?.reservedAt?.toISOString() ?? null },
    ordersActive,
  };
}
