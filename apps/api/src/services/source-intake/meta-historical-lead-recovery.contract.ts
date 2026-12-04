import { createHash } from "node:crypto";

/**
 * Historical Meta Lead Ads recovery contract.
 *
 * Flags default off. Preview reads Graph and canonical leadgen ids.
 * Import is a separate flag plus an explicit confirmation. Neither flag
 * changes intake, routing, capture, or subscription flags.
 *
 * See docs/development/historical-meta-lead-recovery.md.
 */

export const META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION = 1 as const;

export const META_HISTORICAL_RECOVERY_ENV = "SA360_META_HISTORICAL_LEAD_RECOVERY_ENABLED";
export const META_HISTORICAL_IMPORT_ENV = "SA360_META_HISTORICAL_LEAD_IMPORT_ENABLED";

/** Required on the import request. Preview never sends it and never writes. */
export const META_HISTORICAL_LEAD_IMPORT_CONFIRMATION = "import-historical-meta-leads";

export const META_HISTORICAL_IMPORT_PROVENANCE = "meta_historical_lead_import";
export const META_HISTORICAL_IMPORT_CONTRACT = "sa360.meta_historical_lead_recovery.v1";

/**
 * Bulk-read fields for `GET /{form-id}/leads`.
 * The Lead Ads guide's bulk example is created_time, id, ad_id, form_id, field_data.
 * The lead node also documents ad_name, adset_id, adset_name, campaign_id,
 * campaign_name, is_organic, platform, and custom_disclaimer_responses.
 * form_name is not requested here; form discovery supplies it.
 */
export const META_FORM_LEAD_FIELDS = [
  "id",
  "created_time",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "form_id",
  "field_data",
  "is_organic",
  "platform",
  "custom_disclaimer_responses",
] as const;

export const META_FORM_LEAD_FIELD_LIST = META_FORM_LEAD_FIELDS.join(",");

export const META_LEADGEN_FORM_FIELDS = "id,name,status";

export function isMetaHistoricalLeadRecoveryEnabled(): boolean {
  return (process.env[META_HISTORICAL_RECOVERY_ENV] ?? "").trim().toLowerCase() === "true";
}

export function isMetaHistoricalLeadImportEnabled(): boolean {
  return (process.env[META_HISTORICAL_IMPORT_ENV] ?? "").trim().toLowerCase() === "true";
}

export type MetaHistoricalRecoveryScope = {
  pageIds: string[];
  formIds: string[] | null;
  /** Inclusive Meta creation bound. Compared to parsed created_time. */
  createdAfter: string | null;
  /** Exclusive Meta creation bound. */
  createdBefore: string | null;
};

export type MetaHistoricalRecoveryCounts = {
  accessibleLeads: number;
  existingCanonicalIds: number;
  existingZapier: number;
  existingMeta: number;
  existingIncomplete: number;
  unresolvedExisting: number;
  potentiallyRecoverable: number;
  importEligible: number;
  inaccessibleForms: number;
  permissionFailures: number;
  missingMetadata: number;
  missingCreatedTime: number;
  outsideDateRange: number;
  formIdentityMismatches: number;
  consentEvidencePresent: number;
  consentEvidenceAbsent: number;
  imported: number;
  importSkippedExisting: number;
};

export type MetaHistoricalDiscoveredForm = {
  pageId: string;
  formId: string;
  name: string | null;
  status: string | null;
};

export type MetaHistoricalFormCursor = MetaHistoricalDiscoveredForm & {
  leadCursor: string | null;
};

export type MetaHistoricalFailureDetail = {
  pageId: string | null;
  formId: string | null;
  graphCode: string | null;
  diagnostic: string;
};

export type MetaHistoricalRecoveryCheckpoint = {
  version: typeof META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION;
  scopeKey: string;
  graphApiVersion: string;
  runId: string;
  pageIds: string[];
  requestedFormIds: string[] | null;
  pageIndex: number;
  formCursor: string | null;
  formsEnumerated: boolean;
  pendingForms: MetaHistoricalDiscoveredForm[];
  currentForm: MetaHistoricalFormCursor | null;
  completedFormKeys: string[];
  discoveredFormIds: string[];
  counts: MetaHistoricalRecoveryCounts;
  earliestCreatedTime: string | null;
  latestCreatedTime: string | null;
  inaccessibleForms: MetaHistoricalFailureDetail[];
  permissionFailures: MetaHistoricalFailureDetail[];
  dateFilterMode: "graph" | "client";
  complete: boolean;
  stopReason: string | null;
};

export type MetaHistoricalExistingKind = "zapier" | "meta" | "incomplete" | "unresolved";

/**
 * Canonical identity for a Facebook leadgen id.
 * Phone and email are intentionally absent. Meta and Zapier rows share this key.
 */
export function historicalCanonicalLeadWhere(leadgenIds: string[]): {
  sourceProvider: "facebook";
  sourceSystem: "meta_lead_ads";
  sourceLeadId: { in: string[] };
} {
  return {
    sourceProvider: "facebook",
    sourceSystem: "meta_lead_ads",
    sourceLeadId: { in: leadgenIds },
  };
}

export function emptyHistoricalRecoveryCounts(): MetaHistoricalRecoveryCounts {
  return {
    accessibleLeads: 0,
    existingCanonicalIds: 0,
    existingZapier: 0,
    existingMeta: 0,
    existingIncomplete: 0,
    unresolvedExisting: 0,
    potentiallyRecoverable: 0,
    importEligible: 0,
    inaccessibleForms: 0,
    permissionFailures: 0,
    missingMetadata: 0,
    missingCreatedTime: 0,
    outsideDateRange: 0,
    formIdentityMismatches: 0,
    consentEvidencePresent: 0,
    consentEvidenceAbsent: 0,
    imported: 0,
    importSkippedExisting: 0,
  };
}

export function historicalRecoveryScopeKey(scope: MetaHistoricalRecoveryScope): string {
  const payload = JSON.stringify({
    pages: [...scope.pageIds].sort(),
    forms: scope.formIds ? [...scope.formIds].sort() : null,
    createdAfter: scope.createdAfter,
    createdBefore: scope.createdBefore,
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

export function historicalFormKey(pageId: string, formId: string): string {
  return `${pageId}:${formId}`;
}
