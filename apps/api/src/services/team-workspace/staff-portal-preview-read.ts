/**
 * Staff preview of the customer portal.
 *
 * These reads are the customer presenters and list functions. They do not
 * require portalEnabled, a portal login, or a linked email. The caller must
 * already have authorized the staff member for this client. Lookups stay on
 * the path client. There is no download, release, or account write here.
 */

import type { PrismaClient } from "@prisma/client";

import { findClientAccountById } from "../../repositories/client-account.repository.js";
import { prisma as defaultPrisma } from "../../lib/db.js";
import { getClientAccountProfile } from "../client-account-profile.service.js";
import {
  getCompanySheetsDestinationForClient,
  presentCompanySheetsPortal,
} from "../company-google/company-sheets-destination.service.js";
import { getCompanySheetsOrderEvidenceForClient } from "../company-sheets-delivery/company-sheets-delivery.service.js";
import {
  getLeadDeliveryReadModelById,
  listLeadDeliveryReadModel,
  type LeadDeliveryReadServiceDeps,
} from "../lead-delivery/lead-delivery-read.service.js";
import {
  presentLeadDeliveryDetail,
  presentLeadDeliveryListRow,
} from "../lead-delivery/lead-delivery-present.service.js";
import { listCustomerDeliveredLeadDelivery } from "../lead-delivery/portal-delivered-list.js";
import type { SourceLeadEventListFilters } from "../../repositories/source-lead-event.repository.js";
import type { LeadOrderListFilters } from "../../repositories/lead-order.repository.js";
import { listFulfilledLeadsForClientOrder } from "../lead-order/lead-order-fulfilled-leads.service.js";
import { listClientReleasedDeliveries } from "../lead-order/lead-order-released-deliveries.service.js";
import { presentLeadOrderDetail, presentLeadOrderListRow } from "../lead-order/lead-order-present.service.js";
import {
  getClientLeadOrder,
  listClientLeadOrders,
  type LeadOrderServiceDeps,
} from "../lead-order/lead-order.service.js";
import { TEAM_WORKSPACE_CLIENT_ID } from "./team-workspace-read.js";

export type StaffPortalPreviewDeps = LeadOrderServiceDeps &
  LeadDeliveryReadServiceDeps & {
    db?: PrismaClient;
  };

export type StaffPortalPreviewClient = {
  clientAccountId: string;
  displayName: string;
};

export async function resolveStaffPortalPreviewClient(
  rawId: string,
  deps: StaffPortalPreviewDeps = {}
): Promise<StaffPortalPreviewClient | null> {
  const clientAccountId = rawId.trim();
  if (!TEAM_WORKSPACE_CLIENT_ID.test(clientAccountId)) return null;
  const db = deps.db ?? defaultPrisma;
  const account = await findClientAccountById(clientAccountId, db);
  if (!account) return null;
  const portalName = account.portalDisplayName?.trim();
  return {
    clientAccountId: account.clientAccountId,
    displayName: portalName || account.clientDisplayName,
  };
}

export async function readStaffPortalPreviewAccount(
  client: StaffPortalPreviewClient,
  deps: StaffPortalPreviewDeps = {}
) {
  const db = deps.db ?? defaultPrisma;
  const profile = await getClientAccountProfile(client.clientAccountId, {
    findClientAccountByIdImpl: (id) => findClientAccountById(id, db),
  });
  const sheets = await getCompanySheetsDestinationForClient(client.clientAccountId, { db });
  return {
    account: profile.ok ? profile.account : null,
    sheetsDestination: sheets.destination ? presentCompanySheetsPortal(sheets.destination) : null,
  };
}

export async function readStaffPortalPreviewLeads(
  client: StaffPortalPreviewClient,
  filters: Omit<SourceLeadEventListFilters, "status"> & { status?: string },
  deps: StaffPortalPreviewDeps = {}
) {
  const shared = {
    limit: filters.limit,
    cursor: filters.cursor,
    clientAccountIdResolved: client.clientAccountId,
    search: filters.search,
    receivedFrom: filters.receivedFrom,
    receivedTo: filters.receivedTo,
  };
  const page =
    filters.status === "delivered"
      ? await listCustomerDeliveredLeadDelivery(shared, deps)
      : await listLeadDeliveryReadModel(shared, deps);
  return {
    items: page.items.map((row) => presentLeadDeliveryListRow(row, "client")),
    nextCursor: page.nextCursor,
  };
}

export async function readStaffPortalPreviewLead(
  client: StaffPortalPreviewClient,
  leadId: string,
  deps: StaffPortalPreviewDeps = {}
) {
  const ctx = await getLeadDeliveryReadModelById(leadId, deps);
  if (!ctx) return null;
  const rowClientId =
    ctx.sourceLead.clientAccountIdResolved ?? ctx.decision?.destinationClientAccountId ?? null;
  if (rowClientId !== client.clientAccountId) return null;
  return presentLeadDeliveryDetail(ctx, "client");
}

export async function readStaffPortalPreviewOrders(
  client: StaffPortalPreviewClient,
  filters: LeadOrderListFilters,
  deps: StaffPortalPreviewDeps = {}
) {
  const page = await listClientLeadOrders(
    { ...filters, clientAccountId: client.clientAccountId },
    deps
  );
  return {
    items: page.items.map((row) => presentLeadOrderListRow(row, "client")),
    nextCursor: page.nextCursor,
  };
}

export async function readStaffPortalPreviewOrder(
  client: StaffPortalPreviewClient,
  orderId: string,
  deps: StaffPortalPreviewDeps = {}
) {
  const row = await getClientLeadOrder(orderId, client.clientAccountId, deps);
  if (!row) return null;
  const [leads, deliveries, evidence] = await Promise.all([
    listFulfilledLeadsForClientOrder(
      { orderId: row.id, clientAccountId: client.clientAccountId, limit: 50 },
      deps
    ),
    listClientReleasedDeliveries({ orderId: row.id, clientAccountId: client.clientAccountId }, deps),
    getCompanySheetsOrderEvidenceForClient(
      { clientAccountId: client.clientAccountId, leadOrderId: row.id },
      { db: deps.db }
    ),
  ]);
  return {
    item: presentLeadOrderDetail(row, "client"),
    leads: leads ?? { items: [], nextCursor: null },
    exports: deliveries ?? { items: [] },
    sheetsEvidence: evidence,
  };
}

export async function readStaffPortalPreviewOrderExports(
  client: StaffPortalPreviewClient,
  orderId: string,
  deps: StaffPortalPreviewDeps = {}
) {
  return listClientReleasedDeliveries(
    { orderId, clientAccountId: client.clientAccountId },
    deps
  );
}
