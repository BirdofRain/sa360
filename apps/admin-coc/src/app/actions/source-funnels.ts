"use server";

import {
  requireAdminCocSession,
  requireAdminCocAdminSession,
} from "@/lib/admin-coc-session-guard";
import {
  deleteAdminSourceFunnelAssociation,
  fetchAdminClientSourceFunnels,
  postAdminClientSourceFunnel,
  postAdminSourceFunnelConfirm,
  postAdminSourceFunnelLeadType,
  postAdminSourceFunnelOperatorSettingsPublish,
  postAdminSourceFunnelOperatorSettingsRollback,
  postAdminSourceFunnelReassign,
  putAdminSourceFunnelOperatorSettings,
  fetchAdminSourceFunnelOperatorSettings,
} from "@/lib/admin-api/source-funnels-server";
import type {
  AssociateSourceFunnelResult,
  ClearSourceFunnelSuccess,
  ConfigureSourceFunnelLeadTypeSuccess,
  ConfirmSourceFunnelSuccess,
  ReassignSourceFunnelSuccess,
  SourceFunnelListResponse,
  SourceFunnelOriginConflict,
} from "@/lib/clients/source-funnels";

export async function listClientSourceFunnelsAction(
  clientAccountId: string
): Promise<{ ok: true; items: SourceFunnelListResponse["items"] } | { ok: false; error: string }> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const res = await fetchAdminClientSourceFunnels(clientAccountId);
  if (!res.data) return { ok: false, error: res.error ?? "Failed to load LeadCapture sources." };
  return { ok: true, items: res.data.items };
}

export async function associateClientSourceFunnelAction(
  clientAccountId: string,
  pageUrlOrSlug: string
): Promise<AssociateSourceFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminClientSourceFunnel(clientAccountId, pageUrlOrSlug);
}

export async function confirmClientSourceFunnelAction(
  sourceFunnelId: string,
  originClientAccountId: string
): Promise<ConfirmSourceFunnelSuccess | SourceFunnelOriginConflict | { ok: false; error: string }> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminSourceFunnelConfirm(sourceFunnelId, originClientAccountId);
}

export async function reassignClientSourceFunnelAction(
  sourceFunnelId: string,
  originClientAccountId: string
): Promise<ReassignSourceFunnelSuccess | { ok: false; error: string }> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminSourceFunnelReassign(sourceFunnelId, originClientAccountId);
}

export async function configureClientSourceFunnelLeadTypeAction(
  sourceFunnelId: string,
  leadTypeKey: string | null
): Promise<ConfigureSourceFunnelLeadTypeSuccess | { ok: false; error: string }> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminSourceFunnelLeadType(sourceFunnelId, leadTypeKey);
}

export async function clearClientSourceFunnelAssociationAction(
  sourceFunnelId: string
): Promise<ClearSourceFunnelSuccess | { ok: false; error: string }> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return deleteAdminSourceFunnelAssociation(sourceFunnelId);
}

export async function loadClientSourceFunnelSchedulingAction(sourceFunnelId: string) {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const res = await fetchAdminSourceFunnelOperatorSettings(sourceFunnelId);
  if (!res.data) return { ok: false as const, error: res.error ?? "Unable to load scheduling settings." };
  return res.data;
}

export async function saveClientSourceFunnelSchedulingAction(
  sourceFunnelId: string,
  input: {
    expectedRevision: number;
    schedulingUrl: string | null;
    ctaEnabled: boolean;
    ctaLabel: string | null;
  }
) {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return putAdminSourceFunnelOperatorSettings(sourceFunnelId, input);
}

export async function publishClientSourceFunnelSchedulingAction(
  sourceFunnelId: string,
  expectedRevision: number
) {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminSourceFunnelOperatorSettingsPublish(sourceFunnelId, expectedRevision);
}

export async function rollbackClientSourceFunnelSchedulingAction(
  sourceFunnelId: string,
  expectedRevision: number
) {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return postAdminSourceFunnelOperatorSettingsRollback(sourceFunnelId, expectedRevision);
}
