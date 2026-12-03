import "server-only";

import { adminFetchJson, isAdminApiConfigured } from "@/lib/admin-api/server";
import { AdminCocForbiddenError, requireStaffWorkspacePermission } from "@/lib/admin-coc-session-guard";
import { parsePortalAccountProfile, type PortalAccountProfile } from "@/lib/client-portal/account-profile";
import { mapClientLeadDeliveryDetail, mapClientLeadDeliveryRows, type PortalLeadDetailView, type PortalLeadView } from "@/lib/client-portal/map-client-leads";
import { mapClientLeadOrderDetail, mapClientLeadOrderRows, type PortalOrderDetailView, type PortalOrderView } from "@/lib/client-portal/map-client-orders";
import {
  parsePortalOrderSheetsEvidence,
  type PortalCompanySheetsDestination,
  type PortalOrderSheetsEvidence,
} from "@/lib/client-portal-api/company-sheets";
import { PORTAL_LEAD_LIST_PAGE_SIZE } from "@/lib/client-portal/portal-lead-list-status";
import { mapClientReleasedDeliveries, type PortalOrderDelivery } from "@/lib/client-portal/portal-order-deliveries";
import { portalOrderLinkedLeadsState, type PortalOrderLinkedLeadsState } from "@/lib/client-portal/portal-order-linked-leads-state";
import { attachReleasedDeliveriesToOrder, buildPortalJourneyHome, type PortalJourneyHomeModel } from "@/lib/client-portal/portal-journey";
import { teamPortalPreviewBase, teamPortalPreviewExit } from "@/lib/client-portal/portal-surface";
import { isTeamWorkspaceEnabled } from "./config";
import { normalizeTeamWorkspaceClientId } from "./contract";
import { readAdminErrorCode } from "./parse";

export type TeamPortalPreviewBlock =
  | { kind: "disabled" }
  | { kind: "invalid_client" }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "error"; message: string };

export type TeamPortalPreviewShell =
  | TeamPortalPreviewBlock
  | {
      kind: "ready";
      clientAccountId: string;
      displayName: string;
      basePath: string;
      exitHref: string;
    };

type FetchFailure = { ok: false; status: number; body: string };

const LOAD_ERROR = "This client’s portal could not be loaded.";

export async function loadTeamPortalPreviewShell(rawId: string): Promise<TeamPortalPreviewShell> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const result = await adminFetchJson<unknown>(previewPath(gate.clientAccountId));
  if (!result.ok) return blocked(result);
  const client = readClient(result.data, gate.clientAccountId);
  if (!client) return { kind: "error", message: LOAD_ERROR };
  return {
    kind: "ready",
    clientAccountId: client.clientAccountId,
    displayName: client.displayName,
    basePath: teamPortalPreviewBase(client.clientAccountId),
    exitHref: teamPortalPreviewExit(client.clientAccountId),
  };
}

export async function loadTeamPortalPreviewHome(rawId: string): Promise<
  | TeamPortalPreviewBlock
  | {
      kind: "ready";
      displayName: string;
      basePath: string;
      model: PortalJourneyHomeModel;
    }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const [accountResult, ordersResult] = await Promise.all([
    adminFetchJson<unknown>(previewPath(gate.clientAccountId, "/account")),
    adminFetchJson<unknown>(previewPath(gate.clientAccountId, "/lead-orders")),
  ]);
  if (!accountResult.ok && isHardBlock(accountResult)) return blocked(accountResult);
  if (!ordersResult.ok && isHardBlock(ordersResult)) return blocked(ordersResult);

  const client = accountResult.ok ? readClient(accountResult.data, gate.clientAccountId) : null;
  const displayName = client?.displayName ?? gate.clientAccountId;
  const account = accountResult.ok ? readAccount(accountResult.data, gate.clientAccountId) : null;
  const accountFailed = !accountResult.ok || !account;
  const ordersFailed = !ordersResult.ok;
  const mappedOrders = ordersFailed ? [] : mapClientLeadOrderRows(readItems(ordersResult.data));
  const ordersWithDeliveries = ordersFailed
    ? []
    : await Promise.all(
        mappedOrders.map(async (order) => {
          const exportsResult = await adminFetchJson<unknown>(
            previewPath(gate.clientAccountId, `/lead-orders/${encodeURIComponent(order.id)}/exports`)
          );
          return attachReleasedDeliveriesToOrder(
            order,
            exportsResult.ok ? { ok: true, items: readItems(exportsResult.data) } : { ok: false }
          );
        })
      );
  return {
    kind: "ready",
    displayName,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    model: buildPortalJourneyHome({
      account: accountFailed || !account ? { ok: false } : { ok: true, value: account },
      orders: ordersFailed ? { ok: false } : { ok: true, value: ordersWithDeliveries },
    }),
  };
}

export async function loadTeamPortalPreviewLeads(
  rawId: string,
  query: { status?: string; q?: string; from?: string; to?: string; cursor?: string }
): Promise<
  | TeamPortalPreviewBlock
  | {
      kind: "ready";
      displayName: string;
      basePath: string;
      leads: PortalLeadView[];
      nextCursor: string | null;
      error: string | null;
    }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const params = new URLSearchParams();
  params.set("limit", String(PORTAL_LEAD_LIST_PAGE_SIZE));
  if (query.status) params.set("status", query.status);
  if (query.q) params.set("q", query.q);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.cursor) params.set("cursor", query.cursor);
  const result = await adminFetchJson<unknown>(
    `${previewPath(gate.clientAccountId, "/lead-delivery")}?${params.toString()}`
  );
  if (!result.ok) {
    if (isHardBlock(result)) return blocked(result);
    return {
      kind: "ready",
      displayName: gate.clientAccountId,
      basePath: teamPortalPreviewBase(gate.clientAccountId),
      leads: [],
      nextCursor: null,
      error: LOAD_ERROR,
    };
  }
  const client = readClient(result.data, gate.clientAccountId);
  if (!client && hasClient(result.data)) return { kind: "error", message: LOAD_ERROR };
  return {
    kind: "ready",
    displayName: client?.displayName ?? gate.clientAccountId,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    leads: mapClientLeadDeliveryRows(readItems(result.data)),
    nextCursor: readCursor(result.data),
    error: null,
  };
}

export async function loadTeamPortalPreviewLead(
  rawId: string,
  leadId: string
): Promise<
  | TeamPortalPreviewBlock
  | { kind: "missing" }
  | { kind: "ready"; displayName: string; basePath: string; lead: PortalLeadDetailView }
  | { kind: "unavailable"; displayName: string; basePath: string }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const result = await adminFetchJson<unknown>(
    previewPath(gate.clientAccountId, `/lead-delivery/${encodeURIComponent(leadId)}`)
  );
  if (!result.ok) {
    if (isHardBlock(result)) return blocked(result);
    if (result.status === 404 || result.status === 400) return { kind: "missing" };
    return {
      kind: "unavailable",
      displayName: gate.clientAccountId,
      basePath: teamPortalPreviewBase(gate.clientAccountId),
    };
  }
  const client = readClient(result.data, gate.clientAccountId);
  if (hasClient(result.data) && !client) return { kind: "error", message: LOAD_ERROR };
  const lead = mapClientLeadDeliveryDetail(readField(result.data, "item"));
  if (!lead) return { kind: "missing" };
  return {
    kind: "ready",
    displayName: client?.displayName ?? gate.clientAccountId,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    lead,
  };
}

export async function loadTeamPortalPreviewOrders(rawId: string): Promise<
  | TeamPortalPreviewBlock
  | {
      kind: "ready";
      displayName: string;
      basePath: string;
      orders: PortalOrderView[];
      error: string | null;
    }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const result = await adminFetchJson<unknown>(previewPath(gate.clientAccountId, "/lead-orders"));
  if (!result.ok) {
    if (isHardBlock(result)) return blocked(result);
    return {
      kind: "ready",
      displayName: gate.clientAccountId,
      basePath: teamPortalPreviewBase(gate.clientAccountId),
      orders: [],
      error: LOAD_ERROR,
    };
  }
  const client = readClient(result.data, gate.clientAccountId);
  if (hasClient(result.data) && !client) return { kind: "error", message: LOAD_ERROR };
  return {
    kind: "ready",
    displayName: client?.displayName ?? gate.clientAccountId,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    orders: mapClientLeadOrderRows(readItems(result.data)),
    error: null,
  };
}

export async function loadTeamPortalPreviewOrder(
  rawId: string,
  orderId: string
): Promise<
  | TeamPortalPreviewBlock
  | { kind: "missing" }
  | { kind: "unavailable"; displayName: string; basePath: string }
  | {
      kind: "ready";
      displayName: string;
      basePath: string;
      order: PortalOrderDetailView;
      linked: PortalOrderLinkedLeadsState;
      deliveries: PortalOrderDelivery[];
      deliveriesError: string | null;
      sheetsEvidence: PortalOrderSheetsEvidence[];
      sheetsError: string | null;
    }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const result = await adminFetchJson<unknown>(
    previewPath(gate.clientAccountId, `/lead-orders/${encodeURIComponent(orderId)}`)
  );
  if (!result.ok) {
    if (isHardBlock(result)) return blocked(result);
    if (result.status === 404 || result.status === 400) return { kind: "missing" };
    return {
      kind: "unavailable",
      displayName: gate.clientAccountId,
      basePath: teamPortalPreviewBase(gate.clientAccountId),
    };
  }
  const client = readClient(result.data, gate.clientAccountId);
  if (hasClient(result.data) && !client) return { kind: "error", message: LOAD_ERROR };
  const order = mapClientLeadOrderDetail(readField(result.data, "item"));
  if (!order) return { kind: "missing" };
  const leads = record(readField(result.data, "leads"));
  const exportsBody = record(readField(result.data, "exports"));
  const linked = portalOrderLinkedLeadsState({
    items: Array.isArray(leads?.items) ? leads.items : [],
    error: null,
    nextCursor: typeof leads?.nextCursor === "string" ? leads.nextCursor : null,
  });
  const deliveries = mapClientReleasedDeliveries(
    Array.isArray(exportsBody?.items) ? exportsBody.items : [],
    order.id
  );
  return {
    kind: "ready",
    displayName: client?.displayName ?? gate.clientAccountId,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    order,
    linked,
    deliveries,
    deliveriesError: null,
    sheetsEvidence: parsePortalOrderSheetsEvidence(readField(result.data, "sheetsEvidence")),
    sheetsError: null,
  };
}

export async function loadTeamPortalPreviewAccount(rawId: string): Promise<
  | TeamPortalPreviewBlock
  | {
      kind: "ready";
      displayName: string;
      basePath: string;
      account: PortalAccountProfile;
      accountUnavailable: boolean;
      sheetsDestination: PortalCompanySheetsDestination | null;
      sheetsError: string | null;
    }
> {
  const gate = await openPreview(rawId);
  if (gate.kind !== "open") return gate;
  const result = await adminFetchJson<unknown>(previewPath(gate.clientAccountId, "/account"));
  if (!result.ok && isHardBlock(result)) return blocked(result);
  const client = result.ok ? readClient(result.data, gate.clientAccountId) : null;
  if (result.ok && hasClient(result.data) && !client) return { kind: "error", message: LOAD_ERROR };
  const displayName = client?.displayName ?? gate.clientAccountId;
  const account = result.ok ? readAccount(result.data, gate.clientAccountId) : null;
  const fallback: PortalAccountProfile = {
    clientDisplayName: displayName,
    portalDisplayName: null,
    portalLoginEmail: null,
    primaryNicheKeys: [],
    primaryProductTypes: [],
    status: "onboarding",
    profileComplete: false,
    readyToOrder: false,
    missingFields: ["primaryNicheKeys", "primaryProductTypes"],
  };
  return {
    kind: "ready",
    displayName,
    basePath: teamPortalPreviewBase(gate.clientAccountId),
    account: account ?? fallback,
    accountUnavailable: !result.ok || !account,
    sheetsDestination: result.ok ? readSheetsDestination(result.data) : null,
    sheetsError: result.ok ? null : "Spreadsheet status is unavailable",
  };
}

async function openPreview(
  rawId: string
): Promise<{ kind: "open"; clientAccountId: string } | TeamPortalPreviewBlock> {
  try {
    await requireStaffWorkspacePermission("team_workspace");
  } catch (error) {
    if (error instanceof AdminCocForbiddenError) return { kind: "forbidden" };
    throw error;
  }
  if (!isTeamWorkspaceEnabled()) return { kind: "disabled" };
  const clientAccountId = normalizeTeamWorkspaceClientId(rawId);
  if (!clientAccountId) return { kind: "invalid_client" };
  if (!isAdminApiConfigured()) return { kind: "error", message: "The admin API is not configured for this app." };
  return { kind: "open", clientAccountId };
}

function previewPath(clientAccountId: string, suffix = ""): string {
  return `/admin/v1/team-workspace/clients/${encodeURIComponent(clientAccountId)}/portal-preview${suffix}`;
}

function blocked(result: FetchFailure): TeamPortalPreviewBlock {
  const code = readAdminErrorCode(result.status, result.body);
  if (code === "team_workspace_disabled") return { kind: "disabled" };
  if (code === "client_not_found" || (result.status === 404 && code === "not_found")) return { kind: "not_found" };
  if (code === "forbidden" || result.status === 403 || result.status === 401) return { kind: "forbidden" };
  return { kind: "error", message: LOAD_ERROR };
}

function isHardBlock(result: FetchFailure): boolean {
  const code = readAdminErrorCode(result.status, result.body);
  return (
    code === "team_workspace_disabled" ||
    code === "client_not_found" ||
    code === "forbidden" ||
    result.status === 401 ||
    result.status === 403 ||
    result.status === 404
  );
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readField(data: unknown, key: string): unknown {
  return record(data)?.[key];
}

function hasClient(data: unknown): boolean {
  return readField(data, "client") !== undefined;
}

function readClient(data: unknown, expectedId: string): { clientAccountId: string; displayName: string } | null {
  const client = record(readField(data, "client"));
  if (!client) return null;
  if (client.clientAccountId !== expectedId) return null;
  const displayName = typeof client.displayName === "string" ? client.displayName.trim() : "";
  return { clientAccountId: expectedId, displayName: displayName || expectedId };
}

function readItems(data: unknown): unknown[] {
  const items = readField(data, "items");
  return Array.isArray(items) ? items : [];
}

function readCursor(data: unknown): string | null {
  const cursor = readField(data, "nextCursor");
  return typeof cursor === "string" && cursor.trim() ? cursor : null;
}

function readAccount(data: unknown, expectedId: string): PortalAccountProfile | null {
  if (hasClient(data) && !readClient(data, expectedId)) return null;
  return parsePortalAccountProfile(readField(data, "account"));
}

function readSheetsDestination(data: unknown): PortalCompanySheetsDestination | null {
  const destination = record(readField(data, "sheetsDestination"));
  if (!destination || destination.configured !== true) return null;
  const url = destination.spreadsheetUrl;
  if (typeof url !== "string" || !url.startsWith("https://docs.google.com/spreadsheets/")) return null;
  return destination as PortalCompanySheetsDestination;
}
