/**
 * Data access for SA360-hosted funnel drafts (native_funnel_v1).
 *
 * Writes go through `prisma` from lib/db.ts (root rule 10). Every mutating
 * helper takes the revision the caller read, so a stale write updates no row
 * and the service turns that into a 409 rather than overwriting a newer edit.
 */

import { Prisma, type PrismaClient } from "@prisma/client";

import { prisma } from "../lib/db.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Unique-constraint violation, used to turn a route collision into a 409. */
export const PRISMA_UNIQUE_VIOLATION = "P2002";

export type NativeFunnelRow = {
  id: string;
  sourceFunnelId: string;
  slug: string;
  name: string;
  templateKey: string;
  lifecycle: "draft" | "published" | "archived";
  revision: number;
  draftContent: Prisma.JsonValue;
  draftUpdatedAt: Date | null;
  publishedRevisionNumber: number | null;
  publishedAt: Date | null;
  leadDeliveryEnabled: boolean;
  duplicatedFromSourceFunnelId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NativeFunnelRevisionRow = {
  nativeFunnelId: string;
  revisionNumber: number;
  kind: string;
  content: Prisma.JsonValue;
  note: string | null;
  actor: string;
  restoredFrom: number | null;
  createdAt: Date;
};

export function isUniqueViolation(error: unknown, target?: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== PRISMA_UNIQUE_VIOLATION) return false;
  if (!target) return true;
  const fields = error.meta?.target;
  const list = Array.isArray(fields) ? fields.map(String) : [String(fields ?? "")];
  return list.some((field) => field.includes(target));
}

export function findNativeFunnelBySourceFunnelId(
  sourceFunnelId: string,
  db: Db = prisma
): Promise<NativeFunnelRow | null> {
  return db.nativeFunnel.findUnique({ where: { sourceFunnelId } }) as Promise<NativeFunnelRow | null>;
}

export function findNativeFunnelBySlug(slug: string, db: Db = prisma): Promise<NativeFunnelRow | null> {
  return db.nativeFunnel.findUnique({ where: { slug } }) as Promise<NativeFunnelRow | null>;
}

export function listNativeFunnels(
  input: { includeArchived: boolean; limit: number },
  db: Db = prisma
): Promise<NativeFunnelRow[]> {
  return db.nativeFunnel.findMany({
    where: input.includeArchived ? {} : { lifecycle: { not: "archived" } },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: input.limit,
  }) as Promise<NativeFunnelRow[]>;
}

export function listNativeFunnelSlugs(db: Db = prisma): Promise<{ slug: string }[]> {
  return db.nativeFunnel.findMany({ select: { slug: true } });
}

export function listNativeFunnelRevisions(
  input: { nativeFunnelId: string; limit: number },
  db: Db = prisma
): Promise<NativeFunnelRevisionRow[]> {
  return db.nativeFunnelRevision.findMany({
    where: { nativeFunnelId: input.nativeFunnelId },
    orderBy: { revisionNumber: "desc" },
    take: input.limit,
  }) as Promise<NativeFunnelRevisionRow[]>;
}

export function findNativeFunnelRevision(
  input: { nativeFunnelId: string; revisionNumber: number },
  db: Db = prisma
): Promise<NativeFunnelRevisionRow | null> {
  return db.nativeFunnelRevision.findUnique({
    where: {
      nativeFunnelId_revisionNumber: {
        nativeFunnelId: input.nativeFunnelId,
        revisionNumber: input.revisionNumber,
      },
    },
  }) as Promise<NativeFunnelRevisionRow | null>;
}

export async function nextNativeFunnelRevisionNumber(
  nativeFunnelId: string,
  db: Db = prisma
): Promise<number> {
  const latest = await db.nativeFunnelRevision.findFirst({
    where: { nativeFunnelId },
    orderBy: { revisionNumber: "desc" },
    select: { revisionNumber: true },
  });
  return (latest?.revisionNumber ?? 0) + 1;
}

/**
 * Register the SourceFunnel identity plus its native row, first revision, and
 * audit row in one transaction. `providerFunnelId` and `parentUrlKey` stay null:
 * SA360 is the provider, so no external identity is invented, and no public
 * host is chosen here.
 */
export async function insertNativeFunnel(
  input: {
    slug: string;
    name: string;
    templateKey: string;
    content: Prisma.InputJsonValue;
    actor: string;
    action: "create" | "duplicate";
    duplicatedFromSourceFunnelId: string | null;
  },
  db: PrismaClient = prisma
): Promise<NativeFunnelRow> {
  return db.$transaction(async (tx) => {
    const sourceFunnel = await tx.sourceFunnel.create({
      data: { provider: "sa360_hosted" },
      select: { id: true },
    });
    const created = (await tx.nativeFunnel.create({
      data: {
        sourceFunnelId: sourceFunnel.id,
        slug: input.slug,
        name: input.name,
        templateKey: input.templateKey,
        draftContent: input.content,
        draftUpdatedAt: new Date(),
        duplicatedFromSourceFunnelId: input.duplicatedFromSourceFunnelId,
      },
    })) as NativeFunnelRow;
    await tx.nativeFunnelRevision.create({
      data: {
        nativeFunnelId: created.id,
        revisionNumber: 1,
        kind: "draft_save",
        content: input.content,
        note: null,
        actor: input.actor,
      },
    });
    await tx.nativeFunnelAudit.create({
      data: {
        sourceFunnelId: created.sourceFunnelId,
        nativeFunnelId: created.id,
        action: input.action,
        actor: input.actor,
        revision: created.revision,
        beforeJson: {},
        afterJson: {
          slug: created.slug,
          name: created.name,
          templateKey: created.templateKey,
          lifecycle: created.lifecycle,
          duplicatedFromSourceFunnelId: created.duplicatedFromSourceFunnelId,
        },
      },
    });
    return created;
  });
}

export type NativeFunnelUpdate = {
  name?: string;
  draftContent?: Prisma.InputJsonValue;
  draftUpdatedAt?: Date;
  lifecycle?: "draft" | "published" | "archived";
  publishedRevisionNumber?: number | null;
  publishedAt?: Date | null;
  archivedAt?: Date | null;
};

export type NativeFunnelRevisionInsert = {
  revisionNumber: number;
  kind: "draft_save" | "publish" | "restore";
  content: Prisma.InputJsonValue;
  note: string | null;
  restoredFrom: number | null;
};

/**
 * Apply one operator write under optimistic concurrency.
 * Returns null when the stored revision no longer matches, in which case
 * nothing was written and no audit row was appended.
 */
export async function updateNativeFunnelIfRevision(
  input: {
    nativeFunnelId: string;
    expectedRevision: number;
    update: NativeFunnelUpdate;
    revisionInsert: NativeFunnelRevisionInsert | null;
    audit: {
      action: string;
      actor: string;
      beforeJson: Prisma.InputJsonValue;
      afterJson: Prisma.InputJsonValue;
    };
  },
  db: PrismaClient = prisma
): Promise<NativeFunnelRow | null> {
  return db.$transaction(async (tx) => {
    const applied = await tx.nativeFunnel.updateMany({
      where: { id: input.nativeFunnelId, revision: input.expectedRevision },
      data: { ...input.update, revision: input.expectedRevision + 1 },
    });
    if (applied.count === 0) return null;
    if (input.revisionInsert) {
      await tx.nativeFunnelRevision.create({
        data: {
          nativeFunnelId: input.nativeFunnelId,
          revisionNumber: input.revisionInsert.revisionNumber,
          kind: input.revisionInsert.kind,
          content: input.revisionInsert.content,
          note: input.revisionInsert.note,
          actor: input.audit.actor,
          restoredFrom: input.revisionInsert.restoredFrom,
        },
      });
    }
    const row = (await tx.nativeFunnel.findUnique({
      where: { id: input.nativeFunnelId },
    })) as NativeFunnelRow;
    await tx.nativeFunnelAudit.create({
      data: {
        sourceFunnelId: row.sourceFunnelId,
        nativeFunnelId: row.id,
        action: input.audit.action,
        actor: input.audit.actor,
        revision: row.revision,
        beforeJson: input.audit.beforeJson,
        afterJson: input.audit.afterJson,
      },
    });
    return row;
  });
}

export function countNativeFunnelAudits(
  nativeFunnelId: string,
  db: Db = prisma
): Promise<number> {
  return db.nativeFunnelAudit.count({ where: { nativeFunnelId } });
}
