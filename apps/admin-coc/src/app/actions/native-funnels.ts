"use server";

import { validateNativeFunnelContent, type NativeFunnelContent } from "@sa360/shared";

import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import {
  archiveNativeFunnel,
  createNativeFunnel,
  duplicateNativeFunnel,
  listNativeFunnels,
  publishNativeFunnel,
  readNativeFunnel,
  renameNativeFunnel,
  restoreNativeFunnelRevision,
  saveNativeFunnelDraft,
  type NativeFunnelListResult,
  type NativeFunnelResult,
} from "@/lib/native-funnels/api";

/**
 * Operator actions for native funnel drafts.
 *
 * Each action re-checks the Admin C.O.C. admin session, so an observer or a
 * limited staff session cannot reach a write by posting the action directly.
 * The scoped `marketing_operator` permission is not granted here: the existing
 * admin gate stays in force until that permission is reviewed on its own.
 */

export async function listNativeFunnelsAction(
  includeArchived = false
): Promise<NativeFunnelListResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return listNativeFunnels({ includeArchived });
}

export async function readNativeFunnelAction(sourceFunnelId: string): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return readNativeFunnel(sourceFunnelId);
}

export async function createNativeFunnelAction(input: {
  name: string;
  slug: string;
  templateKey: string;
}): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return createNativeFunnel(input);
}

export async function duplicateNativeFunnelAction(
  sourceFunnelId: string,
  input: { requestedSlug?: string | null; requestedName?: string | null } = {}
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return duplicateNativeFunnel(sourceFunnelId, input);
}

export async function renameNativeFunnelAction(
  sourceFunnelId: string,
  input: { expectedRevision: number; name: string }
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return renameNativeFunnel(sourceFunnelId, input);
}

export async function saveNativeFunnelDraftAction(
  sourceFunnelId: string,
  input: { expectedRevision: number; content: NativeFunnelContent; note?: string | null }
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const validated = validateNativeFunnelContent(input.content);
  if (!validated.ok) {
    return {
      ok: false,
      message: "Fix the funnel copy before saving.",
      issues: validated.issues.slice(0, 20),
    };
  }
  return saveNativeFunnelDraft(sourceFunnelId, { ...input, content: validated.content });
}

export async function publishNativeFunnelAction(
  sourceFunnelId: string,
  input: { expectedRevision: number; note?: string | null }
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return publishNativeFunnel(sourceFunnelId, input);
}

export async function restoreNativeFunnelRevisionAction(
  sourceFunnelId: string,
  input: { expectedRevision: number; revisionNumber: number; note?: string | null }
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return restoreNativeFunnelRevision(sourceFunnelId, input);
}

export async function archiveNativeFunnelAction(
  sourceFunnelId: string,
  input: { expectedRevision: number }
): Promise<NativeFunnelResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return archiveNativeFunnel(sourceFunnelId, input);
}
