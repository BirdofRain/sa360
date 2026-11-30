"use server";

import { validateAgedVetLandingContent, type AgedVetLandingContent } from "@sa360/shared";

import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import {
  loadLandingEditorDocument,
  publishLandingEditorDraft,
  rollbackLandingEditorRevision,
  saveLandingEditorDraft,
  type LandingEditorResult,
} from "@/lib/landing-content/api";

export async function reloadLandingContentAction(): Promise<LandingEditorResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return loadLandingEditorDocument();
}

export async function saveLandingContentDraftAction(input: {
  expectedGeneration: number;
  content: AgedVetLandingContent;
}): Promise<LandingEditorResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const validated = validateAgedVetLandingContent(input.content);
  if (!validated.ok) {
    return { ok: false, message: "Fix the landing copy before saving.", issues: validated.issues.slice(0, 20) };
  }
  return saveLandingEditorDraft({ expectedGeneration: input.expectedGeneration, content: validated.content });
}

export async function publishLandingContentAction(input: {
  expectedGeneration: number;
  note: string;
}): Promise<LandingEditorResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return publishLandingEditorDraft(input);
}

export async function rollbackLandingContentAction(input: {
  expectedGeneration: number;
  revision: number;
}): Promise<LandingEditorResult> {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return rollbackLandingEditorRevision(input);
}
