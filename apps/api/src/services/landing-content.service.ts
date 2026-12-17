/**
 * Draft, publish, and rollback for the Aged Vet Leads landing page.
 *
 * The document lives in one AdminRuntimeSetting JSON row so publishing does
 * not need a schema migration. The row is not a runtime mode switch and its
 * key is not part of RUNTIME_SETTING_KEYS. Funnel settings and scheduling
 * URLs stay out of this document (B01).
 *
 * The public page does not read this service unless the website process sets
 * SA360_LANDING_CONTENT_PUBLISHED_ENABLED=true. Saving here does not change
 * /get-started by itself.
 */

import {
  AGED_VET_LANDING_DEFAULTS,
  AGED_VET_LANDING_PAGE_KEY,
  LANDING_CONTENT_CONTRACT_VERSION,
  LANDING_CONTENT_REVISION_CAP,
  cloneAgedVetLandingContent,
  landingContentEquals,
  validateAgedVetLandingContent,
  validateLandingNote,
  type AgedVetLandingContent,
  type LandingContentIssue,
  type LandingContentRevision,
} from "@sa360/shared";

import type { Prisma } from "@prisma/client";

import { currentRuntimeEnvironment } from "../lib/admin-runtime-settings-keys.js";
import {
  findRuntimeSettingExact,
  replaceRuntimeSettingIfGeneration,
  type RuntimeSettingLocator,
} from "../repositories/admin-runtime-setting.repository.js";

export const LANDING_CONTENT_SETTING_KEY = "marketing.landing_page.aged_vet_leads";
export const LANDING_CONTENT_ACTOR = "admin-session";

const LOCATOR_CLIENT = "landing-content";
const LOCATOR_SUBACCOUNT = "aged-vet-leads";

export type LandingContentFailure = {
  ok: false;
  status: 400 | 409 | 500 | 503;
  code: "invalid_content" | "invalid_note" | "conflict" | "unknown_revision" | "stored_document_invalid" | "persistence_unavailable";
  message: string;
  issues?: LandingContentIssue[];
  generation?: number;
};

export type LandingContentView = {
  contractVersion: typeof LANDING_CONTENT_CONTRACT_VERSION;
  pageKey: typeof AGED_VET_LANDING_PAGE_KEY;
  generation: number;
  draft: AgedVetLandingContent;
  draftUpdatedAt: string | null;
  publishedRevision: number | null;
  published: AgedVetLandingContent | null;
  revisions: LandingContentRevision[];
};

type StoredDocument = {
  contractVersion: typeof LANDING_CONTENT_CONTRACT_VERSION;
  pageKey: typeof AGED_VET_LANDING_PAGE_KEY;
  generation: number;
  draft: AgedVetLandingContent;
  draftUpdatedAt: string | null;
  publishedRevision: number | null;
  revisions: LandingContentRevision[];
};

type ReadyDocument = {
  document: StoredDocument | null;
  updatedAt: Date | null;
};

function locator(): RuntimeSettingLocator {
  return {
    key: LANDING_CONTENT_SETTING_KEY,
    scope: "GLOBAL",
    environment: currentRuntimeEnvironment(),
    clientAccountId: LOCATOR_CLIENT,
    subaccountIdGhl: LOCATOR_SUBACCOUNT,
  };
}

function emptyView(): LandingContentView {
  return {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: 0,
    draft: cloneAgedVetLandingContent(),
    draftUpdatedAt: null,
    publishedRevision: null,
    published: null,
    revisions: [],
  };
}

function viewFrom(document: StoredDocument): LandingContentView {
  const published =
    document.publishedRevision === null
      ? null
      : document.revisions.find((revision) => revision.revision === document.publishedRevision)?.content ?? null;
  return {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: document.generation,
    draft: document.draft,
    draftUpdatedAt: document.draftUpdatedAt,
    publishedRevision: published ? document.publishedRevision : null,
    published,
    revisions: document.revisions,
  };
}

function isIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function parseRevision(value: unknown): LandingContentRevision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const content = validateAgedVetLandingContent(record.content);
  const note = validateLandingNote(record.note);
  if (!content.ok || !note.ok) return null;
  if (typeof record.revision !== "number" || !Number.isInteger(record.revision) || record.revision < 1) return null;
  if (!isIso(record.publishedAt)) return null;
  if (record.publishedBy !== LANDING_CONTENT_ACTOR) return null;
  if (record.source !== "publish" && record.source !== "rollback") return null;
  if (record.rolledBackFrom !== null && (typeof record.rolledBackFrom !== "number" || !Number.isInteger(record.rolledBackFrom))) {
    return null;
  }
  return {
    revision: record.revision,
    publishedAt: record.publishedAt,
    publishedBy: LANDING_CONTENT_ACTOR,
    note: note.note,
    source: record.source,
    rolledBackFrom: record.rolledBackFrom,
    content: content.content,
  };
}

function parseDocument(value: unknown): StoredDocument | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.contractVersion !== LANDING_CONTENT_CONTRACT_VERSION) return null;
  if (record.pageKey !== AGED_VET_LANDING_PAGE_KEY) return null;
  if (typeof record.generation !== "number" || !Number.isInteger(record.generation) || record.generation < 1) return null;
  const draft = validateAgedVetLandingContent(record.draft);
  if (!draft.ok) return null;
  if (record.draftUpdatedAt !== null && !isIso(record.draftUpdatedAt)) return null;
  if (!Array.isArray(record.revisions) || record.revisions.length > LANDING_CONTENT_REVISION_CAP) return null;
  const revisions: LandingContentRevision[] = [];
  const seen = new Set<number>();
  for (const item of record.revisions) {
    const revision = parseRevision(item);
    if (!revision || seen.has(revision.revision)) return null;
    seen.add(revision.revision);
    revisions.push(revision);
  }
  if (record.publishedRevision !== null) {
    if (typeof record.publishedRevision !== "number" || !seen.has(record.publishedRevision)) return null;
  }
  return {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: record.generation,
    draft: draft.content,
    draftUpdatedAt: record.draftUpdatedAt,
    publishedRevision: record.publishedRevision,
    revisions,
  };
}

async function load(): Promise<ReadyDocument | LandingContentFailure> {
  let row: Awaited<ReturnType<typeof findRuntimeSettingExact>>;
  try {
    row = await findRuntimeSettingExact(locator());
  } catch {
    return {
      ok: false,
      status: 503,
      code: "persistence_unavailable",
      message: "Landing content storage is unavailable.",
    };
  }
  if (!row) return { document: null, updatedAt: null };
  const document = parseDocument(row.value);
  if (!document) {
    return {
      ok: false,
      status: 500,
      code: "stored_document_invalid",
      message: "Stored landing content could not be read. It was left unchanged.",
    };
  }
  return { document, updatedAt: row.updatedAt };
}

function failure(loaded: object): loaded is LandingContentFailure {
  return "ok" in loaded && (loaded as { ok?: unknown }).ok === false;
}

async function persist(document: StoredDocument, expectedGeneration: number, reason: string): Promise<LandingContentView | LandingContentFailure> {
  const written = await replaceRuntimeSettingIfGeneration(
    {
      ...locator(),
      value: document as unknown as Prisma.InputJsonValue,
      description: "Aged Vet Leads landing copy. Not a runtime mode switch.",
      reason,
      isSensitive: false,
      isEditable: true,
      updatedBy: LANDING_CONTENT_ACTOR,
    },
    expectedGeneration
  );
  if (written === "conflict") {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      message: "Someone else saved this page. Reload the latest draft before editing again.",
    };
  }
  if (written === "unavailable") {
    return {
      ok: false,
      status: 503,
      code: "persistence_unavailable",
      message: "Landing content storage is unavailable.",
    };
  }
  return viewFrom(document);
}

function nextRevisionNumber(revisions: LandingContentRevision[]): number {
  return revisions.reduce((max, revision) => Math.max(max, revision.revision), 0) + 1;
}

function appendRevision(revisions: LandingContentRevision[], next: LandingContentRevision): LandingContentRevision[] {
  const combined = [...revisions, next];
  while (combined.length > LANDING_CONTENT_REVISION_CAP) {
    const oldest = combined
      .filter((revision) => revision.revision !== next.revision)
      .sort((left, right) => left.revision - right.revision)[0];
    if (!oldest) break;
    const index = combined.findIndex((revision) => revision.revision === oldest.revision);
    combined.splice(index, 1);
  }
  return combined;
}

export async function readLandingContent(): Promise<LandingContentView | LandingContentFailure> {
  const loaded = await load();
  if (failure(loaded)) return loaded;
  if (!loaded.document) return emptyView();
  return viewFrom(loaded.document);
}

export async function readPublishedLandingContent(): Promise<
  | { ok: true; pageKey: typeof AGED_VET_LANDING_PAGE_KEY; publishedRevision: number | null; content: AgedVetLandingContent | null }
  | LandingContentFailure
> {
  const loaded = await readLandingContent();
  if (failure(loaded)) return loaded;
  return {
    ok: true,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    publishedRevision: loaded.publishedRevision,
    content: loaded.published,
  };
}

export async function saveLandingDraft(input: {
  expectedGeneration: number;
  content: unknown;
}): Promise<LandingContentView | LandingContentFailure> {
  const validated = validateAgedVetLandingContent(input.content);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      code: "invalid_content",
      message: "Fix the landing copy before saving.",
      issues: validated.issues.slice(0, 20),
    };
  }
  const loaded = await load();
  if (failure(loaded)) return loaded;
  const generation = loaded.document?.generation ?? 0;
  if (generation !== input.expectedGeneration) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      message: "Someone else saved this page. Reload the latest draft before editing again.",
      generation,
    };
  }
  if (loaded.document && landingContentEquals(loaded.document.draft, validated.content)) {
    return viewFrom(loaded.document);
  }
  const now = new Date().toISOString();
  const document: StoredDocument = {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: generation + 1,
    draft: validated.content,
    draftUpdatedAt: now,
    publishedRevision: loaded.document?.publishedRevision ?? null,
    revisions: loaded.document?.revisions ?? [],
  };
  return persist(document, generation, "landing content draft");
}

export async function publishLandingContent(input: {
  expectedGeneration: number;
  note: unknown;
}): Promise<LandingContentView | LandingContentFailure> {
  const note = validateLandingNote(input.note);
  if (!note.ok) {
    return { ok: false, status: 400, code: "invalid_note", message: "The publish note must be plain text.", issues: note.issues };
  }
  const loaded = await load();
  if (failure(loaded)) return loaded;
  if (!loaded.document) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      message: "Save a draft before publishing.",
      generation: 0,
    };
  }
  if (loaded.document.generation !== input.expectedGeneration) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      message: "Someone else saved this page. Reload the latest draft before editing again.",
      generation: loaded.document.generation,
    };
  }
  const current = viewFrom(loaded.document);
  if (current.published && landingContentEquals(current.published, loaded.document.draft)) {
    return current;
  }
  const revision = nextRevisionNumber(loaded.document.revisions);
  const next: LandingContentRevision = {
    revision,
    publishedAt: new Date().toISOString(),
    publishedBy: LANDING_CONTENT_ACTOR,
    note: note.note,
    source: "publish",
    rolledBackFrom: null,
    content: cloneAgedVetLandingContent(loaded.document.draft),
  };
  const document: StoredDocument = {
    ...loaded.document,
    generation: loaded.document.generation + 1,
    publishedRevision: revision,
    revisions: appendRevision(loaded.document.revisions, next),
  };
  return persist(document, loaded.document.generation, "landing content publish");
}

export async function rollbackLandingContent(input: {
  expectedGeneration: number;
  revision: number;
  note: unknown;
}): Promise<LandingContentView | LandingContentFailure> {
  const note = validateLandingNote(input.note);
  if (!note.ok) {
    return { ok: false, status: 400, code: "invalid_note", message: "The rollback note must be plain text.", issues: note.issues };
  }
  if (typeof input.revision !== "number" || !Number.isInteger(input.revision) || input.revision < 1) {
    return { ok: false, status: 400, code: "unknown_revision", message: "Choose a saved revision." };
  }
  const loaded = await load();
  if (failure(loaded)) return loaded;
  if (!loaded.document || loaded.document.generation !== input.expectedGeneration) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      message: "Someone else saved this page. Reload the latest draft before editing again.",
      generation: loaded.document?.generation ?? 0,
    };
  }
  const target = loaded.document.revisions.find((revision) => revision.revision === input.revision);
  if (!target) {
    return { ok: false, status: 400, code: "unknown_revision", message: "That revision is not in the history." };
  }
  if (loaded.document.publishedRevision === target.revision) {
    return viewFrom(loaded.document);
  }
  const revision = nextRevisionNumber(loaded.document.revisions);
  const next: LandingContentRevision = {
    revision,
    publishedAt: new Date().toISOString(),
    publishedBy: LANDING_CONTENT_ACTOR,
    note: note.note,
    source: "rollback",
    rolledBackFrom: target.revision,
    content: cloneAgedVetLandingContent(target.content),
  };
  const document: StoredDocument = {
    ...loaded.document,
    generation: loaded.document.generation + 1,
    draft: cloneAgedVetLandingContent(target.content),
    draftUpdatedAt: next.publishedAt,
    publishedRevision: revision,
    revisions: appendRevision(loaded.document.revisions, next),
  };
  return persist(document, loaded.document.generation, "landing content rollback");
}
