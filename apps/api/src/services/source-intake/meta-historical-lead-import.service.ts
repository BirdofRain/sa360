import type { Prisma } from "@prisma/client";

import { withCanonicalSourceLeadLock } from "../../repositories/source-lead-event.repository.js";
import { buildFacebookLeadUid, FACEBOOK_LEAD_PROVIDER, FACEBOOK_LEAD_SOURCE_SYSTEM } from "./facebook-lead-normalizer.js";
import { mapMetaLeadToFacebookFields } from "./meta-lead-graph.service.js";
import {
  META_HISTORICAL_IMPORT_CONTRACT,
  META_HISTORICAL_IMPORT_PROVENANCE,
  historicalCanonicalLeadWhere,
} from "./meta-historical-lead-recovery.contract.js";
import {
  classifyStoredHistoricalLead,
  runHistoricalMetaLeadScan,
  type MetaHistoricalCaptureOutcome,
  type MetaHistoricalLeadCandidate,
  type MetaHistoricalRecoveryDeps,
  type MetaHistoricalRecoveryFailure,
  type MetaHistoricalRecoveryReport,
  type RunHistoricalMetaLeadRecoveryInput,
} from "./meta-historical-lead-recovery.service.js";
import { settleMetaLeadCapture, type SettleMetaLeadCaptureDeps } from "./meta-lead-capture.service.js";

/**
 * Capture-only historical import.
 *
 * Gated separately from preview. Reuses the canonical leadgen lock and
 * settleMetaLeadCapture. Does not enqueue routing, inventory, GHL, Sheets,
 * external webhooks, CAPI, or aged fulfillment, and does not create clients
 * or SourceFunnel rows.
 *
 * receivedAt is the import clock. Graph created_time stays on submittedAt
 * and historicalImport.graphCreatedTime. See the recovery contract.
 */

export type HistoricalMetaLeadImportDeps = MetaHistoricalRecoveryDeps & {
  settleDeps?: SettleMetaLeadCaptureDeps;
  withLockImpl?: typeof withCanonicalSourceLeadLock;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  const record = asRecord(value);
  if (!record) return value;
  const hidden = new Set(["access_token", "accessToken", "appsecret_proof", "tokenCiphertext"]);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    if (hidden.has(key)) continue;
    out[key] = stripSecrets(child);
  }
  return out;
}

export async function captureHistoricalMetaLead(
  lead: MetaHistoricalLeadCandidate,
  deps: HistoricalMetaLeadImportDeps = {}
): Promise<MetaHistoricalCaptureOutcome> {
  const withLock = deps.withLockImpl ?? withCanonicalSourceLeadLock;
  const settleDeps = deps.settleDeps ?? {};
  return withLock(FACEBOOK_LEAD_PROVIDER, FACEBOOK_LEAD_SOURCE_SYSTEM, lead.leadgenId, async (tx) => {
    const rows = await tx.sourceLeadEvent.findMany({
      where: historicalCanonicalLeadWhere([lead.leadgenId]),
      orderBy: { receivedAt: "asc" },
      select: {
        sourceLeadId: true,
        enrichmentMetadataJson: true,
        normalizedPayloadJson: true,
      },
    });
    let existing: MetaHistoricalCaptureOutcome | null = null;
    for (const row of rows) {
      const kind = classifyStoredHistoricalLead(row);
      if (!existing || (existing.action === "existing" && existing.kind === "unresolved" && kind !== "unresolved")) {
        existing = { action: "existing", kind };
      }
    }
    if (existing) return existing;

    const graphLead = stripSecrets(lead.graphLead) as Record<string, unknown>;
    const fields = mapMetaLeadToFacebookFields(graphLead, {
      leadgenId: lead.leadgenId,
      pageId: lead.pageId,
      formId: lead.formId,
      createdTime: lead.createdTimeIso,
    });
    if (!fields.formName && lead.formName) fields.formName = lead.formName;
    fields.createdTime = lead.createdTimeIso;
    const disclaimers = graphLead.custom_disclaimer_responses;
    const disclaimerCount = Array.isArray(disclaimers) ? disclaimers.length : 0;

    const created = await tx.sourceLeadEvent.create({
      data: {
        sourceProvider: FACEBOOK_LEAD_PROVIDER,
        sourceSystem: FACEBOOK_LEAD_SOURCE_SYSTEM,
        sourceType: "api_import",
        sourceRouteKey: lead.formId,
        sourceLeadId: lead.leadgenId,
        sourceLeadUid: buildFacebookLeadUid(lead.leadgenId),
        status: "received",
        rawPayloadJson: {},
        receivedAt: lead.now,
      },
    });
    const settled = await settleMetaLeadCapture(
      {
        event: created,
        leadgenId: lead.leadgenId,
        fields,
        rawPayloadJson: {
          schema: "sa360.meta_historical_graph_lead.v1",
          pageId: lead.pageId,
          formId: lead.formId,
          graphLead,
        },
        fetchMeta: {
          state: "captured",
          graphOutcome: "success",
          liveDelivery: false,
          capiDispatched: false,
          historicalRecovery: true,
        },
        now: lead.now,
      },
      tx,
      settleDeps
    );
    if (settled.captureOutcome !== "captured") {
      return { action: "existing", kind: "meta" };
    }
    const stored = await tx.sourceLeadEvent.findUnique({
      where: { id: created.id },
      select: { enrichmentMetadataJson: true },
    });
    const enrichment = asRecord(stored?.enrichmentMetadataJson) ?? {};
    const historicalImport: Prisma.InputJsonObject = {
      contract: META_HISTORICAL_IMPORT_CONTRACT,
      provenance: META_HISTORICAL_IMPORT_PROVENANCE,
      importedAt: lead.now.toISOString(),
      graphCreatedTime: lead.createdTimeRaw,
      submittedAt: lead.createdTimeIso,
      receivedAtSemantics: "SourceLeadEvent.receivedAt is the import clock, not the Meta submission time.",
      pageId: lead.pageId,
      formId: lead.formId,
      runId: lead.runId,
      organic: graphLead.is_organic === true ? true : graphLead.is_organic === false ? false : null,
      consentEvidence: disclaimerCount > 0 ? "custom_disclaimer_responses" : "not_returned",
      consentResponseCount: disclaimerCount,
    };
    await tx.sourceLeadEvent.update({
      where: { id: created.id },
      data: {
        enrichmentMetadataJson: {
          ...(enrichment as Prisma.InputJsonObject),
          historicalImport,
        },
      },
    });
    return { action: "imported", sourceEventId: created.id };
  });
}

export async function importHistoricalMetaLeads(
  input: Omit<RunHistoricalMetaLeadRecoveryInput, "mode">,
  deps: HistoricalMetaLeadImportDeps = {}
): Promise<MetaHistoricalRecoveryReport | MetaHistoricalRecoveryFailure> {
  return runHistoricalMetaLeadScan(
    { ...input, mode: "import" },
    {
      ...deps,
      captureLeadImpl: deps.captureLeadImpl ?? ((lead) => captureHistoricalMetaLead(lead, deps)),
    }
  );
}
