import { createHash } from "node:crypto";

import { Prisma, type LeadAllocationStatus, type PrismaClient } from "@prisma/client";

import { agedPplFulfillmentBlocker, canonicalizeCommerceNicheKey } from "@sa360/shared";

import { fingerprintIdentityValue, fingerprintPhoneIdentity } from "../../lib/identity-fingerprint.js";
import { prisma } from "../../lib/db.js";
import { recordCompanySheetsAgedIntent } from "../company-sheets-dispatch/company-sheets-dispatch-record.js";
import { logger } from "../../lib/logger.js";
import { readNormalizedLeadIdentity } from "../../lib/normalized-lead-identity.js";
import type { ResolvedConsumerAge } from "../consumer-age/consumer-age-policy.js";
import { csvEscapePhoneAsText, formatBuyerPhoneSpreadsheetText } from "../phone-e164.service.js";
import { evaluatePplBuyerReadyEligibility } from "./ppl-buyer-ready-eligibility.js";
import {
  BUYER_CSV_CUSTOMER_HEADER_LABELS,
  BUYER_CSV_V4_FIELD_SCHEMA_VERSION,
  presentBuyerCsvCustomerPackage,
} from "./buyer-csv-customer-presentation.js";
import {
  BUYER_CSV_BASE_COLUMNS,
  BUYER_CSV_V3_COVERAGE_COLUMNS,
  buyerCsvColumnsForNiche,
  buyerCsvV3ColumnsForNiche,
  nicheSpecificColumnsFor,
  nicheSpecificV3ColumnsFor,
  normalizeBuyerNicheKey,
  readBuyerCsvExportConsumerAge,
  readBuyerCsvV3ZipAndAge,
  readOptionalBuyerSalesContextFields,
  summarizeOptionalFieldCoverage,
  type OptionalFieldCoverage,
} from "./buyer-lead-fields.js";
import { recordBuyerDeliveredIdentities } from "./buyer-delivery-history.service.js";
import { buildOperatorBuyerCsvFilename } from "./buyer-csv-filename.js";
import {
  assessPortalAgeUnionRelease,
  loadPricedPplOrderLine,
  quotePortalAgeUnionDeliveredCharge,
  type PortalAgeUnionDeliveredCharge,
  type PortalAgeUnionReleaseAssessment,
} from "./ppl-order-pricing.js";
import { assertOperatorReviewAllowsExport } from "./operator-review.service.js";
import {
  CUSTOMER_RELEASE_NOTIFY_STATUS,
  notifyCustomerDeliveryReleased,
  presentCustomerNotification,
  type CustomerNotificationView,
  type DeliveryReleaseNotifyDeps,
} from "./delivery-release-notify.service.js";
import { evaluateAgedSaleEligibility } from "./aged-sale-eligibility.js";

export { buildOperatorBuyerCsvFilename as buildBuyerCsvFilename } from "./buyer-csv-filename.js";

/** Historical packages keep this schema identity forever. */
export const BUYER_CSV_FIELD_SCHEMA_VERSION = "buyer_csv_v1";
/** Historical packages after commercial CSV contract activation. */
export const BUYER_CSV_V2_FIELD_SCHEMA_VERSION = "buyer_csv_v2";
/** Historical field-schema identity. Frozen for already-persisted packages. */
export const BUYER_CSV_V3_FIELD_SCHEMA_VERSION = "buyer_csv_v3";
/** Latest defined buyer CSV schema identity (customer-facing presentation). */
export { BUYER_CSV_V4_FIELD_SCHEMA_VERSION } from "./buyer-csv-customer-presentation.js";
/**
 * Integration correction (not a B/C redesign): do not globally activate v3/v4.
 * Latest defined schema is v4; new packages remain niche-scoped.
 * Historical v1/v2/v3 packages stay downloadable as stored.
 */
export const ACTIVE_BUYER_CSV_FIELD_SCHEMA_VERSION = BUYER_CSV_V4_FIELD_SCHEMA_VERSION;
/**
 * Live life-insurance commerce niches receive customer-facing v4 on new
 * exports. Nurse is included because a life-insurance spreadsheet must carry
 * Age, and v2 has no Age column to validate.
 */
export const BUYER_CSV_V3_ACTIVE_NICHES = ["vet", "nurse", "trucker"] as const;

/**
 * Age policy follows the canonical life-insurance commerce niche rather than
 * the CSV schema a package happens to be built with. A niche that remains on,
 * or returns to, a schema without an Age column is still age-governed.
 */
export function isLifeInsuranceCommerceNiche(nicheKey: string): boolean {
  return canonicalizeCommerceNicheKey(nicheKey) != null;
}

/**
 * Schema activation stays keyed on the persisted order niche so historical
 * alias orders (`vet_fex`, `nurse_life`) keep the schema they were quoted
 * under. New orders are canonicalized at creation, so aliases are historical
 * only. Age is still enforced for them through `isLifeInsuranceCommerceNiche`.
 */
export function isBuyerCsvV3ActiveNiche(nicheKey: string): boolean {
  const key = normalizeBuyerNicheKey(nicheKey);
  return (BUYER_CSV_V3_ACTIVE_NICHES as readonly string[]).includes(key);
}

/** Vet/Nurse/Trucker new exports use v4; mortgage/solar/unknown stay on v2. */
export function activeBuyerCsvFieldSchemaVersionForNiche(nicheKey: string): string {
  return isBuyerCsvV3ActiveNiche(nicheKey)
    ? BUYER_CSV_V4_FIELD_SCHEMA_VERSION
    : BUYER_CSV_V2_FIELD_SCHEMA_VERSION;
}
export const BUYER_CSV_FORMAT = "csv_v1";
/** @deprecated Prefer BUYER_CSV_BASE_COLUMNS / buyerCsvColumnsForNiche — kept for v1 contract tests. */
export const BUYER_CSV_COLUMNS = [
  "first_name",
  "last_name",
  "phone",
  "email",
  "state",
  "lead_date",
  "niche",
] as const;
export const SPREADSHEET_DELIVERY_CONFIRM_PHRASE = "MARK SPREADSHEET DELIVERED";
export const SPREADSHEET_DELIVERY_EVIDENCE_NOTE = "MANUAL SPREADSHEET DELIVERY RECORDED";

export type BuyerCsvColumn = (typeof BUYER_CSV_COLUMNS)[number];

const EXPORTABLE_ALLOCATION_STATUSES: LeadAllocationStatus[] = [
  "reserved",
  "delivering",
  "committed",
];

/**
 * Budget for the package insert only. The fat allocation read and CSV build
 * run before this interactive transaction. 5s is Prisma's default; LO-1075
 * expired it at 5017ms and 5284ms while CSV CPU still sat inside the callback.
 * The locked identity check plus one insert stays inside this budget.
 */
const BUYER_CSV_COMMIT_TRANSACTION_TIMEOUT_MS = 5_000;

export type BuyerCsvRow = Record<string, string>;

export type BuyerCsvExportPackageMetadata = {
  schema: "buyer_csv_export_metadata_v1";
  fieldSchemaVersion: string;
  niche: string;
  commerceAgeBucketKey: string | null;
  pricingVersion: string | null;
  unitPriceCents: number | null;
  requestedQuantity: number | null;
  selectedRowCount: number;
  columns: string[];
  constituentUnitPriceCents?: Record<string, number> | null;
  priceReviewedAt?: string | null;
  priceReviewedBy?: string | null;
  pricingNote?: string | null;
  deliveredConstituentCounts?: { COMMERCE_6_9_MO: number; COMMERCE_9_12_MO: number };
  deliveredChargeCents?: number;
  chargeBasis?: "delivered_quantity_times_reviewed_constituent_rate";
};

export type BuyerCsvExportPreview = {
  ok: true;
  orderId: string;
  clientAccountId: string;
  orderNumber: string;
  rowCount: number;
  allocationIds: string[];
  fieldSchemaVersion: string;
  contentSha256: string;
  columns: readonly string[];
  niche: string;
  optionalFieldCoverage: OptionalFieldCoverage;
};

export type BuyerCsvExportCommitResult =
  | {
      ok: true;
      exportId: string;
      orderId: string;
      clientAccountId: string;
      orderNumber: string;
      rowCount: number;
      allocationIds: string[];
      fieldSchemaVersion: string;
      contentSha256: string;
      filename: string;
      idempotentReplay: boolean;
      metadata?: BuyerCsvExportPackageMetadata;
    }
  | {
      ok: false;
      code:
        | "feature_disabled"
        | "order_not_found"
        | "no_exportable_allocations"
        | "row_count_mismatch"
        | "idempotency_conflict"
        | "forbidden_column"
        | "mixed_niche_export"
        | "availability_interest_only"
        | "operator_review_pending"
        | "operator_review_rejected_allocation"
        | "reviewed_price_required"
        | "union_price_invalid"
        | "union_delivered_age_mismatch"
        | "export_snapshot_changed"
        | typeof BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED
        | typeof BUYER_EXPORT_AGE_REQUIRED
        | typeof BUYER_EXPORT_QUALITY_REQUIRED;
      details?: Record<string, unknown>;
    };

/**
 * Fail-closed export guard. A life-insurance buyer spreadsheet must carry Age
 * for every row, so an allocation whose consumer age is missing, unusable, or
 * over the maximum sellable age blocks both preview and commit. Details are
 * aggregate counts only — never payloads or identities.
 */
export const BUYER_EXPORT_AGE_REQUIRED = "buyer_export_age_required";
export const BUYER_EXPORT_QUALITY_REQUIRED = "buyer_export_quality_required";
export const BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED =
  "buyer_export_aged_sale_intake_required";

export type BuyerExportAgedSaleIntakeViolationCounts = {
  rowCount: number;
  ineligibleCount: number;
  missingTimestampCount: number;
};

export type BuyerExportQualityViolationCounts = {
  rowCount: number;
  phoneMissing: number;
  phoneTruncated: number;
  phoneOverlong: number;
  phoneStructurallyInvalid: number;
  nameHasDigits: number;
  otherBuyerReady: number;
  nameReviewFlagged: number;
};

export type BuyerExportAgeViolationCounts = {
  rowCount: number;
  ageMissing: number;
  ageInvalid: number;
  ageOverMaximum: number;
};

export function isPplCsvExportEnabled(): boolean {
  return process.env.SA360_PPL_CSV_EXPORT_ENABLED === "true";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function csvEscapeColumn(column: string, value: string): string {
  if (column === "phone") return csvEscapePhoneAsText(value);
  return csvEscape(value);
}

export function assertBuyerCsvColumns(columns: string[]): void {
  const allowed = new Set<string>(BUYER_CSV_COLUMNS);
  for (const column of columns) {
    if (!allowed.has(column)) {
      throw new Error(`forbidden_column:${column}`);
    }
  }
}

export function assertBuyerCsvV2Columns(columns: string[], nicheKey: string): void {
  const allowed = new Set(buyerCsvColumnsForNiche(nicheKey));
  for (const column of columns) {
    if (!allowed.has(column)) {
      throw new Error(`forbidden_column:${column}`);
    }
  }
}

export function assertBuyerCsvV3Columns(columns: string[], nicheKey: string): void {
  const allowed = new Set(buyerCsvV3ColumnsForNiche(nicheKey));
  for (const column of columns) {
    if (!allowed.has(column)) {
      throw new Error(`forbidden_column:${column}`);
    }
  }
}

export function leadDateOnlyUtc(generatedAt: Date): string {
  return generatedAt.toISOString().slice(0, 10);
}

/**
 * Legacy v1 seven-column extractor (historical contract).
 *
 * `normalizedState` is the already-canonicalized `LeadInventoryItem` column. It
 * wins over the payload when supplied so the buyer sees `GA` rather than
 * `Georgia`, `n c`, or `Macon Georgia`. The source payload is never mutated.
 */
export function extractBuyerCsvFields(input: {
  normalizedPayloadJson: unknown;
  generatedAt: Date;
  nicheKey: string;
  normalizedState?: string | null;
}): Record<BuyerCsvColumn, string> {
  const payload = asRecord(input.normalizedPayloadJson) ?? {};
  const contact = asRecord(payload.contact) ?? {};
  const identity = readNormalizedLeadIdentity(input.normalizedPayloadJson);

  return {
    first_name: readString(contact.first_name, contact.firstName, payload.first_name, payload.firstName),
    last_name: readString(contact.last_name, contact.lastName, payload.last_name, payload.lastName),
    phone: formatBuyerPhoneSpreadsheetText(
      identity?.phoneE164 ?? readString(contact.phone_e164, contact.phone, payload.phone)
    ),
    email: identity?.email ?? readString(contact.email, payload.email),
    state:
      readString(input.normalizedState) ||
      identity?.state ||
      readString(contact.state, payload.state, payload.stateCode),
    lead_date: leadDateOnlyUtc(input.generatedAt),
    niche: input.nicheKey.trim(),
  };
}

/** buyer_csv_v2 extractor — base + optional niche allowlist; blanks never fail. */
export function extractBuyerCsvV2Fields(input: {
  normalizedPayloadJson: unknown;
  generatedAt: Date;
  nicheKey: string;
  normalizedState?: string | null;
}): BuyerCsvRow {
  const base = extractBuyerCsvFields(input);
  const optional = readOptionalBuyerSalesContextFields(input.normalizedPayloadJson);
  const row: BuyerCsvRow = {
    ...base,
    beneficiary: optional.beneficiary,
    coverage_amount: optional.coverage_amount,
  };
  for (const column of nicheSpecificColumnsFor(input.nicheKey)) {
    row[column] = optional[column as keyof typeof optional] ?? "";
  }
  return row;
}

/**
 * buyer_csv_v3 extractor — v2 identity + zip + consumer_age.
 *
 * `age` prefers `resolvedAge`, which callers compute once through the canonical
 * fulfillment policy so an age stored outside the canonical nest still
 * exports. Without it the canonical cell is used, as before. A date of birth is
 * never exported.
 */
export function extractBuyerCsvV3Fields(input: {
  normalizedPayloadJson: unknown;
  generatedAt: Date;
  nicheKey: string;
  normalizedState?: string | null;
  resolvedAge?: string;
}): BuyerCsvRow {
  const v2 = extractBuyerCsvV2Fields(input);
  const zipAndAge = readBuyerCsvV3ZipAndAge(input.normalizedPayloadJson);
  const optional = readOptionalBuyerSalesContextFields(input.normalizedPayloadJson);
  const row: BuyerCsvRow = {
    ...v2,
    zip: zipAndAge.zip,
    age: input.resolvedAge ?? zipAndAge.age,
  };
  for (const column of nicheSpecificV3ColumnsFor(input.nicheKey)) {
    row[column] = optional[column as keyof typeof optional] ?? row[column] ?? "";
  }
  return row;
}

export function serializeBuyerCsv(rows: Array<Record<BuyerCsvColumn, string>>): string {
  assertBuyerCsvColumns([...BUYER_CSV_COLUMNS]);
  const lines = [BUYER_CSV_COLUMNS.join(",")];
  for (const row of rows) {
    lines.push(BUYER_CSV_COLUMNS.map((column) => csvEscapeColumn(column, row[column] ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function serializeBuyerCsvV2(rows: BuyerCsvRow[], nicheKey: string): string {
  const columns = buyerCsvColumnsForNiche(nicheKey);
  assertBuyerCsvV2Columns(columns, nicheKey);
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscapeColumn(column, row[column] ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function serializeBuyerCsvV3(rows: BuyerCsvRow[], nicheKey: string): string {
  const columns = buyerCsvV3ColumnsForNiche(nicheKey);
  assertBuyerCsvV3Columns(columns, nicheKey);
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscapeColumn(column, row[column] ?? "")).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function parseStatesJson(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function filenameForExport(input: {
  clientDisplayName?: string | null;
  clientAccountId: string;
  orderNumber: string;
  nicheKey: string;
  statesJson?: unknown;
  commerceAgeBucketKey?: string | null;
  rowCount: number;
}): string {
  return buildOperatorBuyerCsvFilename({
    clientDisplayName: input.clientDisplayName,
    clientAccountId: input.clientAccountId,
    orderNumber: input.orderNumber,
    nicheKey: input.nicheKey,
    states: parseStatesJson(input.statesJson),
    commerceAgeBucketKey: input.commerceAgeBucketKey,
    rowCount: input.rowCount,
  });
}

type ExportableAllocation = {
  id: string;
  status: LeadAllocationStatus;
  sourceLeadEventId: string;
  leadInventoryItemId: string | null;
  updatedAt?: Date;
  sourceLeadEvent: {
    receivedAt: Date;
    updatedAt?: Date;
    normalizedPayloadJson: Prisma.JsonValue;
    rawPayloadJson: Prisma.JsonValue;
    enrichmentMetadataJson: Prisma.JsonValue;
  };
  leadInventoryItem: {
    id: string;
    generatedAt: Date;
    nicheKey: string;
    status: string;
    normalizedState: string;
    updatedAt?: Date;
    metadataJson: Prisma.JsonValue;
  } | null;
};

async function loadExportableAllocations(
  orderId: string,
  db: PrismaClient
): Promise<{
  order: {
    id: string;
    clientAccountId: string;
    clientDisplayName: string | null;
    orderNumber: string;
    requestedQuantity: number | null;
    nicheKey: string;
    statesJson: Prisma.JsonValue;
    campaignType: string | null;
    notes: string | null;
  } | null;
  allocations: ExportableAllocation[];
}> {
  const order = await db.leadOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      clientAccountId: true,
      clientDisplayName: true,
      orderNumber: true,
      requestedQuantity: true,
      nicheKey: true,
      statesJson: true,
      campaignType: true,
      notes: true,
    },
  });
  if (!order) return { order: null, allocations: [] };

  const allocations = await db.leadAllocation.findMany({
    where: {
      leadOrderId: orderId,
      status: { in: EXPORTABLE_ALLOCATION_STATUSES },
      leadInventoryItemId: { not: null },
    },
    orderBy: [{ proposedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      status: true,
      sourceLeadEventId: true,
      leadInventoryItemId: true,
      updatedAt: true,
      sourceLeadEvent: {
        select: {
          receivedAt: true,
          updatedAt: true,
          normalizedPayloadJson: true,
          rawPayloadJson: true,
          enrichmentMetadataJson: true,
        },
      },
      leadInventoryItem: {
        select: {
          id: true,
          generatedAt: true,
          nicheKey: true,
          status: true,
          normalizedState: true,
          updatedAt: true,
          metadataJson: true,
        },
      },
    },
  });

  return { order, allocations: allocations as ExportableAllocation[] };
}

type ExportSnapshotRow = {
  id: string;
  status: string;
  leadInventoryItemId: string | null;
  updatedAt?: Date | null;
  sourceLeadEvent: { receivedAt?: Date | null; updatedAt?: Date | null };
  leadInventoryItem: {
    status: string;
    generatedAt: Date;
    nicheKey: string;
    normalizedState: string;
    updatedAt?: Date | null;
  } | null;
};

function isoInstant(value: Date | null | undefined): string {
  if (!value) return "";
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? "" : new Date(time).toISOString();
}

/** Scalar identity of the rows whose JSON was turned into CSV bytes. */
function exportAllocationSnapshot(rows: ExportSnapshotRow[]): string {
  return sha256Hex(
    rows
      .map((row) =>
        [
          row.id,
          row.status,
          row.leadInventoryItemId ?? "",
          row.leadInventoryItem?.status ?? "",
          isoInstant(row.leadInventoryItem?.generatedAt),
          row.leadInventoryItem?.nicheKey ?? "",
          row.leadInventoryItem?.normalizedState ?? "",
          isoInstant(row.updatedAt),
          isoInstant(row.sourceLeadEvent?.receivedAt),
          isoInstant(row.sourceLeadEvent?.updatedAt),
          isoInstant(row.leadInventoryItem?.updatedAt),
        ].join("\u001f")
      )
      .join("\n")
  );
}

function exportOrderSnapshot(order: {
  clientAccountId: string;
  nicheKey: string;
  notes?: string | null;
  requestedQuantity?: number | null;
  campaignType?: string | null;
  statesJson?: Prisma.JsonValue;
}): string {
  return sha256Hex(
    JSON.stringify({
      clientAccountId: order.clientAccountId,
      nicheKey: order.nicheKey,
      notes: order.notes ?? null,
      requestedQuantity: order.requestedQuantity ?? null,
      campaignType: order.campaignType ?? null,
      statesJson: order.statesJson ?? null,
    })
  );
}

async function loadExportAllocationIdentity(orderId: string, db: PrismaClient): Promise<ExportSnapshotRow[]> {
  return db.leadAllocation.findMany({
    where: {
      leadOrderId: orderId,
      status: { in: EXPORTABLE_ALLOCATION_STATUSES },
      leadInventoryItemId: { not: null },
    },
    orderBy: [{ proposedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      status: true,
      leadInventoryItemId: true,
      updatedAt: true,
      sourceLeadEvent: { select: { receivedAt: true, updatedAt: true } },
      leadInventoryItem: {
        select: {
          status: true,
          generatedAt: true,
          nicheKey: true,
          normalizedState: true,
          updatedAt: true,
        },
      },
    },
  });
}

async function lockExportableAllocations(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  if (typeof tx.$queryRaw !== "function") return;
  await tx.$queryRaw`
    SELECT id
    FROM "LeadAllocation"
    WHERE "leadOrderId" = ${orderId}
      AND status::text IN ('reserved', 'delivering', 'committed')
      AND "leadInventoryItemId" IS NOT NULL
    ORDER BY id
    FOR UPDATE
  `;
}

function auditAgedSaleIntakeEligibility(
  allocations: Array<{
    sourceLeadEvent: { receivedAt: Date | null | undefined };
  }>,
  evaluatedAt: Date
): BuyerExportAgedSaleIntakeViolationCounts {
  const counts: BuyerExportAgedSaleIntakeViolationCounts = {
    rowCount: allocations.length,
    ineligibleCount: 0,
    missingTimestampCount: 0,
  };
  for (const allocation of allocations) {
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: allocation.sourceLeadEvent.receivedAt,
      evaluatedAt,
    });
    if (result.eligible) continue;
    counts.ineligibleCount += 1;
    if (result.reason === "first_sa360_entry_missing") {
      counts.missingTimestampCount += 1;
    }
  }
  return counts;
}

function hasAgedSaleIntakeViolation(
  counts: BuyerExportAgedSaleIntakeViolationCounts
): boolean {
  return counts.ineligibleCount > 0;
}

/**
 * Consumer age for one exportable allocation, resolved from the same sources
 * the reservation commit checked.
 */
function exportConsumerAgeFor(
  allocation: ExportableAllocation,
  evaluatedAt: Date
): ReturnType<typeof readBuyerCsvExportConsumerAge> {
  return readBuyerCsvExportConsumerAge({
    normalizedPayloadJson: allocation.sourceLeadEvent.normalizedPayloadJson,
    rawPayloadJson: allocation.sourceLeadEvent.rawPayloadJson,
    metadataJson: allocation.leadInventoryItem?.metadataJson,
    enrichmentMetadataJson: allocation.sourceLeadEvent.enrichmentMetadataJson,
    evaluatedAt,
  });
}

function emptyAgeViolationCounts(): BuyerExportAgeViolationCounts {
  return { rowCount: 0, ageMissing: 0, ageInvalid: 0, ageOverMaximum: 0 };
}

function countAgeViolation(
  counts: BuyerExportAgeViolationCounts,
  status: ResolvedConsumerAge["status"]
): void {
  if (status === "missing") counts.ageMissing += 1;
  else if (status === "invalid") counts.ageInvalid += 1;
  else if (status === "over_maximum_age") counts.ageOverMaximum += 1;
}

function hasAgeViolation(counts: BuyerExportAgeViolationCounts): boolean {
  return counts.ageMissing + counts.ageInvalid + counts.ageOverMaximum > 0;
}

function emptyQualityViolationCounts(): BuyerExportQualityViolationCounts {
  return {
    rowCount: 0,
    phoneMissing: 0,
    phoneTruncated: 0,
    phoneOverlong: 0,
    phoneStructurallyInvalid: 0,
    nameHasDigits: 0,
    otherBuyerReady: 0,
    nameReviewFlagged: 0,
  };
}

function hasQualityViolation(counts: BuyerExportQualityViolationCounts): boolean {
  return (
    counts.phoneMissing +
      counts.phoneTruncated +
      counts.phoneOverlong +
      counts.phoneStructurallyInvalid +
      counts.nameHasDigits +
      counts.otherBuyerReady >
    0
  );
}

function auditExportBuyerReady(
  allocations: ExportableAllocation[],
  evaluatedAt: Date = new Date()
): BuyerExportQualityViolationCounts {
  const counts = emptyQualityViolationCounts();
  for (const allocation of allocations) {
    const item = allocation.leadInventoryItem;
    if (!item) continue;
    counts.rowCount += 1;
    const result = evaluatePplBuyerReadyEligibility(allocation.sourceLeadEvent.normalizedPayloadJson, {
      rawPayloadJson: allocation.sourceLeadEvent.rawPayloadJson,
      metadataJson: item.metadataJson,
      enrichmentMetadataJson: allocation.sourceLeadEvent.enrichmentMetadataJson,
      evaluatedAt,
      nicheKey: item.nicheKey,
    });
    if (result.reviewFlags.length > 0) counts.nameReviewFlagged += 1;
    if (result.ok) continue;
    const phoneOnly = result.reasons.filter((reason) => reason.startsWith("phone_"));
    const nameDigits = result.reasons.filter((reason) => reason.endsWith("_has_digits"));
    const other = result.reasons.filter(
      (reason) => !reason.startsWith("phone_") && !reason.endsWith("_has_digits") && !reason.startsWith("consumer_age_")
    );
    if (result.reasons.includes("phone_missing")) counts.phoneMissing += 1;
    if (result.reasons.includes("phone_truncated")) counts.phoneTruncated += 1;
    if (result.reasons.includes("phone_overlong")) counts.phoneOverlong += 1;
    if (result.reasons.includes("phone_structurally_invalid")) counts.phoneStructurallyInvalid += 1;
    if (nameDigits.length > 0) counts.nameHasDigits += 1;
    if (other.length > 0 || (phoneOnly.length === 0 && nameDigits.length === 0)) {
      if (other.length > 0) counts.otherBuyerReady += 1;
    }
  }
  return counts;
}

/**
 * Document-level RFC4180 tokenizer.
 *
 * Splitting on raw newlines before parsing corrupts any record whose quoted
 * free-text cell contains a line break (for example a multi-line Primary
 * Concern), which previously made a populated Age column read as blank. Quoted
 * cells may therefore contain commas, escaped quotes, CR and LF. Blank lines
 * produce no record.
 */
export function parseCsvDocument(csvContent: string): string[][] {
  const records: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;

  const endRecord = () => {
    cells.push(cell);
    records.push(cells);
    cells = [];
    cell = "";
    started = false;
  };

  for (let i = 0; i < csvContent.length; i += 1) {
    const char = csvContent[i];
    if (quoted) {
      if (char === '"') {
        if (csvContent[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      started = true;
    } else if (char === ",") {
      cells.push(cell);
      cell = "";
      started = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && csvContent[i + 1] === "\n") i += 1;
      if (started || cell.length > 0) endRecord();
    } else {
      cell += char;
      started = true;
    }
  }
  if (started || cell.length > 0) endRecord();
  return records;
}

function ageColumnIndex(header: readonly string[]): number {
  return header.findIndex(
    (cell) => cell.trim() === BUYER_CSV_CUSTOMER_HEADER_LABELS.age || cell.trim() === "age"
  );
}

/**
 * Blank Age cells in an already-persisted package's immutable bytes.
 *
 * Returns 0 for packages with no Age column at all; callers that know the
 * order niche must additionally require the column via
 * `auditPackageAgeColumn`.
 */
export function countBlankAgeCellsInCsv(csvContent: string): number {
  const records = parseCsvDocument(csvContent);
  const header = records[0];
  if (!header) return 0;
  const ageIndex = ageColumnIndex(header);
  if (ageIndex < 0) return 0;
  let blank = 0;
  for (const record of records.slice(1)) {
    if (!(record[ageIndex] ?? "").trim()) blank += 1;
  }
  return blank;
}

export type PackageAgeColumnAudit = {
  ok: boolean;
  ageColumnPresent: boolean;
  ageRequired: boolean;
  blankAgeCells: number;
};

/**
 * Release-time Age audit for already-persisted bytes.
 *
 * A life-insurance commerce package whose stored bytes carry no Age column at
 * all is refused — counting blank cells alone would let a pre-policy v2 Nurse
 * package through. Non-life-insurance packages keep their historical shape.
 */
export function auditPackageAgeColumn(
  csvContent: string,
  nicheKey: string
): PackageAgeColumnAudit {
  const records = parseCsvDocument(csvContent);
  const header = records[0] ?? [];
  const ageIndex = ageColumnIndex(header);
  const ageRequired = isLifeInsuranceCommerceNiche(nicheKey);
  if (ageIndex < 0) {
    return { ok: !ageRequired, ageColumnPresent: false, ageRequired, blankAgeCells: 0 };
  }
  let blankAgeCells = 0;
  for (const record of records.slice(1)) {
    if (!(record[ageIndex] ?? "").trim()) blankAgeCells += 1;
  }
  return { ok: blankAgeCells === 0, ageColumnPresent: true, ageRequired, blankAgeCells };
}

function exportNicheIdentity(value: string): string {
  return canonicalizeCommerceNicheKey(value) ?? normalizeBuyerNicheKey(value);
}

function resolveExportNiche(
  orderNicheKey: string,
  allocations: ExportableAllocation[]
): { ok: true; nicheKey: string } | { ok: false; code: "mixed_niche_export"; niches: string[] } {
  const niches = new Set<string>();
  niches.add(exportNicheIdentity(orderNicheKey));
  for (const allocation of allocations) {
    const itemNiche = allocation.leadInventoryItem?.nicheKey;
    if (itemNiche) niches.add(exportNicheIdentity(itemNiche));
  }
  if (niches.size > 1) {
    return { ok: false, code: "mixed_niche_export", niches: [...niches].sort() };
  }
  // Schema version follows the raw persisted order niche. Canonical commerce
  // identity is only used above to treat vet and vet_fex as one niche.
  return {
    ok: true,
    nicheKey: orderNicheKey.trim(),
  };
}

type BuiltBuyerCsv = {
  rows: BuyerCsvRow[];
  csv: string;
  contentSha256: string;
  allocationIds: string[];
  columns: string[];
  optionalFieldCoverage: OptionalFieldCoverage;
  /** Zeroed only for niches outside life-insurance commerce. */
  ageViolations: BuyerExportAgeViolationCounts;
};

function buildCsvV2FromAllocations(
  allocations: ExportableAllocation[],
  nicheKey: string,
  evaluatedAt: Date = new Date()
): BuiltBuyerCsv {
  // Defence in depth: age violations are computed for every canonical
  // life-insurance commerce niche even though v2 has no Age column to hold the
  // value. "This schema has no Age column" must never mean "the age policy
  // does not apply", so a niche that lingers on or returns to v2 still fails
  // closed instead of exporting an unknown or over-maximum age.
  const enforceAge = isLifeInsuranceCommerceNiche(nicheKey);
  const ageViolations = emptyAgeViolationCounts();
  const rows: BuyerCsvRow[] = [];
  for (const allocation of allocations) {
    const item = allocation.leadInventoryItem;
    if (!item) continue;
    if (enforceAge) {
      ageViolations.rowCount += 1;
      countAgeViolation(ageViolations, exportConsumerAgeFor(allocation, evaluatedAt).resolved.status);
    }
    rows.push(
      extractBuyerCsvV2Fields({
        normalizedPayloadJson: allocation.sourceLeadEvent.normalizedPayloadJson,
        generatedAt: item.generatedAt,
        nicheKey,
        normalizedState: item.normalizedState,
      })
    );
  }
  const columns = buyerCsvColumnsForNiche(nicheKey);
  const csv = serializeBuyerCsvV2(rows, nicheKey);
  return {
    rows,
    csv,
    contentSha256: sha256Hex(csv),
    allocationIds: allocations.map((row) => row.id),
    columns,
    optionalFieldCoverage: summarizeOptionalFieldCoverage(rows, columns),
    ageViolations,
  };
}

function buildCsvV3FromAllocations(
  allocations: ExportableAllocation[],
  nicheKey: string,
  evaluatedAt: Date = new Date()
): BuiltBuyerCsv {
  const rows: BuyerCsvRow[] = [];
  const ageViolations = emptyAgeViolationCounts();
  for (const allocation of allocations) {
    const item = allocation.leadInventoryItem;
    if (!item) continue;
    const age = exportConsumerAgeFor(allocation, evaluatedAt);
    ageViolations.rowCount += 1;
    countAgeViolation(ageViolations, age.resolved.status);
    rows.push(
      extractBuyerCsvV3Fields({
        normalizedPayloadJson: allocation.sourceLeadEvent.normalizedPayloadJson,
        generatedAt: item.generatedAt,
        nicheKey,
        normalizedState: item.normalizedState,
        resolvedAge: age.age,
      })
    );
  }
  const columns = buyerCsvV3ColumnsForNiche(nicheKey);
  const csv = serializeBuyerCsvV3(rows, nicheKey);
  return {
    rows,
    csv,
    contentSha256: sha256Hex(csv),
    allocationIds: allocations.map((row) => row.id),
    columns,
    optionalFieldCoverage: summarizeOptionalFieldCoverage(
      rows,
      columns,
      BUYER_CSV_V3_COVERAGE_COLUMNS
    ),
    ageViolations,
  };
}

/** Newest / freshest inventory generatedAt first. Ties break on allocation id. */
function sortAllocationsByGeneratedAtDesc(
  allocations: ExportableAllocation[]
): ExportableAllocation[] {
  return [...allocations].sort((a, b) => {
    const aMs = a.leadInventoryItem?.generatedAt.getTime() ?? 0;
    const bMs = b.leadInventoryItem?.generatedAt.getTime() ?? 0;
    if (aMs !== bMs) return bMs - aMs;
    return a.id.localeCompare(b.id);
  });
}

function buildCsvCustomerPresentationFromAllocations(
  allocations: ExportableAllocation[],
  nicheKey: string,
  evaluatedAt: Date = new Date()
): BuiltBuyerCsv {
  const sorted = sortAllocationsByGeneratedAtDesc(allocations);
  const rows: BuyerCsvRow[] = [];
  const ageViolations = emptyAgeViolationCounts();
  for (const allocation of sorted) {
    const item = allocation.leadInventoryItem;
    if (!item) continue;
    const age = exportConsumerAgeFor(allocation, evaluatedAt);
    ageViolations.rowCount += 1;
    countAgeViolation(ageViolations, age.resolved.status);
    rows.push(
      extractBuyerCsvV3Fields({
        normalizedPayloadJson: allocation.sourceLeadEvent.normalizedPayloadJson,
        generatedAt: item.generatedAt,
        nicheKey,
        normalizedState: item.normalizedState,
        resolvedAge: age.age,
      })
    );
  }
  const presented = presentBuyerCsvCustomerPackage(rows, nicheKey);
  return {
    rows,
    csv: presented.csv,
    contentSha256: sha256Hex(presented.csv),
    allocationIds: sorted.map((row) => row.id),
    columns: presented.headers,
    optionalFieldCoverage: summarizeOptionalFieldCoverage(
      rows,
      presented.columnKeys,
      BUYER_CSV_V3_COVERAGE_COLUMNS
    ),
    ageViolations,
  };
}

function buildCsvForActiveSchema(
  allocations: ExportableAllocation[],
  nicheKey: string,
  evaluatedAt: Date = new Date()
) {
  if (isBuyerCsvV3ActiveNiche(nicheKey)) {
    return {
      ...buildCsvCustomerPresentationFromAllocations(allocations, nicheKey, evaluatedAt),
      fieldSchemaVersion: BUYER_CSV_V4_FIELD_SCHEMA_VERSION,
    };
  }
  return {
    ...buildCsvV2FromAllocations(allocations, nicheKey, evaluatedAt),
    fieldSchemaVersion: BUYER_CSV_V2_FIELD_SCHEMA_VERSION,
  };
}

async function portalAgeUnionExportGate(
  orderId: string,
  db: PrismaClient
): Promise<
  | { ok: true; assessment: PortalAgeUnionReleaseAssessment }
  | { ok: false; code: "reviewed_price_required" | "union_price_invalid" }
> {
  if (!db.leadOrderLine?.findMany) {
    return { ok: true, assessment: { status: "not_union" } };
  }
  const lines = await db.leadOrderLine.findMany({
    where: { leadOrderId: orderId },
    orderBy: { lineNumber: "asc" },
  });
  const assessment = assessPortalAgeUnionRelease(lines);
  if (assessment.status === "invalid_price" || assessment.status === "review_required") {
    return { ok: false, code: assessment.code };
  }
  return { ok: true, assessment };
}

function unionDeliveredChargeGate(
  assessment: PortalAgeUnionReleaseAssessment,
  allocations: Array<{ leadInventoryItem: { generatedAt: Date } | null }>,
  evaluatedAt: Date
):
  | { ok: true; charge: Extract<PortalAgeUnionDeliveredCharge, { ok: true }> | null }
  | { ok: false; code: "union_delivered_age_mismatch"; details: { outsideCount: number } } {
  if (assessment.status !== "reviewed") return { ok: true, charge: null };
  const quoted = quotePortalAgeUnionDeliveredCharge({
    generatedAts: allocations.map((row) => row.leadInventoryItem?.generatedAt ?? null),
    constituentUnitPriceCents: assessment.constituentUnitPriceCents,
    evaluatedAt,
  });
  if (!quoted.ok) {
    return { ok: false, code: quoted.code, details: { outsideCount: quoted.outsideCount } };
  }
  return { ok: true, charge: quoted };
}

async function buildExportMetadata(input: {
  orderId: string;
  nicheKey: string;
  columns: string[];
  rowCount: number;
  requestedQuantity: number | null;
  fieldSchemaVersion: string;
  db: PrismaClient;
  unionAssessment: PortalAgeUnionReleaseAssessment;
  deliveredCharge: Extract<PortalAgeUnionDeliveredCharge, { ok: true }> | null;
}): Promise<BuyerCsvExportPackageMetadata> {
  const priced = await loadPricedPplOrderLine(input.orderId, input.db);
  const reviewed = input.unionAssessment.status === "reviewed" ? input.unionAssessment : null;
  return {
    schema: "buyer_csv_export_metadata_v1",
    fieldSchemaVersion: input.fieldSchemaVersion,
    niche: input.nicheKey,
    commerceAgeBucketKey: reviewed?.commerceAgeBucketKey ?? priced?.commerceAgeBucketKey ?? null,
    pricingVersion: reviewed ? null : priced?.pricingVersion ?? null,
    unitPriceCents: reviewed ? null : priced?.unitPriceCents ?? null,
    requestedQuantity: priced?.requestedQuantity ?? reviewed?.line.requestedQuantity ?? input.requestedQuantity,
    selectedRowCount: input.rowCount,
    columns: input.columns,
    ...(reviewed
      ? {
          constituentUnitPriceCents: reviewed.constituentUnitPriceCents,
          priceReviewedAt: reviewed.priceReviewedAt,
          priceReviewedBy: reviewed.priceReviewedBy,
          pricingNote: "constituent_catalog_prices_differ" as const,
          ...(input.deliveredCharge
            ? {
                deliveredConstituentCounts: input.deliveredCharge.deliveredConstituentCounts,
                deliveredChargeCents: input.deliveredCharge.deliveredChargeCents,
                chargeBasis: input.deliveredCharge.chargeBasis,
              }
            : {}),
        }
      : {}),
  };
}

export async function previewBuyerCsvExport(
  input: { orderId: string },
  db: PrismaClient = prisma
): Promise<BuyerCsvExportPreview | BuyerCsvExportCommitResult> {
  if (!isPplCsvExportEnabled()) {
    return { ok: false, code: "feature_disabled" };
  }

  const { order, allocations: loaded } = await loadExportableAllocations(input.orderId.trim(), db);
  if (!order) return { ok: false, code: "order_not_found" };
  if (agedPplFulfillmentBlocker(order)) {
    return { ok: false, code: "availability_interest_only" };
  }
  const unionGate = await portalAgeUnionExportGate(order.id, db);
  if (!unionGate.ok) return { ok: false, code: unionGate.code };
  const reviewGate = await assertOperatorReviewAllowsExport(
    order.id,
    loaded.map((row) => row.id),
    db
  );
  if (!reviewGate.ok) return { ok: false, code: reviewGate.code };
  const allowed = new Set(reviewGate.exportableAllocationIds);
  const allocations = loaded.filter((row) => allowed.has(row.id));
  if (allocations.length === 0) {
    return { ok: false, code: "no_exportable_allocations" };
  }

  const niche = resolveExportNiche(order.nicheKey, allocations);
  if (!niche.ok) {
    return {
      ok: false,
      code: "mixed_niche_export",
      details: { niches: niche.niches },
    };
  }

  const evaluatedAt = new Date();
  const intakeAudit = auditAgedSaleIntakeEligibility(allocations, evaluatedAt);
  if (hasAgedSaleIntakeViolation(intakeAudit)) {
    return {
      ok: false,
      code: BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED,
      details: { ...intakeAudit },
    };
  }
  const built = buildCsvForActiveSchema(allocations, niche.nicheKey, evaluatedAt);
  if (built.rows.length !== allocations.length) {
    return {
      ok: false,
      code: "row_count_mismatch",
      details: { expected: allocations.length, actual: built.rows.length },
    };
  }
  if (hasAgeViolation(built.ageViolations)) {
    return { ok: false, code: BUYER_EXPORT_AGE_REQUIRED, details: { ...built.ageViolations } };
  }
  const deliveredCharge = unionDeliveredChargeGate(unionGate.assessment, allocations, evaluatedAt);
  if (!deliveredCharge.ok) return { ok: false, code: deliveredCharge.code, details: deliveredCharge.details };
  if (isLifeInsuranceCommerceNiche(niche.nicheKey)) {
    const quality = auditExportBuyerReady(allocations);
    if (hasQualityViolation(quality)) {
      return { ok: false, code: BUYER_EXPORT_QUALITY_REQUIRED, details: { ...quality } };
    }
  }

  return {
    ok: true,
    orderId: order.id,
    clientAccountId: order.clientAccountId,
    orderNumber: order.orderNumber,
    rowCount: built.rows.length,
    allocationIds: built.allocationIds,
    fieldSchemaVersion: built.fieldSchemaVersion,
    contentSha256: built.contentSha256,
    columns: built.columns,
    niche: niche.nicheKey,
    optionalFieldCoverage: built.optionalFieldCoverage,
  };
}

export async function commitBuyerCsvExport(
  input: {
    orderId: string;
    idempotencyKey: string;
    createdBy?: string | null;
  },
  db: PrismaClient = prisma
): Promise<BuyerCsvExportCommitResult> {
  if (!isPplCsvExportEnabled()) {
    return { ok: false, code: "feature_disabled" };
  }

  const orderId = input.orderId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    return { ok: false, code: "idempotency_conflict", details: { reason: "missing_key" } };
  }

  const existing = await db.leadDeliveryExportPackage.findUnique({
    where: { idempotencyKey },
  });
  if (existing) {
    // Replay returns the stored package and does not insert another dispatch intent.
    if (existing.leadOrderId !== orderId) {
      return {
        ok: false,
        code: "idempotency_conflict",
        details: { reason: "key_bound_to_other_order", existingOrderId: existing.leadOrderId },
      };
    }
    const replayOrder = await db.leadOrder.findUnique({
      where: { id: existing.leadOrderId },
      select: {
        orderNumber: true,
        clientDisplayName: true,
        nicheKey: true,
        statesJson: true,
      },
    });
    const replayMetadata = asRecord(existing.metadataJson) as BuyerCsvExportPackageMetadata | undefined;
    const orderNumber = replayOrder?.orderNumber ?? "unknown";
    return {
      ok: true,
      exportId: existing.id,
      orderId: existing.leadOrderId,
      clientAccountId: existing.clientAccountId,
      orderNumber,
      rowCount: existing.rowCount,
      allocationIds: Array.isArray(existing.allocationIdsJson)
        ? (existing.allocationIdsJson as string[])
        : [],
      fieldSchemaVersion: existing.fieldSchemaVersion,
      contentSha256: existing.contentSha256,
      filename: filenameForExport({
        clientDisplayName: replayOrder?.clientDisplayName,
        clientAccountId: existing.clientAccountId,
        orderNumber,
        nicheKey: replayMetadata?.niche ?? replayOrder?.nicheKey ?? "niche",
        statesJson: replayOrder?.statesJson,
        commerceAgeBucketKey: replayMetadata?.commerceAgeBucketKey ?? null,
        rowCount: existing.rowCount,
      }),
      idempotentReplay: true,
      metadata: replayMetadata,
    };
  }

  const prepareStarted = Date.now();
  const { order, allocations: loaded } = await loadExportableAllocations(orderId, db);
  if (!order) return { ok: false, code: "order_not_found" };
  if (agedPplFulfillmentBlocker(order)) {
    return { ok: false, code: "availability_interest_only" };
  }
  const unionGate = await portalAgeUnionExportGate(order.id, db);
  if (!unionGate.ok) return { ok: false, code: unionGate.code };
  const reviewGate = await assertOperatorReviewAllowsExport(
    order.id,
    loaded.map((row) => row.id),
    db
  );
  if (!reviewGate.ok) return { ok: false, code: reviewGate.code };
  const allowed = new Set(reviewGate.exportableAllocationIds);
  const allocations = loaded.filter((row) => allowed.has(row.id));
  if (allocations.length === 0) {
    return { ok: false, code: "no_exportable_allocations" };
  }

  const niche = resolveExportNiche(order.nicheKey, allocations);
  if (!niche.ok) {
    return {
      ok: false,
      code: "mixed_niche_export",
      details: { niches: niche.niches },
    };
  }

  const evaluatedAt = new Date();
  const intakeAudit = auditAgedSaleIntakeEligibility(allocations, evaluatedAt);
  if (hasAgedSaleIntakeViolation(intakeAudit)) {
    return {
      ok: false,
      code: BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED,
      details: { ...intakeAudit },
    };
  }
  const built = buildCsvForActiveSchema(allocations, niche.nicheKey, evaluatedAt);
  if (built.rows.length !== allocations.length) {
    return {
      ok: false,
      code: "row_count_mismatch",
      details: { expected: allocations.length, actual: built.rows.length },
    };
  }
  // Age is resolved in this commit, before the package insert, so a package
  // cannot be stored with a blank or wrong Age cell even if preview passed.
  // The insert transaction then locks the same rows and refuses to persist
  // when their scalar snapshot no longer matches these bytes.
  if (hasAgeViolation(built.ageViolations)) {
    return {
      ok: false,
      code: BUYER_EXPORT_AGE_REQUIRED,
      details: { ...built.ageViolations },
    };
  }
  if (isLifeInsuranceCommerceNiche(niche.nicheKey)) {
    const quality = auditExportBuyerReady(allocations);
    if (hasQualityViolation(quality)) {
      return {
        ok: false,
        code: BUYER_EXPORT_QUALITY_REQUIRED,
        details: { ...quality },
      };
    }
  }
  const deliveredCharge = unionDeliveredChargeGate(unionGate.assessment, allocations, evaluatedAt);
  if (!deliveredCharge.ok) {
    return {
      ok: false,
      code: deliveredCharge.code,
      details: deliveredCharge.details,
    };
  }
  const prepareMs = Date.now() - prepareStarted;
  const allocationSnapshot = exportAllocationSnapshot(allocations);
  const orderSnapshot = exportOrderSnapshot(order);

  const transactionStarted = Date.now();
  let recorded: BuyerCsvExportCommitResult;
  try {
    recorded = await db.$transaction(
      async (tx) => {
        await lockExportableAllocations(tx, order.id);
        const fresh = await tx.leadOrder.findUnique({
          where: { id: order.id },
          select: {
            id: true,
            clientAccountId: true,
            clientDisplayName: true,
            orderNumber: true,
            requestedQuantity: true,
            nicheKey: true,
            statesJson: true,
            campaignType: true,
            notes: true,
          },
        });
        if (!fresh) return { ok: false as const, code: "order_not_found" as const };
        if (agedPplFulfillmentBlocker(fresh)) {
          return { ok: false as const, code: "availability_interest_only" as const };
        }
        if (exportOrderSnapshot(fresh) !== orderSnapshot) {
          return { ok: false as const, code: "export_snapshot_changed" as const };
        }
        const identity = await loadExportAllocationIdentity(order.id, tx as unknown as PrismaClient);
        const lockedReview = await assertOperatorReviewAllowsExport(
          order.id,
          identity.map((row) => row.id),
          tx as unknown as PrismaClient
        );
        if (!lockedReview.ok) return { ok: false as const, code: lockedReview.code };
        const lockedAllowed = new Set(lockedReview.exportableAllocationIds);
        const locked = identity.filter((row) => lockedAllowed.has(row.id));
        if (exportAllocationSnapshot(locked) !== allocationSnapshot) {
          return { ok: false as const, code: "export_snapshot_changed" as const };
        }
        const lockedUnion = await portalAgeUnionExportGate(order.id, tx as unknown as PrismaClient);
        if (!lockedUnion.ok) return { ok: false as const, code: lockedUnion.code };
        const lockedCharge = unionDeliveredChargeGate(lockedUnion.assessment, locked, evaluatedAt);
        if (!lockedCharge.ok) {
          return {
            ok: false as const,
            code: lockedCharge.code,
            details: lockedCharge.details,
          };
        }
        const metadata = await buildExportMetadata({
          orderId: order.id,
          nicheKey: niche.nicheKey,
          columns: built.columns,
          rowCount: built.rows.length,
          requestedQuantity: fresh.requestedQuantity,
          fieldSchemaVersion: built.fieldSchemaVersion,
          db: tx as unknown as PrismaClient,
          unionAssessment: lockedUnion.assessment,
          deliveredCharge: lockedCharge.charge,
        });

        // The only write. BuyerDeliveredIdentity, inventory commit, and the aged
        // Sheets intent happen exclusively via markSpreadsheetDelivered.
        const packageRow = await tx.leadDeliveryExportPackage.create({
          data: {
            leadOrderId: fresh.id,
            clientAccountId: fresh.clientAccountId,
            format: BUYER_CSV_FORMAT,
            rowCount: built.rows.length,
            contentSha256: built.contentSha256,
            idempotencyKey,
            fieldSchemaVersion: built.fieldSchemaVersion,
            allocationIdsJson: built.allocationIds,
            csvContent: built.csv,
            metadataJson: metadata,
            createdBy: input.createdBy?.trim() || null,
          },
        });

        return {
          ok: true as const,
          exportId: packageRow.id,
          orderId: fresh.id,
          clientAccountId: fresh.clientAccountId,
          orderNumber: fresh.orderNumber,
          rowCount: built.rows.length,
          allocationIds: built.allocationIds,
          fieldSchemaVersion: built.fieldSchemaVersion,
          contentSha256: built.contentSha256,
          filename: filenameForExport({
            clientDisplayName: fresh.clientDisplayName,
            clientAccountId: fresh.clientAccountId,
            orderNumber: fresh.orderNumber,
            nicheKey: metadata.niche,
            statesJson: fresh.statesJson,
            commerceAgeBucketKey: metadata.commerceAgeBucketKey,
            rowCount: built.rows.length,
          }),
          idempotentReplay: false,
          metadata,
        };
      },
      { maxWait: 5_000, timeout: BUYER_CSV_COMMIT_TRANSACTION_TIMEOUT_MS }
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const raced = await db.leadDeliveryExportPackage.findUnique({ where: { idempotencyKey } });
      if (raced) {
        if (raced.leadOrderId !== orderId) {
          return {
            ok: false,
            code: "idempotency_conflict",
            details: { reason: "key_bound_to_other_order", existingOrderId: raced.leadOrderId },
          };
        }
        const replayOrder = await db.leadOrder.findUnique({
          where: { id: raced.leadOrderId },
          select: {
            orderNumber: true,
            clientDisplayName: true,
            nicheKey: true,
            statesJson: true,
          },
        });
        const replayMetadata = asRecord(raced.metadataJson) as BuyerCsvExportPackageMetadata | undefined;
        const orderNumber = replayOrder?.orderNumber ?? "unknown";
        return {
          ok: true,
          exportId: raced.id,
          orderId: raced.leadOrderId,
          clientAccountId: raced.clientAccountId,
          orderNumber,
          rowCount: raced.rowCount,
          allocationIds: Array.isArray(raced.allocationIdsJson)
            ? (raced.allocationIdsJson as string[])
            : [],
          fieldSchemaVersion: raced.fieldSchemaVersion,
          contentSha256: raced.contentSha256,
          filename: filenameForExport({
            clientDisplayName: replayOrder?.clientDisplayName,
            clientAccountId: raced.clientAccountId,
            orderNumber,
            nicheKey: replayMetadata?.niche ?? replayOrder?.nicheKey ?? "niche",
            statesJson: replayOrder?.statesJson,
            commerceAgeBucketKey: replayMetadata?.commerceAgeBucketKey ?? null,
            rowCount: raced.rowCount,
          }),
          idempotentReplay: true,
          metadata: replayMetadata,
        };
      }
    }
    throw err;
  }
  logger.info("buyer_csv_export.commit_timing", {
    orderId: order.id,
    rowCount: built.rows.length,
    prepareMs,
    transactionMs: Date.now() - transactionStarted,
    outcome: recorded.ok ? "stored" : recorded.code,
  });
  return recorded;
}

export async function getBuyerCsvExportDownload(
  exportId: string,
  db: PrismaClient = prisma
): Promise<
  | {
      ok: true;
      filename: string;
      contentType: string;
      contentSha256: string;
      csv: string;
      spreadsheetDelivered: boolean;
      fieldSchemaVersion: string;
    }
  | { ok: false; code: "feature_disabled" | "export_not_found" }
> {
  if (!isPplCsvExportEnabled()) {
    return { ok: false, code: "feature_disabled" };
  }

  const packageRow = await db.leadDeliveryExportPackage.findUnique({
    where: { id: exportId.trim() },
    include: {
      leadOrder: {
        select: {
          orderNumber: true,
          clientDisplayName: true,
          nicheKey: true,
          statesJson: true,
        },
      },
    },
  });
  if (!packageRow) return { ok: false, code: "export_not_found" };

  const downloadMetadata = asRecord(packageRow.metadataJson) as
    | BuyerCsvExportPackageMetadata
    | undefined;

  return {
    ok: true,
    filename: filenameForExport({
      clientDisplayName: packageRow.leadOrder.clientDisplayName,
      clientAccountId: packageRow.clientAccountId,
      orderNumber: packageRow.leadOrder.orderNumber,
      nicheKey: downloadMetadata?.niche ?? packageRow.leadOrder.nicheKey,
      statesJson: packageRow.leadOrder.statesJson,
      commerceAgeBucketKey: downloadMetadata?.commerceAgeBucketKey ?? null,
      rowCount: packageRow.rowCount,
    }),
    contentType: "text/csv; charset=utf-8",
    contentSha256: packageRow.contentSha256,
    csv: packageRow.csvContent,
    // Download alone never claims delivery.
    spreadsheetDelivered: packageRow.spreadsheetDeliveredAt != null,
    fieldSchemaVersion: packageRow.fieldSchemaVersion,
  };
}

export type SpreadsheetDeliveryResult =
  | {
      ok: true;
      exportId: string;
      orderId: string;
      clientAccountId: string;
      contentSha256: string;
      allocationIds: string[];
      identityCount: number;
      evidenceNote: string;
      deliveredAt: string;
      deliveredBy: string | null;
      idempotentReplay: boolean;
      externalWriteOccurred: false;
      customerNotification?: CustomerNotificationView;
    }
  | {
      ok: false;
      code:
        | "feature_disabled"
        | "export_not_found"
        | "confirmation_required"
        | "idempotency_conflict"
        | "allocations_missing"
        | "release_row_count"
        | typeof BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED
        | typeof BUYER_EXPORT_AGE_REQUIRED;
      details?: Record<string, unknown>;
    };

class ReleaseRowCountMismatch extends Error {
  constructor(
    readonly table: "LeadAllocation" | "LeadInventoryItem" | "BuyerDeliveredIdentity",
    readonly expected: number,
    readonly actual: number
  ) {
    super("release_row_count");
    this.name = "ReleaseRowCountMismatch";
  }
}

/**
 * Explicit operator action: record manual spreadsheet delivery.
 * This is the only path that creates BuyerDeliveredIdentity for CSV beta.
 */
export async function markSpreadsheetDelivered(
  input: {
    exportId: string;
    confirmationPhrase: string;
    idempotencyKey: string;
    deliveredBy?: string | null;
  },
  db: PrismaClient = prisma,
  deps: DeliveryReleaseNotifyDeps = {}
): Promise<SpreadsheetDeliveryResult> {
  if (!isPplCsvExportEnabled()) {
    return { ok: false, code: "feature_disabled" };
  }

  const exportId = input.exportId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    return { ok: false, code: "idempotency_conflict", details: { reason: "missing_key" } };
  }
  if (input.confirmationPhrase.trim() !== SPREADSHEET_DELIVERY_CONFIRM_PHRASE) {
    return { ok: false, code: "confirmation_required" };
  }

  const byKey = await db.leadDeliveryExportPackage.findUnique({
    where: { spreadsheetDeliveryIdempotencyKey: idempotencyKey },
  });
  if (byKey) {
    if (byKey.id !== exportId) {
      return {
        ok: false,
        code: "idempotency_conflict",
        details: { reason: "key_bound_to_other_export", existingExportId: byKey.id },
      };
    }
    const allocationIds = Array.isArray(byKey.allocationIdsJson)
      ? (byKey.allocationIdsJson as string[])
      : [];
    return attachCustomerReleaseNotification(
      {
        ok: true,
        exportId: byKey.id,
        orderId: byKey.leadOrderId,
        clientAccountId: byKey.clientAccountId,
        contentSha256: byKey.contentSha256,
        allocationIds,
        identityCount: allocationIds.length,
        evidenceNote: SPREADSHEET_DELIVERY_EVIDENCE_NOTE,
        deliveredAt: (byKey.spreadsheetDeliveredAt ?? new Date()).toISOString(),
        deliveredBy: byKey.spreadsheetDeliveredBy,
        idempotentReplay: true,
        externalWriteOccurred: false,
      },
      db,
      deps
    );
  }

  const packageRow = await db.leadDeliveryExportPackage.findUnique({
    where: { id: exportId },
    include: { leadOrder: { select: { nicheKey: true } } },
  });
  if (!packageRow) return { ok: false, code: "export_not_found" };

  if (packageRow.spreadsheetDeliveredAt) {
    const allocationIds = Array.isArray(packageRow.allocationIdsJson)
      ? (packageRow.allocationIdsJson as string[])
      : [];
    return attachCustomerReleaseNotification(
      {
        ok: true,
        exportId: packageRow.id,
        orderId: packageRow.leadOrderId,
        clientAccountId: packageRow.clientAccountId,
        contentSha256: packageRow.contentSha256,
        allocationIds,
        identityCount: allocationIds.length,
        evidenceNote: SPREADSHEET_DELIVERY_EVIDENCE_NOTE,
        deliveredAt: packageRow.spreadsheetDeliveredAt.toISOString(),
        deliveredBy: packageRow.spreadsheetDeliveredBy,
        idempotentReplay: true,
        externalWriteOccurred: false,
      },
      db,
      deps
    );
  }

  // Reached only for a package that has not been released yet, so already
  // delivered historical packages are never re-examined or modified. The order
  // niche decides whether Age is mandatory, so a pre-policy life-insurance
  // package with no Age column at all is refused rather than passed for having
  // no blank cells to count.
  const releaseMetadata = asRecord(packageRow.metadataJson) as
    | BuyerCsvExportPackageMetadata
    | undefined;
  const releaseNiche = readString(releaseMetadata?.niche, packageRow.leadOrder?.nicheKey);
  const ageAudit = auditPackageAgeColumn(packageRow.csvContent, releaseNiche);
  if (!ageAudit.ok) {
    return {
      ok: false,
      code: BUYER_EXPORT_AGE_REQUIRED,
      details: {
        rowCount: packageRow.rowCount,
        ageColumnPresent: ageAudit.ageColumnPresent,
        blankAgeCells: ageAudit.blankAgeCells,
      },
    };
  }

  const allocationIds = Array.isArray(packageRow.allocationIdsJson)
    ? (packageRow.allocationIdsJson as string[])
    : [];
  if (allocationIds.length === 0) {
    return { ok: false, code: "allocations_missing" };
  }

  const allocations = await db.leadAllocation.findMany({
    where: { id: { in: allocationIds }, leadOrderId: packageRow.leadOrderId },
    select: {
      id: true,
      status: true,
      sourceLeadEventId: true,
      leadInventoryItemId: true,
      sourceLeadEvent: {
        select: { receivedAt: true, normalizedPayloadJson: true },
      },
      leadInventoryItem: {
        select: {
          id: true,
          generatedAt: true,
          nicheKey: true,
          status: true,
          normalizedState: true,
          metadataJson: true,
        },
      },
    },
  });
  if (allocations.length !== allocationIds.length) {
    return {
      ok: false,
      code: "allocations_missing",
      details: { expected: allocationIds.length, actual: allocations.length },
    };
  }

  const now = new Date();
  const releaseIntakeAudit = auditAgedSaleIntakeEligibility(
    allocations,
    now
  );
  if (hasAgedSaleIntakeViolation(releaseIntakeAudit)) {
    return {
      ok: false,
      code: BUYER_EXPORT_AGED_SALE_INTAKE_REQUIRED,
      details: { ...releaseIntakeAudit },
    };
  }
  const deliveredBy = input.deliveredBy?.trim() || null;
  const evidence = {
    note: SPREADSHEET_DELIVERY_EVIDENCE_NOTE,
    confirmationPhrase: SPREADSHEET_DELIVERY_CONFIRM_PHRASE,
    contentSha256: packageRow.contentSha256,
    allocationIds,
    orderId: packageRow.leadOrderId,
    clientAccountId: packageRow.clientAccountId,
    exportId: packageRow.id,
    actor: deliveredBy,
    recordedAt: now.toISOString(),
    externalWriteOccurred: false,
  };

  // One interactive transaction, Prisma's default 5s budget. The package stamp,
  // aged intent, identity insert, and allocation/inventory commits commit together
  // or roll back together. Statements are set-based: a per-allocation round trip
  // expired this budget on a 1,200-row package (P2028) and undid the whole release.
  // A short row count throws inside this callback so Postgres rolls the stamp back
  // with the partial writes. A lost response retries the same key.
  let recorded = false;
  try {
    recorded = await db.$transaction(async (tx) => {
      const updated = await tx.leadDeliveryExportPackage.updateMany({
        where: { id: packageRow.id, spreadsheetDeliveredAt: null },
        data: {
          spreadsheetDeliveredAt: now,
          spreadsheetDeliveredBy: deliveredBy,
          spreadsheetDeliveryIdempotencyKey: idempotencyKey,
          spreadsheetDeliveryEvidenceJson: evidence,
          customerReleaseNotifyStatus: CUSTOMER_RELEASE_NOTIFY_STATUS.pending,
        },
      });
      if (updated.count !== 1) {
        // Concurrent first-writer already committed. Do not write again.
        return false;
      }

      // Same transaction as the operator release. createdAt is the release time,
      // so an earlier export is scheduled only when Approve & Release is after the
      // client cutoff. Flag-off and pre-cutoff return without throwing. A database
      // error rolls the release back; the operator retries the same phrase and key.
      // This does not call Google.
      await recordCompanySheetsAgedIntent(
        {
          exportPackageId: packageRow.id,
          clientAccountId: packageRow.clientAccountId,
          leadOrderId: packageRow.leadOrderId,
          createdAt: now,
        },
        tx
      );

      const identityRows = allocations.map((allocation) => {
        const identity = readNormalizedLeadIdentity(allocation.sourceLeadEvent.normalizedPayloadJson);
        return {
          clientAccountId: packageRow.clientAccountId,
          phoneFingerprint: fingerprintPhoneIdentity(identity?.phoneE164),
          emailFingerprint: identity?.email
            ? fingerprintIdentityValue("email", identity.email)
            : null,
          sourceLeadEventId: allocation.sourceLeadEventId,
          leadAllocationId: allocation.id,
          leadInventoryItemId: allocation.leadInventoryItemId,
        };
      });
      const identityWrite = await recordBuyerDeliveredIdentities(
        identityRows,
        tx as unknown as PrismaClient
      );
      if (identityWrite.count !== identityRows.length) {
        throw new ReleaseRowCountMismatch(
          "BuyerDeliveredIdentity",
          identityRows.length,
          identityWrite.count
        );
      }
      await commitReleasedAllocationRows(tx, allocations, now);
      return true;
    });
  } catch (err) {
    if (err instanceof ReleaseRowCountMismatch) {
      return {
        ok: false,
        code: "release_row_count",
        details: { table: err.table, expected: err.expected, actual: err.actual },
      };
    }
    throw err;
  }

  const finalized = await db.leadDeliveryExportPackage.findUniqueOrThrow({
    where: { id: packageRow.id },
  });

  return attachCustomerReleaseNotification(
    {
      ok: true,
      exportId: finalized.id,
      orderId: finalized.leadOrderId,
      clientAccountId: finalized.clientAccountId,
      contentSha256: finalized.contentSha256,
      allocationIds,
      identityCount: allocationIds.length,
      evidenceNote: SPREADSHEET_DELIVERY_EVIDENCE_NOTE,
      deliveredAt: (finalized.spreadsheetDeliveredAt ?? now).toISOString(),
      deliveredBy: finalized.spreadsheetDeliveredBy,
      idempotentReplay: !recorded,
      externalWriteOccurred: false,
    },
    db,
    deps
  );
}

/** Primary-key updates for one release. One statement per table, not one per row. */
async function commitReleasedAllocationRows(
  tx: Prisma.TransactionClient,
  allocations: Array<{ id: string; status: string; leadInventoryItemId: string | null }>,
  now: Date
): Promise<void> {
  const allocationIds = allocations
    .filter((allocation) => allocation.status === "reserved" || allocation.status === "delivering")
    .map((allocation) => allocation.id);
  if (allocationIds.length > 0) {
    const allocationUpdated = await tx.leadAllocation.updateMany({
      where: { id: { in: allocationIds }, status: { in: ["reserved", "delivering"] } },
      data: { status: "committed", committedAt: now },
    });
    if (allocationUpdated.count !== allocationIds.length) {
      throw new ReleaseRowCountMismatch(
        "LeadAllocation",
        allocationIds.length,
        allocationUpdated.count
      );
    }
  }
  const itemIds = [
    ...new Set(
      allocations
        .map((allocation) => allocation.leadInventoryItemId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  if (itemIds.length > 0) {
    const itemUpdated = await tx.leadInventoryItem.updateMany({
      where: { id: { in: itemIds }, status: { in: ["reserved", "committed"] } },
      data: { status: "committed", committedAt: now },
    });
    if (itemUpdated.count !== itemIds.length) {
      throw new ReleaseRowCountMismatch("LeadInventoryItem", itemIds.length, itemUpdated.count);
    }
  }
}

async function attachCustomerReleaseNotification(
  result: Extract<SpreadsheetDeliveryResult, { ok: true }>,
  db: PrismaClient,
  deps: DeliveryReleaseNotifyDeps
): Promise<Extract<SpreadsheetDeliveryResult, { ok: true }>> {
  try {
    const notification = await notifyCustomerDeliveryReleased(
      { exportId: result.exportId },
      db,
      deps
    );
    return {
      ...result,
      customerNotification: presentCustomerNotification(notification),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("delivery_release.notify.unhandled", {
      exportId: result.exportId,
      error: message.slice(0, 300),
    });
    return {
      ...result,
      customerNotification: { status: "failed", reason: "notify_unhandled" },
    };
  }
}

// Re-export base columns for callers that need v2 base list.
export { BUYER_CSV_BASE_COLUMNS };
