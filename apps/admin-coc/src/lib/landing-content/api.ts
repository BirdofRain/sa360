import "server-only";

import type { AgedVetLandingContent } from "@sa360/shared";

import { adminRequestJson } from "@/lib/admin-api/server";

import { landingEditorError, parseLandingEditorDocument, type LandingEditorDocument, type LandingEditorFailure } from "./document.ts";

const PAGE = "/admin/v1/marketing/landing-pages/aged-vet-leads";

export type LandingEditorResult = { ok: true; document: LandingEditorDocument } | LandingEditorFailure;

async function readResponse(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<LandingEditorResult> {
  const result = await adminRequestJson<unknown>(method, path, body);
  if (!result.ok) return landingEditorError(result.status, result.body);
  const document = parseLandingEditorDocument(result.data);
  if (!document) return { ok: false, message: "Landing content could not be read." };
  return { ok: true, document };
}

export function loadLandingEditorDocument(): Promise<LandingEditorResult> {
  return readResponse("GET", PAGE);
}

export function saveLandingEditorDraft(input: {
  expectedGeneration: number;
  content: AgedVetLandingContent;
}): Promise<LandingEditorResult> {
  return readResponse("PUT", `${PAGE}/draft`, input);
}

export function publishLandingEditorDraft(input: { expectedGeneration: number; note: string }): Promise<LandingEditorResult> {
  return readResponse("POST", `${PAGE}/publish`, input);
}

export function rollbackLandingEditorRevision(input: {
  expectedGeneration: number;
  revision: number;
}): Promise<LandingEditorResult> {
  return readResponse("POST", `${PAGE}/rollback`, input);
}
