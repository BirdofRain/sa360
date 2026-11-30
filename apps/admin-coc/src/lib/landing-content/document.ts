import {
  AGED_VET_LANDING_PAGE_KEY,
  LANDING_CONTENT_CONTRACT_VERSION,
  validateAgedVetLandingContent,
  type AgedVetLandingContent,
  type LandingContentIssue,
  type LandingContentRevision,
} from "@sa360/shared";

export type LandingEditorDocument = {
  contractVersion: typeof LANDING_CONTENT_CONTRACT_VERSION;
  pageKey: typeof AGED_VET_LANDING_PAGE_KEY;
  generation: number;
  draft: AgedVetLandingContent;
  draftUpdatedAt: string | null;
  publishedRevision: number | null;
  published: AgedVetLandingContent | null;
  revisions: LandingContentRevision[];
};

export type LandingEditorFailure = {
  ok: false;
  message: string;
  issues?: LandingContentIssue[];
  conflict?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseLandingEditorDocument(value: unknown): LandingEditorDocument | null {
  if (!isRecord(value) || value.ok !== true) return null;
  if (value.contractVersion !== LANDING_CONTENT_CONTRACT_VERSION) return null;
  if (value.pageKey !== AGED_VET_LANDING_PAGE_KEY) return null;
  if (typeof value.generation !== "number" || !Number.isInteger(value.generation) || value.generation < 0) return null;
  const draft = validateAgedVetLandingContent(value.draft);
  if (!draft.ok) return null;
  const published = value.published == null ? null : validateAgedVetLandingContent(value.published);
  if (published && !published.ok) return null;
  if (!Array.isArray(value.revisions)) return null;
  const revisions: LandingContentRevision[] = [];
  for (const item of value.revisions) {
    if (!isRecord(item)) return null;
    const content = validateAgedVetLandingContent(item.content);
    if (!content.ok) return null;
    if (typeof item.revision !== "number" || !Number.isInteger(item.revision)) return null;
    if (typeof item.publishedAt !== "string" || typeof item.note !== "string") return null;
    if (item.source !== "publish" && item.source !== "rollback") return null;
    if (item.publishedBy !== "admin-session") return null;
    if (item.rolledBackFrom !== null && typeof item.rolledBackFrom !== "number") return null;
    revisions.push({
      revision: item.revision,
      publishedAt: item.publishedAt,
      publishedBy: "admin-session",
      note: item.note,
      source: item.source,
      rolledBackFrom: item.rolledBackFrom,
      content: content.content,
    });
  }
  return {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: value.generation,
    draft: draft.content,
    draftUpdatedAt: typeof value.draftUpdatedAt === "string" ? value.draftUpdatedAt : null,
    publishedRevision: typeof value.publishedRevision === "number" ? value.publishedRevision : null,
    published: published && published.ok ? published.content : null,
    revisions,
  };
}

export function landingEditorError(status: number, body: string): LandingEditorFailure {
  let message = "Landing content could not be saved.";
  let issues: LandingContentIssue[] | undefined;
  let conflict = false;
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown; issues?: unknown };
    if (parsed.error === "conflict") conflict = true;
    if (typeof parsed.message === "string" && parsed.message.length > 0 && parsed.message.length <= 200) {
      message = parsed.message;
    }
    if (Array.isArray(parsed.issues)) {
      issues = parsed.issues.flatMap((issue) => {
        if (!issue || typeof issue !== "object") return [];
        const record = issue as { path?: unknown; message?: unknown };
        if (typeof record.path !== "string" || typeof record.message !== "string") return [];
        if (record.path.length > 80 || record.message.length > 160) return [];
        return [{ path: record.path, message: record.message }];
      });
    }
  } catch {
    if (status === 0 && body.startsWith("Admin API is not configured")) {
      message = "The admin API is not configured for this website, so landing copy cannot be stored yet.";
    }
  }
  return { ok: false, message, ...(issues && issues.length > 0 ? { issues } : {}), ...(conflict ? { conflict } : {}) };
}
