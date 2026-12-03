-- Operator-managed scheduling URL and optional CTA per SourceFunnel.
-- Empty tables only. No published URL is backfilled from code or env.

CREATE TABLE "SourceFunnelOperatorSettings" (
    "id" TEXT NOT NULL,
    "sourceFunnelId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "configVersion" INTEGER NOT NULL DEFAULT 0,
    "draftSchedulingUrl" TEXT,
    "publishedSchedulingUrl" TEXT,
    "draftCtaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "publishedCtaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "draftCtaLabel" TEXT,
    "publishedCtaLabel" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourceFunnelOperatorSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SourceFunnelOperatorSettingsAudit" (
    "id" TEXT NOT NULL,
    "sourceFunnelId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "configVersion" INTEGER NOT NULL,
    "beforeJson" JSONB NOT NULL,
    "afterJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceFunnelOperatorSettingsAudit_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_revision_chk"
  CHECK ("revision" >= 1);

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_configVersion_chk"
  CHECK ("configVersion" >= 0);

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_draftSchedulingUrl_chk"
  CHECK (
    "draftSchedulingUrl" IS NULL
    OR (
      char_length("draftSchedulingUrl") BETWEEN 12 AND 2048
      AND "draftSchedulingUrl" LIKE 'https://%'
    )
  );

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_publishedSchedulingUrl_chk"
  CHECK (
    "publishedSchedulingUrl" IS NULL
    OR (
      char_length("publishedSchedulingUrl") BETWEEN 12 AND 2048
      AND "publishedSchedulingUrl" LIKE 'https://%'
    )
  );

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_draftCtaLabel_chk"
  CHECK ("draftCtaLabel" IS NULL OR char_length("draftCtaLabel") BETWEEN 1 AND 120);

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_publishedCtaLabel_chk"
  CHECK ("publishedCtaLabel" IS NULL OR char_length("publishedCtaLabel") BETWEEN 1 AND 120);

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_cta_label_requires_enabled_chk"
  CHECK (
    ("draftCtaEnabled" = false OR "draftCtaLabel" IS NOT NULL)
    AND ("publishedCtaEnabled" = false OR "publishedCtaLabel" IS NOT NULL)
  );

ALTER TABLE "SourceFunnelOperatorSettingsAudit"
  ADD CONSTRAINT "SourceFunnelOperatorSettingsAudit_action_chk"
  CHECK ("action" IN ('save_draft', 'publish', 'rollback'));

ALTER TABLE "SourceFunnelOperatorSettingsAudit"
  ADD CONSTRAINT "SourceFunnelOperatorSettingsAudit_actor_chk"
  CHECK ("actor" = 'ADMIN' OR "actor" ~ '^c[a-z0-9]{24}$');

CREATE UNIQUE INDEX "SourceFunnelOperatorSettings_sourceFunnelId_key"
  ON "SourceFunnelOperatorSettings"("sourceFunnelId");

CREATE INDEX "SourceFunnelOperatorSettings_publishedAt_idx"
  ON "SourceFunnelOperatorSettings"("publishedAt");

CREATE INDEX "SourceFunnelOperatorSettingsAudit_source_created_idx"
  ON "SourceFunnelOperatorSettingsAudit"("sourceFunnelId", "createdAt");

ALTER TABLE "SourceFunnelOperatorSettings"
  ADD CONSTRAINT "SourceFunnelOperatorSettings_sourceFunnelId_fkey"
  FOREIGN KEY ("sourceFunnelId") REFERENCES "SourceFunnel"("id")
  ON DELETE CASCADE ON UPDATE RESTRICT;