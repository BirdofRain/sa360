import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import { logger } from "../lib/logger.js";
import {
  isMetaHistoricalLeadImportEnabled,
  isMetaHistoricalLeadRecoveryEnabled,
  META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
} from "../services/source-intake/meta-historical-lead-recovery.contract.js";
import {
  previewHistoricalMetaLeads,
  type MetaHistoricalRecoveryDeps,
  type MetaHistoricalRecoveryFailure,
  type MetaHistoricalRecoveryReport,
} from "../services/source-intake/meta-historical-lead-recovery.service.js";
import {
  importHistoricalMetaLeads,
  type HistoricalMetaLeadImportDeps,
} from "../services/source-intake/meta-historical-lead-import.service.js";

const scopeSchema = z.object({
  pageIds: z.array(z.string()).min(1).max(25),
  formIds: z.array(z.string()).max(2000).nullable().optional(),
  createdAfter: z.string().nullable().optional(),
  createdBefore: z.string().nullable().optional(),
  checkpoint: z.unknown().optional(),
  maxGraphCalls: z.number().int().min(1).max(500).optional(),
  maxRetries: z.number().int().min(0).max(6).optional(),
  concurrency: z.number().int().min(1).max(4).optional(),
  graphPageSize: z.number().int().min(1).max(100).optional(),
  runId: z.string().trim().min(1).max(80).optional(),
});

const importSchema = scopeSchema.extend({
  confirmation: z.string(),
});

export type AdminMetaHistoricalRecoveryRoutesOptions = {
  recoveryEnabledImpl?: () => boolean;
  importEnabledImpl?: () => boolean;
  previewImpl?: typeof previewHistoricalMetaLeads;
  importImpl?: typeof importHistoricalMetaLeads;
  previewDeps?: MetaHistoricalRecoveryDeps;
  importDeps?: HistoricalMetaLeadImportDeps;
};

function statusFor(result: MetaHistoricalRecoveryFailure): number {
  if (result.error === "invalid_scope" || result.error === "checkpoint_invalid") return 400;
  if (result.error === "checkpoint_scope_mismatch" || result.error === "confirmation_required") return 409;
  return 409;
}

async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  return verifyAdminApiKey(request, reply);
}

function logReport(event: string, report: MetaHistoricalRecoveryReport): void {
  logger.info(event, {
    runId: report.runId,
    mode: report.mode,
    pagesScanned: report.pagesScanned,
    formsScanned: report.formsScanned,
    accessibleLeads: report.counts.accessibleLeads,
    potentiallyRecoverable: report.counts.potentiallyRecoverable,
    imported: report.counts.imported,
    scanComplete: report.scan.complete,
    importExecuted: report.importEligibility.importExecuted,
  });
}

/**
 * Operator preview and separately gated historical import.
 * Both default off. Responses are the sanitized recovery report.
 */
export const adminMetaHistoricalRecoveryRoutes: FastifyPluginAsync<
  AdminMetaHistoricalRecoveryRoutesOptions
> = async (app, opts) => {
  const recoveryEnabled = opts.recoveryEnabledImpl ?? isMetaHistoricalLeadRecoveryEnabled;
  const importEnabled = opts.importEnabledImpl ?? isMetaHistoricalLeadImportEnabled;
  const preview = opts.previewImpl ?? previewHistoricalMetaLeads;
  const importLeads = opts.importImpl ?? importHistoricalMetaLeads;

  app.post("/meta-lead-recovery/preview", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = scopeSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.status(400).send({ ok: false, error: "invalid_body" });
    if (!recoveryEnabled()) {
      return reply.status(409).send({
        ok: false,
        error: "recovery_disabled",
        hint: "Set SA360_META_HISTORICAL_LEAD_RECOVERY_ENABLED=true before a recovery preview. Import stays off.",
      });
    }
    const report = await preview(
      {
        recoveryEnabled: true,
        pageIds: body.data.pageIds,
        formIds: body.data.formIds ?? null,
        createdAfter: body.data.createdAfter ?? null,
        createdBefore: body.data.createdBefore ?? null,
        checkpoint: body.data.checkpoint,
        maxGraphCalls: body.data.maxGraphCalls,
        maxRetries: body.data.maxRetries,
        concurrency: body.data.concurrency,
        graphPageSize: body.data.graphPageSize,
        runId: body.data.runId,
      },
      opts.previewDeps
    );
    if (!report.ok) return reply.status(statusFor(report)).send(report);
    logReport("meta_historical_recovery.preview", report);
    return reply.send(report);
  });

  app.post("/meta-lead-recovery/import", async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = importSchema.safeParse(request.body ?? {});
    if (!body.success) return reply.status(400).send({ ok: false, error: "invalid_body" });
    if (!recoveryEnabled()) {
      return reply.status(409).send({
        ok: false,
        error: "recovery_disabled",
        hint: "Historical import also requires SA360_META_HISTORICAL_LEAD_RECOVERY_ENABLED=true.",
      });
    }
    if (!importEnabled()) {
      return reply.status(409).send({
        ok: false,
        error: "import_disabled",
        hint: "Set SA360_META_HISTORICAL_LEAD_IMPORT_ENABLED=true and send the import confirmation. Preview does not write.",
      });
    }
    if (body.data.confirmation !== META_HISTORICAL_LEAD_IMPORT_CONFIRMATION) {
      return reply.status(409).send({ ok: false, error: "confirmation_required" });
    }
    const report = await importLeads(
      {
        recoveryEnabled: true,
        importEnabled: true,
        confirmation: body.data.confirmation,
        pageIds: body.data.pageIds,
        formIds: body.data.formIds ?? null,
        createdAfter: body.data.createdAfter ?? null,
        createdBefore: body.data.createdBefore ?? null,
        checkpoint: body.data.checkpoint,
        maxGraphCalls: body.data.maxGraphCalls,
        maxRetries: body.data.maxRetries,
        concurrency: body.data.concurrency,
        graphPageSize: body.data.graphPageSize,
        runId: body.data.runId,
      },
      opts.importDeps
    );
    if (!report.ok) return reply.status(statusFor(report)).send(report);
    logReport("meta_historical_recovery.import", report);
    return reply.send(report);
  });
};
