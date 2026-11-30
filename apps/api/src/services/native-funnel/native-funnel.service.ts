/**
 * Persistent native funnel drafts (native_funnel_v1).
 *
 * This is the write side B03's duplication planner deliberately stopped short
 * of. It creates, duplicates, renames, edits, publishes, restores, and archives
 * SA360-hosted funnel drafts.
 *
 * What it never does:
 * - call LeadCapture or any external provider
 * - write scheduling URLs or CTA labels (lal_funnel_operator_settings_v1 owns
 *   those, keyed by the same sourceFunnelId)
 * - read or write B02's landing_content_v1 AdminRuntimeSetting document
 * - copy prospects, analytics, delivery receipts, routing associations, or
 *   credentials onto a duplicate
 * - turn lead delivery on; `leadDeliveryEnabled` has no write path and the
 *   database CHECK keeps it false
 *
 * Both flags default off. `SA360_NATIVE_FUNNEL_DRAFTS_ENABLED` gates operator
 * writes; `SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED` separately gates the
 * public read. Neither is enabled by this change.
 */

import {
  NATIVE_FUNNEL_REVISION_VIEW_LIMIT,
  cloneNativeFunnelContent,
  nativeFunnelAttribution,
  nativeFunnelContentEquals,
  nativeFunnelDraftsEnabled,
  nativeFunnelPubliclyAccessible,
  nativeFunnelPublicRenderingEnabled,
  nativeFunnelPublicRoute,
  nativeFunnelSchedulingAssociation,
  nativeFunnelTemplate,
  normalizeNativeFunnelSlug,
  planNativeFunnelDuplicate,
  slugMessage,
  suggestDuplicateSlug,
  validateNativeFunnelContent,
  validateNativeFunnelName,
  validateNativeFunnelNote,
  type NativeFunnelContent,
  type NativeFunnelContentIssue,
  type NativeFunnelLifecycle,
  type NativeFunnelRevisionSummary,
  type NativeFunnelTemplateKey,
  type NativeFunnelView,
} from "@sa360/shared";

import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "../../lib/db.js";
import {
  findNativeFunnelBySlug,
  findNativeFunnelBySourceFunnelId,
  findNativeFunnelRevision,
  insertNativeFunnel,
  isUniqueViolation,
  listNativeFunnelRevisions,
  listNativeFunnelSlugs,
  listNativeFunnels,
  nextNativeFunnelRevisionNumber,
  updateNativeFunnelIfRevision,
  type NativeFunnelRow,
} from "../../repositories/native-funnel.repository.js";

export type NativeFunnelFailureCode =
  | "not_found"
  | "invalid_content"
  | "invalid_name"
  | "invalid_note"
  | "invalid_slug"
  | "invalid_template"
  | "slug_taken"
  | "revision_mismatch"
  | "archived"
  | "nothing_to_publish"
  | "unknown_revision"
  | "stored_content_invalid"
  | "persistence_unavailable";

export type NativeFunnelFailure = {
  ok: false;
  status: 400 | 404 | 409 | 500 | 503;
  code: NativeFunnelFailureCode;
  message: string;
  issues?: NativeFunnelContentIssue[];
  /** Current stored revision, so the editor can reload without a second call. */
  revision?: number;
};

export type NativeFunnelResult = { ok: true; funnel: NativeFunnelView } | NativeFunnelFailure;

export type NativeFunnelListResult =
  | { ok: true; funnels: NativeFunnelView[] }
  | NativeFunnelFailure;

export type PublicNativeFunnel = {
  slug: string;
  publicRoute: string;
  name: string;
  templateKey: NativeFunnelTemplateKey;
  publishedRevisionNumber: number;
  publishedAt: string;
  content: NativeFunnelContent;
  leadDeliveryEnabled: false;
  attribution: ReturnType<typeof nativeFunnelAttribution>;
};

export type PublicNativeFunnelResult =
  | { ok: true; funnel: PublicNativeFunnel }
  | NativeFunnelFailure;

export function isNativeFunnelDraftsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return nativeFunnelDraftsEnabled(env.SA360_NATIVE_FUNNEL_DRAFTS_ENABLED);
}

export function isNativeFunnelPublicRenderingEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return nativeFunnelPublicRenderingEnabled(
    env.SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED
  );
}

function failure(
  status: NativeFunnelFailure["status"],
  code: NativeFunnelFailureCode,
  message: string,
  extra: { issues?: NativeFunnelContentIssue[]; revision?: number } = {}
): NativeFunnelFailure {
  return { ok: false, status, code, message, ...extra };
}

const CONFLICT_MESSAGE = "This funnel changed elsewhere. Reload the latest draft and try again.";

function storedContent(
  value: Prisma.JsonValue
): { ok: true; content: NativeFunnelContent } | NativeFunnelFailure {
  const validated = validateNativeFunnelContent(value);
  if (!validated.ok) {
    return failure(
      500,
      "stored_content_invalid",
      "Stored funnel content could not be read. It was left unchanged."
    );
  }
  return validated;
}

async function project(
  row: NativeFunnelRow,
  db: PrismaClient
): Promise<NativeFunnelResult> {
  // The database CHECK keeps this false. Fail closed rather than project a row
  // that somehow claims delivery is on.
  if (row.leadDeliveryEnabled) {
    return failure(
      500,
      "stored_content_invalid",
      "This funnel's stored delivery state is not valid. It was left unchanged."
    );
  }

  const draft = storedContent(row.draftContent);
  if (!draft.ok) return draft;

  const revisionRows = await listNativeFunnelRevisions(
    { nativeFunnelId: row.id, limit: NATIVE_FUNNEL_REVISION_VIEW_LIMIT },
    db
  );
  const revisions: NativeFunnelRevisionSummary[] = revisionRows.map((revision) => ({
    revisionNumber: revision.revisionNumber,
    kind: revision.kind as NativeFunnelRevisionSummary["kind"],
    note: revision.note,
    actor: revision.actor,
    createdAt: revision.createdAt.toISOString(),
    restoredFrom: revision.restoredFrom,
  }));

  let published: NativeFunnelContent | null = null;
  if (row.publishedRevisionNumber !== null) {
    const publishedRow = await findNativeFunnelRevision(
      { nativeFunnelId: row.id, revisionNumber: row.publishedRevisionNumber },
      db
    );
    if (publishedRow) {
      const parsed = storedContent(publishedRow.content);
      if (!parsed.ok) return parsed;
      published = parsed.content;
    }
  }

  const template = nativeFunnelTemplate(row.templateKey);
  if (!template) {
    return failure(
      500,
      "stored_content_invalid",
      "Stored funnel content could not be read. It was left unchanged."
    );
  }

  return {
    ok: true,
    funnel: {
      contractVersion: "native_funnel_v1",
      sourceFunnelId: row.sourceFunnelId,
      nativeFunnelId: row.id,
      name: row.name,
      slug: row.slug,
      publicRoute: nativeFunnelPublicRoute(row.slug),
      templateKey: template,
      lifecycle: row.lifecycle as NativeFunnelLifecycle,
      revision: row.revision,
      draft: draft.content,
      draftUpdatedAt: row.draftUpdatedAt?.toISOString() ?? null,
      publishedRevisionNumber: row.publishedRevisionNumber,
      published,
      publishedAt: row.publishedAt?.toISOString() ?? null,
      revisions,
      leadDeliveryEnabled: false,
      publiclyAccessible: nativeFunnelPubliclyAccessible({
        lifecycle: row.lifecycle as NativeFunnelLifecycle,
        publishedRevisionNumber: row.publishedRevisionNumber,
      }),
      duplicatedFromSourceFunnelId: row.duplicatedFromSourceFunnelId,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      scheduling: nativeFunnelSchedulingAssociation({
        sourceFunnelId: row.sourceFunnelId,
        storeAvailable: false,
      }),
      attribution: nativeFunnelAttribution({
        sourceFunnelId: row.sourceFunnelId,
        slug: row.slug,
      }),
    },
  };
}

async function loadRow(
  sourceFunnelId: string,
  db: PrismaClient
): Promise<{ ok: true; row: NativeFunnelRow } | NativeFunnelFailure> {
  const row = await findNativeFunnelBySourceFunnelId(sourceFunnelId.trim(), db);
  if (!row) return failure(404, "not_found", "That native funnel does not exist.");
  return { ok: true, row };
}

function requireEditable(row: NativeFunnelRow): NativeFunnelFailure | null {
  if (row.lifecycle === "archived") {
    return failure(409, "archived", "This funnel is archived. Restore it before editing.", {
      revision: row.revision,
    });
  }
  return null;
}

function conflict(row: NativeFunnelRow): NativeFunnelFailure {
  return failure(409, "revision_mismatch", CONFLICT_MESSAGE, { revision: row.revision });
}

export async function readNativeFunnel(
  sourceFunnelId: string,
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  return project(loaded.row, db);
}

export async function listNativeFunnelDrafts(
  input: { includeArchived?: boolean; limit?: number } = {},
  db: PrismaClient = prisma
): Promise<NativeFunnelListResult> {
  const rows = await listNativeFunnels(
    { includeArchived: input.includeArchived === true, limit: Math.min(input.limit ?? 50, 100) },
    db
  );
  const funnels: NativeFunnelView[] = [];
  for (const row of rows) {
    const projected = await project(row, db);
    if (!projected.ok) return projected;
    funnels.push(projected.funnel);
  }
  return { ok: true, funnels };
}

export async function createNativeFunnel(
  input: { name: unknown; slug: unknown; templateKey: unknown; actor: string },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const name = validateNativeFunnelName(input.name);
  if (!name.ok) {
    return failure(400, "invalid_name", "Enter a plain-text funnel name.", { issues: name.issues });
  }
  const slug = normalizeNativeFunnelSlug(typeof input.slug === "string" ? input.slug : "");
  if (!slug.ok) {
    return failure(400, "invalid_slug", slugMessage(slug.reason));
  }
  const template = nativeFunnelTemplate(typeof input.templateKey === "string" ? input.templateKey : "");
  if (!template) {
    return failure(400, "invalid_template", "Choose one of the native funnel templates.");
  }
  const content = validateNativeFunnelContent({
    headline: name.name,
    subheadline: "",
    bodyCopy: [],
    ctaLabel: "Get started",
  });
  if (!content.ok) {
    return failure(400, "invalid_content", "Fix the funnel copy before saving.", {
      issues: content.issues,
    });
  }

  try {
    const row = await insertNativeFunnel(
      {
        slug: slug.slug,
        name: name.name,
        templateKey: template,
        content: content.content,
        actor: input.actor,
        action: "create",
        duplicatedFromSourceFunnelId: null,
      },
      db
    );
    return project(row, db);
  } catch (error) {
    if (isUniqueViolation(error, "slug")) {
      return failure(409, "slug_taken", "That public route is already taken. Choose another.");
    }
    throw error;
  }
}

/**
 * Duplicate an existing native funnel.
 *
 * The copy gets a new SourceFunnel identity, a new unique route, its own
 * content, its own scheduling association, and its own attribution identity.
 * It starts unpublished with lead delivery off, and no submissions, analytics,
 * delivery receipts, routing associations, or credentials are carried over —
 * none of those are readable from this path at all.
 */
export async function duplicateNativeFunnel(
  input: {
    sourceFunnelId: string;
    requestedSlug?: unknown;
    requestedName?: unknown;
    actor: string;
  },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const source = loaded.row;

  const sourceDraft = storedContent(source.draftContent);
  if (!sourceDraft.ok) return sourceDraft;
  const template = nativeFunnelTemplate(source.templateKey);
  if (!template) {
    return failure(500, "stored_content_invalid", "Stored funnel content could not be read.");
  }

  let requestedSlug = typeof input.requestedSlug === "string" ? input.requestedSlug.trim() : "";
  if (!requestedSlug) {
    const taken = (await listNativeFunnelSlugs(db)).map((row) => row.slug);
    const suggestion = suggestDuplicateSlug(source.slug, taken);
    if (!suggestion) {
      return failure(400, "invalid_slug", "Enter a route slug for the duplicate.");
    }
    requestedSlug = suggestion;
  }

  const planned = planNativeFunnelDuplicate({
    source: {
      name: source.name,
      slug: source.slug,
      templateKey: template,
      draft: sourceDraft.content,
    },
    requestedSlug,
    requestedName: typeof input.requestedName === "string" ? input.requestedName : null,
  });
  if (!planned.ok) {
    const slugIssue = planned.issues.some((issue) => issue.path === "slug");
    return failure(
      400,
      slugIssue ? "invalid_slug" : "invalid_content",
      slugIssue ? planned.issues[0]?.message ?? "Choose a different route." : "Fix the funnel copy first.",
      { issues: planned.issues }
    );
  }

  try {
    const row = await insertNativeFunnel(
      {
        slug: planned.draft.slug,
        name: planned.draft.name,
        templateKey: planned.draft.templateKey,
        content: planned.draft.content,
        actor: input.actor,
        action: "duplicate",
        duplicatedFromSourceFunnelId: source.sourceFunnelId,
      },
      db
    );
    return project(row, db);
  } catch (error) {
    if (isUniqueViolation(error, "slug")) {
      return failure(409, "slug_taken", "That public route is already taken. Choose another.");
    }
    throw error;
  }
}

export async function renameNativeFunnel(
  input: { sourceFunnelId: string; expectedRevision: number; name: unknown; actor: string },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const blocked = requireEditable(row);
  if (blocked) return blocked;
  if (row.revision !== input.expectedRevision) return conflict(row);

  const name = validateNativeFunnelName(input.name);
  if (!name.ok) {
    return failure(400, "invalid_name", "Enter a plain-text funnel name.", { issues: name.issues });
  }
  if (name.name === row.name) return project(row, db);

  const updated = await updateNativeFunnelIfRevision(
    {
      nativeFunnelId: row.id,
      expectedRevision: input.expectedRevision,
      update: { name: name.name },
      revisionInsert: null,
      audit: {
        action: "rename",
        actor: input.actor,
        beforeJson: { name: row.name },
        afterJson: { name: name.name },
      },
    },
    db
  );
  if (!updated) return conflict(row);
  return project(updated, db);
}

export async function saveNativeFunnelDraft(
  input: {
    sourceFunnelId: string;
    expectedRevision: number;
    content: unknown;
    note?: unknown;
    actor: string;
  },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const blocked = requireEditable(row);
  if (blocked) return blocked;
  if (row.revision !== input.expectedRevision) return conflict(row);

  const content = validateNativeFunnelContent(input.content);
  if (!content.ok) {
    return failure(400, "invalid_content", "Fix the funnel copy before saving.", {
      issues: content.issues,
    });
  }
  const note = validateNativeFunnelNote(input.note);
  if (!note.ok) {
    return failure(400, "invalid_note", "The note must be plain text.", { issues: note.issues });
  }

  const current = storedContent(row.draftContent);
  if (!current.ok) return current;
  if (nativeFunnelContentEquals(current.content, content.content)) return project(row, db);

  const revisionNumber = await nextNativeFunnelRevisionNumber(row.id, db);
  const updated = await updateNativeFunnelIfRevision(
    {
      nativeFunnelId: row.id,
      expectedRevision: input.expectedRevision,
      update: { draftContent: content.content, draftUpdatedAt: new Date() },
      revisionInsert: {
        revisionNumber,
        kind: "draft_save",
        content: content.content,
        note: note.note,
        restoredFrom: null,
      },
      audit: {
        action: "save_draft",
        actor: input.actor,
        beforeJson: { revisionNumber: revisionNumber - 1 },
        afterJson: { revisionNumber },
      },
    },
    db
  );
  if (!updated) return conflict(row);
  return project(updated, db);
}

/**
 * Publish the current draft as an immutable revision.
 * The public route serves that revision, never `draftContent`, so a later
 * draft edit cannot change what a published page shows.
 */
export async function publishNativeFunnel(
  input: { sourceFunnelId: string; expectedRevision: number; note?: unknown; actor: string },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const blocked = requireEditable(row);
  if (blocked) return blocked;
  if (row.revision !== input.expectedRevision) return conflict(row);

  const note = validateNativeFunnelNote(input.note);
  if (!note.ok) {
    return failure(400, "invalid_note", "The note must be plain text.", { issues: note.issues });
  }
  const draft = storedContent(row.draftContent);
  if (!draft.ok) return draft;

  if (row.publishedRevisionNumber !== null) {
    const publishedRow = await findNativeFunnelRevision(
      { nativeFunnelId: row.id, revisionNumber: row.publishedRevisionNumber },
      db
    );
    if (publishedRow) {
      const parsed = storedContent(publishedRow.content);
      if (parsed.ok && nativeFunnelContentEquals(parsed.content, draft.content)) {
        return project(row, db);
      }
    }
  }

  const revisionNumber = await nextNativeFunnelRevisionNumber(row.id, db);
  const publishedAt = new Date();
  const updated = await updateNativeFunnelIfRevision(
    {
      nativeFunnelId: row.id,
      expectedRevision: input.expectedRevision,
      update: {
        lifecycle: "published",
        publishedRevisionNumber: revisionNumber,
        publishedAt,
      },
      revisionInsert: {
        revisionNumber,
        kind: "publish",
        content: cloneNativeFunnelContent(draft.content),
        note: note.note,
        restoredFrom: null,
      },
      audit: {
        action: "publish",
        actor: input.actor,
        beforeJson: {
          lifecycle: row.lifecycle,
          publishedRevisionNumber: row.publishedRevisionNumber,
        },
        afterJson: { lifecycle: "published", publishedRevisionNumber: revisionNumber },
      },
    },
    db
  );
  if (!updated) return conflict(row);
  return project(updated, db);
}

/**
 * Restore a prior content revision into the draft.
 * The restore appends a new revision; the revision it came from is not
 * rewritten, and publishing stays a separate explicit step.
 */
export async function restoreNativeFunnelRevision(
  input: {
    sourceFunnelId: string;
    expectedRevision: number;
    revisionNumber: number;
    note?: unknown;
    actor: string;
  },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const blocked = requireEditable(row);
  if (blocked) return blocked;
  if (row.revision !== input.expectedRevision) return conflict(row);

  if (!Number.isInteger(input.revisionNumber) || input.revisionNumber < 1) {
    return failure(400, "unknown_revision", "Choose a saved revision.");
  }
  const note = validateNativeFunnelNote(input.note);
  if (!note.ok) {
    return failure(400, "invalid_note", "The note must be plain text.", { issues: note.issues });
  }

  const target = await findNativeFunnelRevision(
    { nativeFunnelId: row.id, revisionNumber: input.revisionNumber },
    db
  );
  if (!target) {
    return failure(400, "unknown_revision", "That revision is not in this funnel's history.");
  }
  const restored = storedContent(target.content);
  if (!restored.ok) return restored;

  const revisionNumber = await nextNativeFunnelRevisionNumber(row.id, db);
  const updated = await updateNativeFunnelIfRevision(
    {
      nativeFunnelId: row.id,
      expectedRevision: input.expectedRevision,
      update: {
        draftContent: cloneNativeFunnelContent(restored.content),
        draftUpdatedAt: new Date(),
      },
      revisionInsert: {
        revisionNumber,
        kind: "restore",
        content: cloneNativeFunnelContent(restored.content),
        note: note.note,
        restoredFrom: target.revisionNumber,
      },
      audit: {
        action: "restore_revision",
        actor: input.actor,
        beforeJson: { revisionNumber: revisionNumber - 1 },
        afterJson: { revisionNumber, restoredFrom: target.revisionNumber },
      },
    },
    db
  );
  if (!updated) return conflict(row);
  return project(updated, db);
}

/**
 * Archive a funnel. An archived funnel is not publicly accessible even when it
 * holds a published revision, and it cannot be edited until it is restored.
 */
export async function archiveNativeFunnel(
  input: { sourceFunnelId: string; expectedRevision: number; actor: string },
  db: PrismaClient = prisma
): Promise<NativeFunnelResult> {
  const loaded = await loadRow(input.sourceFunnelId, db);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (row.lifecycle === "archived") return project(row, db);
  if (row.revision !== input.expectedRevision) return conflict(row);

  const updated = await updateNativeFunnelIfRevision(
    {
      nativeFunnelId: row.id,
      expectedRevision: input.expectedRevision,
      update: { lifecycle: "archived", archivedAt: new Date() },
      revisionInsert: null,
      audit: {
        action: "archive",
        actor: input.actor,
        beforeJson: { lifecycle: row.lifecycle },
        afterJson: { lifecycle: "archived" },
      },
    },
    db
  );
  if (!updated) return conflict(row);
  return project(updated, db);
}

/**
 * Public read for `/f/{slug}`.
 * Serves the immutable published revision only. A draft or archived funnel is
 * a 404, so route knowledge alone never exposes unpublished copy.
 */
export async function readPublishedNativeFunnel(
  slug: string,
  db: PrismaClient = prisma
): Promise<PublicNativeFunnelResult> {
  const normalized = normalizeNativeFunnelSlug(slug);
  if (!normalized.ok) return failure(404, "not_found", "Not found.");

  const row = await findNativeFunnelBySlug(normalized.slug, db);
  if (!row) return failure(404, "not_found", "Not found.");
  if (row.leadDeliveryEnabled) return failure(404, "not_found", "Not found.");
  if (
    !nativeFunnelPubliclyAccessible({
      lifecycle: row.lifecycle as NativeFunnelLifecycle,
      publishedRevisionNumber: row.publishedRevisionNumber,
    }) ||
    row.publishedAt === null
  ) {
    return failure(404, "not_found", "Not found.");
  }

  const publishedRow = await findNativeFunnelRevision(
    { nativeFunnelId: row.id, revisionNumber: row.publishedRevisionNumber as number },
    db
  );
  if (!publishedRow) return failure(404, "not_found", "Not found.");
  const content = storedContent(publishedRow.content);
  if (!content.ok) return content;
  const template = nativeFunnelTemplate(row.templateKey);
  if (!template) return failure(500, "stored_content_invalid", "Not available.");

  return {
    ok: true,
    funnel: {
      slug: row.slug,
      publicRoute: nativeFunnelPublicRoute(row.slug),
      name: row.name,
      templateKey: template,
      publishedRevisionNumber: row.publishedRevisionNumber as number,
      publishedAt: row.publishedAt.toISOString(),
      content: content.content,
      leadDeliveryEnabled: false,
      attribution: nativeFunnelAttribution({
        sourceFunnelId: row.sourceFunnelId,
        slug: row.slug,
      }),
    },
  };
}
