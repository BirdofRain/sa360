import type { Prisma, PrismaClient, SourceFunnelOperatorSettings } from "@prisma/client";
import {
  FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
  type FunnelOperatorSettingsAdminDto,
  type FunnelOperatorSettingsPublishedDto,
} from "@sa360/shared";

import { prisma } from "../../lib/db.js";
import { acceptedOnboardingActor } from "../../lib/onboarding-staff-actor.js";
import {
  normalizeFunnelCtaLabel,
  normalizeFunnelSchedulingUrl,
  type FunnelSchedulingUrlPreview,
} from "../../lib/funnel-scheduling-url.js";
import { normalizeLeadCaptureParentUrl } from "./leadcapture-parent-url.js";
import { findSourceFunnelById } from "../../repositories/source-funnel.repository.js";

type SettingsDb = PrismaClient | Prisma.TransactionClient;

export function isFunnelOperatorSettingsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED === "true";
}

export type FunnelOperatorSettingsErrorCode =
  | "source_funnel_not_found"
  | "settings_not_found"
  | "actor_rejected"
  | "revision_mismatch"
  | "no_published_settings"
  | "scheduling_url_required"
  | "scheduling_url_not_https"
  | "scheduling_url_invalid"
  | "scheduling_url_too_long"
  | "cta_label_required"
  | "cta_label_too_long";

export class FunnelOperatorSettingsError extends Error {
  readonly code: FunnelOperatorSettingsErrorCode;

  constructor(code: FunnelOperatorSettingsErrorCode) {
    super(code);
    this.name = "FunnelOperatorSettingsError";
    this.code = code;
  }
}

export function isFunnelOperatorSettingsError(err: unknown): err is FunnelOperatorSettingsError {
  return err instanceof FunnelOperatorSettingsError;
}

function snapshot(row: SourceFunnelOperatorSettings) {
  return {
    revision: row.revision,
    configVersion: row.configVersion,
    draftSchedulingUrl: row.draftSchedulingUrl,
    publishedSchedulingUrl: row.publishedSchedulingUrl,
    draftCtaEnabled: row.draftCtaEnabled,
    publishedCtaEnabled: row.publishedCtaEnabled,
    draftCtaLabel: row.draftCtaLabel,
    publishedCtaLabel: row.publishedCtaLabel,
    publishedAt: row.publishedAt?.toISOString() ?? null,
  };
}

function previewFromUrl(schedulingUrl: string | null | undefined): FunnelSchedulingUrlPreview | null {
  if (!schedulingUrl) return null;
  const normalized = normalizeFunnelSchedulingUrl(schedulingUrl);
  if (typeof normalized === "string") return null;
  return normalized;
}

export function presentAdminSettings(
  sourceFunnelId: string,
  row: SourceFunnelOperatorSettings | null
): FunnelOperatorSettingsAdminDto {
  const draftUrl = row?.draftSchedulingUrl ?? row?.publishedSchedulingUrl ?? null;
  const preview = previewFromUrl(draftUrl);
  return {
    contractVersion: FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
    sourceFunnelId,
    revision: row?.revision ?? 1,
    configVersion: row?.configVersion ?? 0,
    draft: {
      schedulingUrl: row?.draftSchedulingUrl ?? null,
      ctaEnabled: row?.draftCtaEnabled ?? false,
      ctaLabel: row?.draftCtaLabel ?? null,
    },
    published: {
      schedulingUrl: row?.publishedSchedulingUrl ?? null,
      ctaEnabled: row?.publishedCtaEnabled ?? false,
      ctaLabel: row?.publishedCtaLabel ?? null,
      publishedAt: row?.publishedAt?.toISOString() ?? null,
    },
    preview: {
      schedulingHost: preview?.schedulingHost ?? null,
      schedulingPathPrefix: preview?.schedulingPathPrefix ?? null,
    },
  };
}

export function presentPublishedSettings(
  funnel: { id: string; parentUrlKey: string | null; providerFunnelId: string | null },
  row: SourceFunnelOperatorSettings | null
): FunnelOperatorSettingsPublishedDto {
  const schedulingUrl = row?.publishedSchedulingUrl ?? null;
  return {
    contractVersion: FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
    sourceFunnelId: funnel.id,
    parentUrlKey: funnel.parentUrlKey,
    providerFunnelId: funnel.providerFunnelId,
    configVersion: row?.configVersion ?? 0,
    schedulingUrl,
    ctaEnabled: row?.publishedCtaEnabled ?? false,
    ctaLabel: row?.publishedCtaLabel ?? null,
    fallback: !schedulingUrl,
    publishedAt: row?.publishedAt?.toISOString() ?? null,
  };
}

async function ensureSettingsRow(
  tx: Prisma.TransactionClient,
  sourceFunnelId: string
): Promise<SourceFunnelOperatorSettings> {
  const existing = await tx.sourceFunnelOperatorSettings.findUnique({ where: { sourceFunnelId } });
  if (existing) return existing;
  return tx.sourceFunnelOperatorSettings.create({
    data: { sourceFunnelId },
  });
}

async function lockSettings(
  tx: Prisma.TransactionClient,
  sourceFunnelId: string
): Promise<SourceFunnelOperatorSettings | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "SourceFunnelOperatorSettings" WHERE "sourceFunnelId" = ${sourceFunnelId} FOR UPDATE
  `;
  const id = rows[0]?.id;
  if (!id) return null;
  return tx.sourceFunnelOperatorSettings.findUnique({ where: { id } });
}

function throwIfUrlError(code: ReturnType<typeof normalizeFunnelSchedulingUrl>): asserts code is FunnelSchedulingUrlPreview {
  if (typeof code === "string") throw new FunnelOperatorSettingsError(code);
}

export async function readFunnelOperatorSettingsAdmin(
  sourceFunnelId: string,
  db: SettingsDb = prisma
): Promise<FunnelOperatorSettingsAdminDto> {
  const funnel = await findSourceFunnelById(sourceFunnelId, db as PrismaClient);
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");
  const row = await db.sourceFunnelOperatorSettings.findUnique({ where: { sourceFunnelId } });
  return presentAdminSettings(sourceFunnelId, row);
}

export async function saveFunnelOperatorSettingsDraft(
  input: {
    sourceFunnelId: string;
    expectedRevision: number;
    actor: string;
    schedulingUrl: string | null;
    ctaEnabled: boolean;
    ctaLabel: string | null;
  },
  db: PrismaClient = prisma
): Promise<FunnelOperatorSettingsAdminDto> {
  const actor = acceptedOnboardingActor(input.actor);
  if (!actor) throw new FunnelOperatorSettingsError("actor_rejected");

  const funnel = await findSourceFunnelById(input.sourceFunnelId, db);
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");

  let normalizedUrl: string | null = null;
  if (input.schedulingUrl !== null) {
    const urlResult = normalizeFunnelSchedulingUrl(input.schedulingUrl);
    throwIfUrlError(urlResult);
    normalizedUrl = urlResult.schedulingUrl;
  }

  const labelResult = normalizeFunnelCtaLabel(input.ctaEnabled, input.ctaLabel);
  if (!labelResult.ok) throw new FunnelOperatorSettingsError(labelResult.code);
  const nextCtaLabel = labelResult.label;

  return db.$transaction(async (tx) => {
    await ensureSettingsRow(tx, input.sourceFunnelId);
    const locked = await lockSettings(tx, input.sourceFunnelId);
    if (!locked) throw new FunnelOperatorSettingsError("settings_not_found");
    if (locked.revision !== input.expectedRevision) throw new FunnelOperatorSettingsError("revision_mismatch");

    const before = snapshot(locked);
    const updated = await tx.sourceFunnelOperatorSettings.update({
      where: { id: locked.id },
      data: {
        draftSchedulingUrl: normalizedUrl,
        draftCtaEnabled: input.ctaEnabled,
        draftCtaLabel: nextCtaLabel,
        revision: locked.revision + 1,
      },
    });

    await tx.sourceFunnelOperatorSettingsAudit.create({
      data: {
        sourceFunnelId: input.sourceFunnelId,
        action: "save_draft",
        actor,
        revision: updated.revision,
        configVersion: updated.configVersion,
        beforeJson: before,
        afterJson: snapshot(updated),
      },
    });

    return presentAdminSettings(input.sourceFunnelId, updated);
  });
}

export async function publishFunnelOperatorSettings(
  input: { sourceFunnelId: string; expectedRevision: number; actor: string },
  db: PrismaClient = prisma
): Promise<FunnelOperatorSettingsAdminDto> {
  const actor = acceptedOnboardingActor(input.actor);
  if (!actor) throw new FunnelOperatorSettingsError("actor_rejected");

  const funnel = await findSourceFunnelById(input.sourceFunnelId, db);
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");

  return db.$transaction(async (tx) => {
    await ensureSettingsRow(tx, input.sourceFunnelId);
    const locked = await lockSettings(tx, input.sourceFunnelId);
    if (!locked) throw new FunnelOperatorSettingsError("settings_not_found");
    if (locked.revision !== input.expectedRevision) throw new FunnelOperatorSettingsError("revision_mismatch");
    if (!locked.draftSchedulingUrl) throw new FunnelOperatorSettingsError("scheduling_url_required");

    const before = snapshot(locked);
    const now = new Date();
    const updated = await tx.sourceFunnelOperatorSettings.update({
      where: { id: locked.id },
      data: {
        publishedSchedulingUrl: locked.draftSchedulingUrl,
        publishedCtaEnabled: locked.draftCtaEnabled,
        publishedCtaLabel: locked.draftCtaLabel,
        configVersion: locked.configVersion + 1,
        revision: locked.revision + 1,
        publishedAt: now,
      },
    });

    await tx.sourceFunnelOperatorSettingsAudit.create({
      data: {
        sourceFunnelId: input.sourceFunnelId,
        action: "publish",
        actor,
        revision: updated.revision,
        configVersion: updated.configVersion,
        beforeJson: before,
        afterJson: snapshot(updated),
      },
    });

    return presentAdminSettings(input.sourceFunnelId, updated);
  });
}

export async function rollbackFunnelOperatorSettings(
  input: { sourceFunnelId: string; expectedRevision: number; actor: string },
  db: PrismaClient = prisma
): Promise<FunnelOperatorSettingsAdminDto> {
  const actor = acceptedOnboardingActor(input.actor);
  if (!actor) throw new FunnelOperatorSettingsError("actor_rejected");

  const funnel = await findSourceFunnelById(input.sourceFunnelId, db);
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");

  return db.$transaction(async (tx) => {
    const locked = await lockSettings(tx, input.sourceFunnelId);
    if (!locked) throw new FunnelOperatorSettingsError("settings_not_found");
    if (locked.revision !== input.expectedRevision) throw new FunnelOperatorSettingsError("revision_mismatch");

    const prior = await tx.sourceFunnelOperatorSettingsAudit.findFirst({
      where: { sourceFunnelId: input.sourceFunnelId, action: "publish" },
      orderBy: { createdAt: "desc" },
      skip: 1,
    });
    if (!prior) throw new FunnelOperatorSettingsError("no_published_settings");

    const restore = prior.afterJson as {
      publishedSchedulingUrl?: string | null;
      publishedCtaEnabled?: boolean;
      publishedCtaLabel?: string | null;
    };

    const before = snapshot(locked);
    const updated = await tx.sourceFunnelOperatorSettings.update({
      where: { id: locked.id },
      data: {
        publishedSchedulingUrl: restore.publishedSchedulingUrl ?? null,
        publishedCtaEnabled: restore.publishedCtaEnabled ?? false,
        publishedCtaLabel: restore.publishedCtaLabel ?? null,
        draftSchedulingUrl: restore.publishedSchedulingUrl ?? null,
        draftCtaEnabled: restore.publishedCtaEnabled ?? false,
        draftCtaLabel: restore.publishedCtaLabel ?? null,
        configVersion: Math.max(locked.configVersion, (prior.configVersion as number) ?? 0),
        revision: locked.revision + 1,
        publishedAt: prior.createdAt,
      },
    });

    await tx.sourceFunnelOperatorSettingsAudit.create({
      data: {
        sourceFunnelId: input.sourceFunnelId,
        action: "rollback",
        actor,
        revision: updated.revision,
        configVersion: updated.configVersion,
        beforeJson: before,
        afterJson: snapshot(updated),
      },
    });

    return presentAdminSettings(input.sourceFunnelId, updated);
  });
}

export async function readPublishedFunnelOperatorSettingsByParentUrlKey(
  parentUrlKeyOrUrl: string,
  db: PrismaClient = prisma
): Promise<FunnelOperatorSettingsPublishedDto> {
  const normalized =
    normalizeLeadCaptureParentUrl(
      parentUrlKeyOrUrl.includes("://") ? parentUrlKeyOrUrl : `https://${parentUrlKeyOrUrl}`
    )?.parentUrlKey ?? parentUrlKeyOrUrl.trim().toLowerCase();
  const funnel = await db.sourceFunnel.findFirst({
    where: { parentUrlKey: normalized },
    orderBy: { updatedAt: "desc" },
  });
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");
  const row = await db.sourceFunnelOperatorSettings.findUnique({ where: { sourceFunnelId: funnel.id } });
  return presentPublishedSettings(funnel, row);
}

export async function readPublishedFunnelOperatorSettingsById(
  sourceFunnelId: string,
  db: PrismaClient = prisma
): Promise<FunnelOperatorSettingsPublishedDto> {
  const funnel = await findSourceFunnelById(sourceFunnelId, db);
  if (!funnel) throw new FunnelOperatorSettingsError("source_funnel_not_found");
  const row = await db.sourceFunnelOperatorSettings.findUnique({ where: { sourceFunnelId } });
  return presentPublishedSettings(funnel, row);
}