-- Native (SA360/LAL-hosted) funnel drafts — native_funnel_v1.
--
-- Additive. Nothing here touches an existing row: no backfill, no column drop,
-- no type change, and no write path into intake, routing, or delivery.
--
-- Identity
--   SourceFunnel.id stays the canonical funnel identity. A native funnel is a
--   SourceFunnel row with provider = 'sa360_hosted' and one NativeFunnel row.
--   For that provider SA360 is itself the provider, so neither providerFunnelId
--   nor parentUrlKey is invented. The existing identity-present CHECK is
--   therefore widened to accept that provider; it still requires an external
--   identity for every other provider, and every pre-existing row keeps passing
--   it unchanged.
--
--   SourceFunnel_provider_identity_present_check is replaced inside this
--   transaction. The prior committed migration that created it is not edited.
--
-- Route uniqueness
--   NativeFunnel.slug is globally unique, so /f/{slug} cannot collide. The slug
--   is immutable after creation: a published link and a recorded lead must keep
--   agreeing, and rename only changes NativeFunnel.name.
--
-- Revisions
--   NativeFunnelRevision is append-only. publishedRevisionNumber points at the
--   immutable revision the public route serves. The CHECKs below keep
--   lifecycle, publish state, and archive state from disagreeing, and keep
--   leadDeliveryEnabled false — this contract has no write path that turns lead
--   delivery on.
--
-- Lock / index behavior
--   ALTER TYPE ... ADD VALUE — catalog only, no table rewrite
--   ADD COLUMN on no existing table; CREATE TABLE — new relations only
--   DROP/ADD CHECK on SourceFunnel — short ACCESS EXCLUSIVE plus a validating
--     scan of a small table
--
-- Do not run this against production from an implementation thread.

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TYPE "SourceLeadProvider" ADD VALUE IF NOT EXISTS 'sa360_hosted';

COMMIT;

-- PostgreSQL refuses a new enum value in the same transaction that uses it.
BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "SourceFunnel"
  DROP CONSTRAINT "SourceFunnel_provider_identity_present_check";

ALTER TABLE "SourceFunnel"
  ADD CONSTRAINT "SourceFunnel_provider_identity_present_check"
  CHECK (
    "provider" = 'sa360_hosted'::"SourceLeadProvider"
    OR ("providerFunnelId" IS NOT NULL AND btrim("providerFunnelId") <> '')
    OR ("parentUrlKey" IS NOT NULL AND btrim("parentUrlKey") <> '')
  );

CREATE TYPE "NativeFunnelLifecycle" AS ENUM ('draft', 'published', 'archived');

CREATE TABLE "NativeFunnel" (
  "id" TEXT NOT NULL,
  "sourceFunnelId" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "templateKey" TEXT NOT NULL,
  "lifecycle" "NativeFunnelLifecycle" NOT NULL DEFAULT 'draft',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "draftContent" JSONB NOT NULL,
  "draftUpdatedAt" TIMESTAMP(3),
  "publishedRevisionNumber" INTEGER,
  "publishedAt" TIMESTAMP(3),
  "leadDeliveryEnabled" BOOLEAN NOT NULL DEFAULT false,
  "duplicatedFromSourceFunnelId" TEXT,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NativeFunnel_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NativeFunnel_sourceFunnelId_fkey"
    FOREIGN KEY ("sourceFunnelId") REFERENCES "SourceFunnel"("id")
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "NativeFunnel_slug_chk"
    CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  CONSTRAINT "NativeFunnel_revision_chk" CHECK ("revision" >= 1),
  CONSTRAINT "NativeFunnel_templateKey_chk"
    CHECK ("templateKey" IN ('lal_basic_lead_capture', 'lal_scheduling_offer')),
  -- Lead delivery has no write path in native_funnel_v1.
  CONSTRAINT "NativeFunnel_leadDelivery_chk" CHECK ("leadDeliveryEnabled" = false),
  -- A published funnel has an immutable published revision; a draft has none.
  CONSTRAINT "NativeFunnel_publish_state_chk"
    CHECK (
      ("lifecycle" = 'draft' AND "publishedRevisionNumber" IS NULL AND "publishedAt" IS NULL)
      OR ("lifecycle" = 'published' AND "publishedRevisionNumber" IS NOT NULL AND "publishedAt" IS NOT NULL)
      OR "lifecycle" = 'archived'
    ),
  CONSTRAINT "NativeFunnel_archive_state_chk"
    CHECK (
      ("lifecycle" = 'archived' AND "archivedAt" IS NOT NULL)
      OR ("lifecycle" <> 'archived' AND "archivedAt" IS NULL)
    ),
  -- A funnel is never its own duplicate source.
  CONSTRAINT "NativeFunnel_duplicate_source_chk"
    CHECK (
      "duplicatedFromSourceFunnelId" IS NULL
      OR "duplicatedFromSourceFunnelId" <> "sourceFunnelId"
    )
);

CREATE UNIQUE INDEX "NativeFunnel_sourceFunnelId_key" ON "NativeFunnel"("sourceFunnelId");
CREATE UNIQUE INDEX "NativeFunnel_slug_key" ON "NativeFunnel"("slug");
CREATE INDEX "NativeFunnel_lifecycle_updatedAt_idx" ON "NativeFunnel"("lifecycle", "updatedAt");

CREATE TABLE "NativeFunnelRevision" (
  "id" TEXT NOT NULL,
  "nativeFunnelId" TEXT NOT NULL,
  "revisionNumber" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "note" TEXT,
  "actor" TEXT NOT NULL,
  "restoredFrom" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NativeFunnelRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NativeFunnelRevision_nativeFunnelId_fkey"
    FOREIGN KEY ("nativeFunnelId") REFERENCES "NativeFunnel"("id")
    ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "NativeFunnelRevision_kind_chk"
    CHECK ("kind" IN ('draft_save', 'publish', 'restore')),
  CONSTRAINT "NativeFunnelRevision_revisionNumber_chk" CHECK ("revisionNumber" >= 1),
  CONSTRAINT "NativeFunnelRevision_restoredFrom_chk"
    CHECK (
      ("kind" = 'restore' AND "restoredFrom" IS NOT NULL AND "restoredFrom" < "revisionNumber")
      OR ("kind" <> 'restore' AND "restoredFrom" IS NULL)
    )
);

CREATE UNIQUE INDEX "NativeFunnelRevision_nativeFunnelId_revisionNumber_key"
  ON "NativeFunnelRevision"("nativeFunnelId", "revisionNumber");
CREATE INDEX "NativeFunnelRevision_nativeFunnelId_createdAt_idx"
  ON "NativeFunnelRevision"("nativeFunnelId", "createdAt");

CREATE TABLE "NativeFunnelAudit" (
  "id" TEXT NOT NULL,
  "sourceFunnelId" TEXT NOT NULL,
  "nativeFunnelId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "beforeJson" JSONB NOT NULL,
  "afterJson" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NativeFunnelAudit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NativeFunnelAudit_action_chk"
    CHECK (
      "action" IN (
        'create',
        'duplicate',
        'rename',
        'save_draft',
        'publish',
        'restore_revision',
        'archive'
      )
    )
);

CREATE INDEX "NativeFunnelAudit_nativeFunnelId_createdAt_idx"
  ON "NativeFunnelAudit"("nativeFunnelId", "createdAt");
CREATE INDEX "NativeFunnelAudit_sourceFunnelId_createdAt_idx"
  ON "NativeFunnelAudit"("sourceFunnelId", "createdAt");

COMMIT;
