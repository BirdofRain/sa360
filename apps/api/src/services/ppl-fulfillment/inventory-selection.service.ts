import type {
  InventoryLot,
  LeadInventoryItem,
  Prisma,
  PrismaClient,
  SourceLeadEvent,
} from "@prisma/client";
import { Prisma as PrismaNamespace } from "@prisma/client";
import {
  CANONICAL_US_STATE_CODES,
  agedPplFulfillmentBlocker,
  isCanonicalUsStateCode,
  sanitizeCanonicalUsStates,
} from "@sa360/shared";

import { prismaCommerceNicheWhere } from "../commerce/commerce-niche-match.js";
import {
  companySheetsInternalPilotLeadExclusion,
  isCompanySheetsInternalPilotLead,
} from "../company-sheets-dispatch/company-sheets-pilot-isolation.js";
import { prisma } from "../../lib/db.js";
import { ExternalReceiptSuppressionUnavailableError } from "./external-delivery-receipt.service.js";
import {
  anyPhoneFingerprintHit,
  fingerprintIdentityValue,
  fingerprintPhoneIdentity,
  phoneFingerprintLookupSet,
} from "../../lib/identity-fingerprint.js";
import { readNormalizedLeadIdentity } from "../../lib/normalized-lead-identity.js";
import {
  INVENTORY_CHANGED_RETRY_REASON,
  isPrismaSerializableConflict,
} from "../../lib/prisma-serializable-conflict.js";
import { findLeadOrderById } from "../../repositories/lead-order.repository.js";
import { buildReservationIdempotencyKey } from "../fulfillment-execution/fulfillment-execution-keys.js";
import { reserveLeadAllocationAtomicTx } from "../fulfillment-execution/reservation.service.js";
import { calculateInventoryAgeDays } from "../lead-inventory/lead-inventory-age.js";
import {
  type CommerceAgeBucketKey,
  type CommerceAgeBucketRequestKey,
  expandCommerceAgeBucketRanges,
  generatedAtFilterForCommerceAgeRanges,
  parseCommerceAgeBucketKeys,
  resolveCommerceAgeBucketKey,
} from "./commerce-age-buckets.js";
import {
  computePartialFulfillmentEconomics,
  type PartialFulfillmentEconomics,
} from "./partial-fulfillment-economics.js";
import { resolveSelectionCommerceBuckets } from "./priced-bucket-enforcement.js";
import { resolveAuthoritativeRequestedQuantity } from "./priced-quantity-enforcement.js";
import { loadPortalAgeSelectionLock, loadPricedPplOrderLine } from "./ppl-order-pricing.js";
import { readClientAgedCommerceOptions } from "../lead-order/portal-aged-commerce.js";
import {
  evaluatePplBuyerReadyEligibility,
  type PplBuyerReadyRejectionReason,
} from "./ppl-buyer-ready-eligibility.js";
import { type ResolvedConsumerAge } from "../consumer-age/consumer-age-policy.js";
import {
  isItemExcludedByProtectedAgents,
  listActiveExclusions,
  type ProtectedAgentExclusionRecord,
} from "./protected-agent-exclusion.service.js";
import {
  createSellPathOriginCache,
  evaluateSellPathOrigin,
} from "./sell-path-origin.js";
import {
  agedSaleSourceEventWhere,
  evaluateAgedSaleEligibility,
} from "./aged-sale-eligibility.js";

export const PPL_ALLOCATION_POLICY_VERSION = "ppl-aged-inventory-selection-v1";
/** Production minimum requested quantity for PPL selection (no commercial floor). */
export const PPL_PRODUCTION_MIN_QTY = 1;

/** Ordered candidate page size for bounded inventory scans. */
export const PPL_SELECTION_PAGE_SIZE = 250;
/** Hard ceiling on inventory rows scanned per selection (preview/commit/replacement). */
export const PPL_SELECTION_MAX_SCANNED_ROWS = 5_000;
/**
 * Extra eligible candidates collected beyond requestedQuantity so commit-time
 * revalidation can absorb a small number of races without a second full scan.
 */
export const PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN = 25;

/**
 * Explicit interactive-transaction budget for the reservation commit.
 *
 * The commit loop still does sequential per-candidate work: a `SELECT .. FOR UPDATE`
 * revalidation, an allocation insert, an order counter increment, and three
 * `UPDATE .. RETURNING` statements inside `reserveLeadAllocationAtomicTx` — roughly
 * six round trips per candidate. A measured 300-row production reservation took
 * ~45.7s, so Prisma's 2s/5s interactive-transaction defaults abort it with P2028,
 * which surfaces as an opaque 500 on the normal HTTP route.
 *
 * These constants only widen the time budget. Serializable isolation, per-item
 * revalidation, row locks, idempotency, dedupe, and pricing are unchanged.
 *
 * Follow-up (deliberately not in this hotfix): reduce the transaction duration
 * itself by batching the per-candidate round trips, so the budget can shrink
 * again rather than grow with order size.
 */
export const PPL_SELECTION_TRANSACTION_MAX_WAIT_MS = 15_000;
/** ~2x headroom over the measured 45.7s 300-row production reservation. */
export const PPL_SELECTION_TRANSACTION_TIMEOUT_MS = 90_000;

export function isPplSelectionEnabled(): boolean {
  return process.env.SA360_PPL_SELECTION_ENABLED === "true";
}

/** Production rule: any positive integer quantity is accepted. */
export function resolvePplMinQuantity(): number {
  return PPL_PRODUCTION_MIN_QTY;
}

export function validatePplRequestedQuantity(
  requestedQuantity: number
): { ok: true } | { ok: false; code: "invalid_requested_quantity" } {
  if (
    !Number.isFinite(requestedQuantity) ||
    !Number.isInteger(requestedQuantity) ||
    requestedQuantity < resolvePplMinQuantity()
  ) {
    return { ok: false, code: "invalid_requested_quantity" };
  }
  return { ok: true };
}

export function computeShortfallQuantity(
  requestedQuantity: number,
  selectedQuantity: number
): number {
  return Math.max(0, requestedQuantity - selectedQuantity);
}

export type PplInventoryCandidate = {
  item: LeadInventoryItem;
  inventoryLot: Pick<InventoryLot, "supplierAccountId" | "status">;
  sourceLeadEvent: Pick<
    SourceLeadEvent,
    | "id"
    | "receivedAt"
    | "normalizedPayloadJson"
    | "rawPayloadJson"
    | "enrichmentMetadataJson"
  >;
  ageDays: number;
  commerceAgeBucketKey: CommerceAgeBucketKey | null;
  phoneFingerprint: string | null;
  /** All historical-compatible hashes for this phone (10 / 11 / +1). */
  phoneFingerprintLookups?: string[];
  emailFingerprint: string | null;
  /** Resolved CONSUMER age (person), not lead age. Always eligible for candidates. */
  resolvedConsumerAge: ResolvedConsumerAge;
};

export type PplExclusionCounts = {
  sameBuyerPriorDelivery: number;
  currentBatchDuplicate: number;
  protectedAgent: number;
  invalidIdentity: number;
  unavailableInventory: number;
  ageBucketMismatch: number;
  /** Has not completed 60 elapsed days since the inventory item's linked SA360 receipt. */
  intakeAgeIneligible: number;
  commerceExcluded: number;
  /** Total buyer-ready rejections. The three consumer-age counters break this down. */
  notBuyerReady: number;
  /** Confirmed origin ClientAccount is the candidate buyer. */
  originClient: number;
  /** No resolvable consumer age anywhere. Recoverable if enrichment later supplies one. */
  consumerAgeMissing: number;
  /** A consumer-age value exists but is unusable/implausible. */
  consumerAgeInvalid: number;
  /** Resolved consumer age above the maximum sellable age. Commercially dead. */
  consumerAgeOverMaximum: number;
  phoneMissing: number;
  phoneTruncated: number;
  phoneOverlong: number;
  phoneStructurallyInvalid: number;
  nameHasDigits: number;
  /** Informational — placeholders / suspicious names, not automatic rejections. */
  nameReviewFlagged: number;
};

export type PplSelectionScanDiagnostics = {
  rowsScanned: number;
  pagesRead: number;
  eligibleQuantity: number;
  selectedQuantity: number;
  /** Confirmed shortfall only when selectionComplete is true; else 0. */
  shortfallQuantity: number;
  scanCeilingHit: boolean;
  /** True when DB candidates were exhausted or requested quantity was satisfied. */
  selectionComplete: boolean;
};

export type PplInventorySelectionResult =
  | {
      ok: true;
      orderId: string;
      requestedQuantity: number;
      selectedQuantity: number;
      eligibleQuantity: number;
      shortfallQuantity: number;
      selectedItemIds: string[];
      allocationIds?: string[];
      commerceAgeBucketKeys: CommerceAgeBucketRequestKey[];
      exclusionCounts?: PplExclusionCounts;
      diagnostics?: PplSelectionScanDiagnostics;
      /** Present when the order has a priced LeadOrderLine snapshot. */
      economics?: PartialFulfillmentEconomics;
      pricedCommerceAgeBucketKey?: CommerceAgeBucketKey;
      unitPriceCents?: number;
      pricingVersion?: string;
      inventoryFunnel?: import("./inventory-selection-funnel-diagnostic.js").InventorySelectionFunnelReport;
    }
  | {
      ok: false;
      code:
        | "selection_disabled"
        | "order_not_found"
        | "order_not_active"
        | "unsupported_order_kind"
        | "invalid_requested_quantity"
        | "priced_bucket_mismatch"
        | "priced_quantity_mismatch"
        | "shortage"
        | "no_inventory"
        | "scan_limit_reached"
        | "reservation_conflict"
        /** Commit-time consumer-age revalidation failed; nothing was reserved. */
        | "consumer_age_required"
        | "not_buyer_ready"
        | "idempotency_replay_failed"
        | "availability_interest_only"
        | "historical_delivery_suppression_unavailable";
      reasons: string[];
      eligibleQuantity?: number;
      requestedQuantity?: number;
      selectedQuantity?: number;
      shortfallQuantity?: number;
      exclusionCounts?: PplExclusionCounts;
      diagnostics?: PplSelectionScanDiagnostics;
      economics?: PartialFulfillmentEconomics;
      inventoryFunnel?: import("./inventory-selection-funnel-diagnostic.js").InventorySelectionFunnelReport;
    };

const MAX_SELECTION_SERIALIZABLE_ATTEMPTS = 3;

export function parseOrderStates(statesJson: unknown): string[] {
  if (!Array.isArray(statesJson)) return [];
  return sanitizeCanonicalUsStates(statesJson.map((state) => String(state)));
}

/** Same state allow-list as the bounded selector, including the all-states fallback. */
export function selectionAllowedStates(states: string[]): string[] {
  return states.length > 0 ? sanitizeCanonicalUsStates(states) : [...CANONICAL_US_STATE_CODES];
}

export function buildIdentityFingerprints(normalizedPayloadJson: unknown): {
  phoneFingerprint: string | null;
  emailFingerprint: string | null;
  phoneFingerprintLookups: string[];
} {
  const identity = readNormalizedLeadIdentity(normalizedPayloadJson);
  const phoneRaw = identity?.phoneE164 ?? null;
  return {
    phoneFingerprint: fingerprintPhoneIdentity(phoneRaw),
    emailFingerprint: identity?.email
      ? fingerprintIdentityValue("email", identity.email)
      : null,
    phoneFingerprintLookups: phoneFingerprintLookupSet(phoneRaw),
  };
}

function candidatePhoneLookups(candidate: {
  phoneFingerprint: string | null;
  phoneFingerprintLookups?: string[];
}): string[] {
  if (candidate.phoneFingerprintLookups && candidate.phoneFingerprintLookups.length > 0) {
    return candidate.phoneFingerprintLookups;
  }
  return candidate.phoneFingerprint ? [candidate.phoneFingerprint] : [];
}

export function matchesCommerceAgeBucketFilter(
  commerceAgeBucketKey: CommerceAgeBucketKey | null,
  requestedBucketKeys: CommerceAgeBucketRequestKey[],
  ageDays?: number
): boolean {
  if (requestedBucketKeys.length === 0) return commerceAgeBucketKey != null;
  if (
    commerceAgeBucketKey &&
    requestedBucketKeys.includes(commerceAgeBucketKey as CommerceAgeBucketRequestKey)
  ) {
    return true;
  }
  // Legacy COMMERCE_6_12_MO request matches either new 6–9 or 9–12 candidate key.
  if (
    requestedBucketKeys.includes("COMMERCE_6_12_MO") &&
    (commerceAgeBucketKey === "COMMERCE_6_9_MO" || commerceAgeBucketKey === "COMMERCE_9_12_MO")
  ) {
    return true;
  }
  if (
    ageDays != null &&
    requestedBucketKeys.includes("COMMERCE_6_12_MO") &&
    ageDays >= 180 &&
    ageDays < 365
  ) {
    return true;
  }
  return false;
}

export function sortCandidatesFcfs<T extends { generatedAt: Date; id: string }>(
  items: T[]
): T[] {
  return [...items].sort((a, b) => {
    const generatedDiff = a.generatedAt.getTime() - b.generatedAt.getTime();
    if (generatedDiff !== 0) return generatedDiff;
    return a.id.localeCompare(b.id);
  });
}

export function dedupeCandidatesByIdentityFingerprints(
  candidates: PplInventoryCandidate[],
  seenPhoneFingerprints: Set<string>,
  seenEmailFingerprints: Set<string>
): PplInventoryCandidate[] {
  const selected: PplInventoryCandidate[] = [];
  const batchPhones = new Set<string>();
  const batchEmails = new Set<string>();

  for (const candidate of candidates) {
    const phoneLookups = candidatePhoneLookups(candidate);
    if (anyPhoneFingerprintHit(phoneLookups, seenPhoneFingerprints, batchPhones)) {
      continue;
    }
    if (candidate.emailFingerprint) {
      if (
        seenEmailFingerprints.has(candidate.emailFingerprint) ||
        batchEmails.has(candidate.emailFingerprint)
      ) {
        continue;
      }
    }

    for (const fingerprint of phoneLookups) batchPhones.add(fingerprint);
    if (candidate.emailFingerprint) batchEmails.add(candidate.emailFingerprint);
    selected.push(candidate);
  }

  return selected;
}

function buildPplSelectionAllocationIdempotencyKey(batchKey: string, itemId: string): string {
  return `ppl-selection:${batchKey.trim()}:${itemId.trim()}`;
}

function buildPplSelectionBatchPrefix(batchKey: string): string {
  return `ppl-selection:${batchKey.trim()}:`;
}

function emptyExclusionCounts(): PplExclusionCounts {
  return {
    sameBuyerPriorDelivery: 0,
    currentBatchDuplicate: 0,
    protectedAgent: 0,
    invalidIdentity: 0,
    unavailableInventory: 0,
    ageBucketMismatch: 0,
    intakeAgeIneligible: 0,
    commerceExcluded: 0,
    notBuyerReady: 0,
    originClient: 0,
    consumerAgeMissing: 0,
    consumerAgeInvalid: 0,
    consumerAgeOverMaximum: 0,
    phoneMissing: 0,
    phoneTruncated: 0,
    phoneOverlong: 0,
    phoneStructurallyInvalid: 0,
    nameHasDigits: 0,
    nameReviewFlagged: 0,
  };
}

export async function loadBuyerSeenFingerprints(clientAccountId: string, db: PrismaClient) {
  const rows = await db.buyerDeliveredIdentity.findMany({
    where: { clientAccountId: clientAccountId.trim() },
    select: { phoneFingerprint: true, emailFingerprint: true },
  });

  const phoneFingerprints = new Set<string>();
  const emailFingerprints = new Set<string>();
  for (const row of rows) {
    if (row.phoneFingerprint) phoneFingerprints.add(row.phoneFingerprint);
    if (row.emailFingerprint) emailFingerprints.add(row.emailFingerprint);
  }

  const { loadAppliedExternalReceiptFingerprints } = await import(
    "./external-delivery-receipt.service.js"
  );
  try {
    const external = await loadAppliedExternalReceiptFingerprints(clientAccountId, db);
    for (const fingerprint of external.phoneFingerprints) phoneFingerprints.add(fingerprint);
    for (const fingerprint of external.emailFingerprints) emailFingerprints.add(fingerprint);
  } catch (error) {
    if (isHistoricalDeliverySuppressionError(error)) {
      throw error instanceof ExternalReceiptSuppressionUnavailableError
        ? error
        : new ExternalReceiptSuppressionUnavailableError();
    }
    throw new ExternalReceiptSuppressionUnavailableError(
      error instanceof Error ? error.message : "Applied historical delivery receipts cannot be loaded"
    );
  }

  return { phoneFingerprints, emailFingerprints };
}

function isHistoricalDeliverySuppressionError(error: unknown): boolean {
  return (
    error instanceof ExternalReceiptSuppressionUnavailableError ||
    (Boolean(error) &&
      typeof error === "object" &&
      (error as { code?: string }).code === "historical_delivery_suppression_unavailable")
  );
}

function historicalDeliverySuppressionFailure(): {
  ok: false;
  code: "historical_delivery_suppression_unavailable";
  reasons: string[];
} {
  return {
    ok: false,
    code: "historical_delivery_suppression_unavailable",
    reasons: ["historical_delivery_suppression_unavailable"],
  };
}

type InventoryScanRow = LeadInventoryItem & {
  inventoryLot: Pick<InventoryLot, "supplierAccountId" | "status">;
  sourceLeadEvent: Pick<
    SourceLeadEvent,
    | "id"
    | "receivedAt"
    | "sourceProvider"
    | "sourceCampaignId"
    | "normalizedPayloadJson"
    | "rawPayloadJson"
    | "enrichmentMetadataJson"
  >;
};

/** Age-policy exclusion counter for a buyer-ready rejection reason, if any. */
function consumerAgeExclusionCounter(
  reasons: readonly PplBuyerReadyRejectionReason[]
): keyof PplExclusionCounts | null {
  if (reasons.includes("consumer_age_over_maximum")) return "consumerAgeOverMaximum";
  if (reasons.includes("consumer_age_invalid")) return "consumerAgeInvalid";
  if (reasons.includes("consumer_age_missing")) return "consumerAgeMissing";
  return null;
}

function applyBuyerReadyExclusionCounters(
  exclusionCounts: PplExclusionCounts,
  reasons: readonly PplBuyerReadyRejectionReason[]
): void {
  const ageCounter = consumerAgeExclusionCounter(reasons);
  if (ageCounter) exclusionCounts[ageCounter] += 1;
  if (reasons.includes("phone_missing")) exclusionCounts.phoneMissing += 1;
  if (reasons.includes("phone_truncated")) exclusionCounts.phoneTruncated += 1;
  if (reasons.includes("phone_overlong")) exclusionCounts.phoneOverlong += 1;
  if (reasons.includes("phone_structurally_invalid")) {
    exclusionCounts.phoneStructurallyInvalid += 1;
  }
  if (reasons.includes("first_name_has_digits") || reasons.includes("last_name_has_digits")) {
    exclusionCounts.nameHasDigits += 1;
  }
}

export function buildCommerceGeneratedAtWhere(
  commerceAgeBucketKeys: CommerceAgeBucketRequestKey[],
  evaluatedAt: Date
): Prisma.LeadInventoryItemWhereInput {
  const ranges = expandCommerceAgeBucketRanges(commerceAgeBucketKeys);
  const filters = generatedAtFilterForCommerceAgeRanges(ranges, evaluatedAt);
  if (filters.length === 0) {
    // No commercial aged inventory when buckets cannot be resolved.
    return { id: { in: [] } };
  }
  if (filters.length === 1) {
    const only = filters[0]!;
    return {
      generatedAt: {
        ...(only.gt ? { gt: only.gt } : {}),
        lte: only.lte,
      },
    };
  }
  return {
    OR: filters.map((filter) => ({
      generatedAt: {
        ...(filter.gt ? { gt: filter.gt } : {}),
        lte: filter.lte,
      },
    })),
  };
}

function cursorWhere(
  cursor: { generatedAt: Date; id: string } | null
): Prisma.LeadInventoryItemWhereInput | undefined {
  if (!cursor) return undefined;
  return {
    OR: [
      { generatedAt: { gt: cursor.generatedAt } },
      {
        generatedAt: cursor.generatedAt,
        id: { gt: cursor.id },
      },
    ],
  };
}

export type BoundedEligibleQueryResult = {
  candidates: PplInventoryCandidate[];
  exclusionCounts: PplExclusionCounts;
  rowsScanned: number;
  pagesRead: number;
  scanCeilingHit: boolean;
  suppressionUnavailable?: boolean;
};

/**
 * Bounded FCFS candidate scan: page ordered available aged inventory, classify
 * in Node, stop once targetEligible is collected or scan ceiling is hit.
 * Never materializes the full inventory corpus.
 */
export async function queryEligibleInventoryCandidatesBounded(
  input: {
    nicheKey: string;
    states: string[];
    commerceAgeBucketKeys: CommerceAgeBucketRequestKey[];
    clientAccountId: string;
    exclusions: ProtectedAgentExclusionRecord[];
    evaluatedAt: Date;
    /** Stop once this many eligible candidates are collected (request + safety margin). */
    targetEligible: number;
    excludeInventoryItemIds?: string[];
    excludePhoneFingerprints?: string[];
    excludeEmailFingerprints?: string[];
    pageSize?: number;
    maxScannedRows?: number;
  },
  db: PrismaClient
): Promise<BoundedEligibleQueryResult> {
  const pageSize = input.pageSize ?? PPL_SELECTION_PAGE_SIZE;
  const maxScannedRows = input.maxScannedRows ?? PPL_SELECTION_MAX_SCANNED_ROWS;
  const targetEligible = Math.max(0, input.targetEligible);

  const excludeItemIds = new Set(
    (input.excludeInventoryItemIds ?? []).map((id) => id.trim()).filter(Boolean)
  );
  const excludePhones = new Set(
    (input.excludePhoneFingerprints ?? []).map((value) => value.trim()).filter(Boolean)
  );
  const excludeEmails = new Set(
    (input.excludeEmailFingerprints ?? []).map((value) => value.trim()).filter(Boolean)
  );

  let phoneFingerprints: Set<string>;
  let emailFingerprints: Set<string>;
  try {
    ({ phoneFingerprints, emailFingerprints } = await loadBuyerSeenFingerprints(
      input.clientAccountId,
      db
    ));
  } catch (error) {
    if (!isHistoricalDeliverySuppressionError(error)) throw error;
    return {
      candidates: [],
      exclusionCounts: emptyExclusionCounts(),
      rowsScanned: 0,
      pagesRead: 0,
      scanCeilingHit: false,
      suppressionUnavailable: true,
    };
  }

  const batchPhones = new Set<string>();
  const batchEmails = new Set<string>();
  const originCache = createSellPathOriginCache();
  const candidates: PplInventoryCandidate[] = [];
  const exclusionCounts = emptyExclusionCounts();

  let rowsScanned = 0;
  let pagesRead = 0;
  let scanCeilingHit = false;
  let cursor: { generatedAt: Date; id: string } | null = null;

  const ageGeneratedAtWhere = buildCommerceGeneratedAtWhere(
    input.commerceAgeBucketKeys,
    input.evaluatedAt
  );
  const allowedStates = selectionAllowedStates(input.states);
  if (allowedStates.length === 0) {
    return {
      candidates,
      exclusionCounts,
      rowsScanned,
      pagesRead,
      scanCeilingHit,
    };
  }

  while (candidates.length < targetEligible && rowsScanned < maxScannedRows) {
    const remainingBudget = maxScannedRows - rowsScanned;
    const take = Math.min(pageSize, remainingBudget);
    if (take <= 0) break;

    const cursorClause = cursorWhere(cursor);
    const rows = (await db.leadInventoryItem.findMany({
      where: {
        status: "available",
        inventoryClass: "aged",
        commerceExcludedAt: null,
        ...prismaCommerceNicheWhere(input.nicheKey),
        normalizedState: { in: allowedStates },
        ...(excludeItemIds.size > 0 ? { id: { notIn: [...excludeItemIds] } } : {}),
        inventoryLot: { status: "active" },
        sourceLeadEvent: {
          AND: [
            companySheetsInternalPilotLeadExclusion(),
            agedSaleSourceEventWhere(input.evaluatedAt),
          ],
        },
        AND: [ageGeneratedAtWhere, ...(cursorClause ? [cursorClause] : [])],
      },
      include: {
        inventoryLot: { select: { supplierAccountId: true, status: true } },
        sourceLeadEvent: {
          select: {
            id: true,
            receivedAt: true,
            sourceProvider: true,
            sourceCampaignId: true,
            normalizedPayloadJson: true,
            rawPayloadJson: true,
            enrichmentMetadataJson: true,
          },
        },
      },
      orderBy: [{ generatedAt: "asc" }, { id: "asc" }],
      take,
    })) as InventoryScanRow[];

    pagesRead += 1;
    if (rows.length === 0) break;

    for (const row of rows) {
      rowsScanned += 1;
      cursor = { generatedAt: row.generatedAt, id: row.id };

      if (isCompanySheetsInternalPilotLead(row.sourceLeadEvent)) {
        exclusionCounts.unavailableInventory += 1;
        continue;
      }
      if (row.commerceExcludedAt != null) {
        exclusionCounts.commerceExcluded += 1;
        continue;
      }
      if (row.status !== "available" || row.inventoryLot.status !== "active") {
        exclusionCounts.unavailableInventory += 1;
        continue;
      }
      if (!isCanonicalUsStateCode(row.normalizedState)) {
        exclusionCounts.unavailableInventory += 1;
        continue;
      }

      const agedSaleEligibility = evaluateAgedSaleEligibility({
        firstSa360EntryAt: row.sourceLeadEvent.receivedAt,
        evaluatedAt: input.evaluatedAt,
      });
      if (!agedSaleEligibility.eligible) {
        exclusionCounts.intakeAgeIneligible += 1;
        continue;
      }

      const ageDays = calculateInventoryAgeDays(row.generatedAt, input.evaluatedAt);
      const commerceAgeBucketKey = resolveCommerceAgeBucketKey(ageDays);
      if (
        !matchesCommerceAgeBucketFilter(
          commerceAgeBucketKey,
          input.commerceAgeBucketKeys,
          ageDays
        )
      ) {
        exclusionCounts.ageBucketMismatch += 1;
        continue;
      }

      const exclusionInput = {
        inventoryLot: row.inventoryLot,
        sourceLeadEvent: row.sourceLeadEvent,
      };
      if (isItemExcludedByProtectedAgents(exclusionInput, input.exclusions)) {
        exclusionCounts.protectedAgent += 1;
        continue;
      }

      const origin = await evaluateSellPathOrigin({
        originClientAccountId: row.originClientAccountId,
        sourceProvider: row.sourceLeadEvent.sourceProvider,
        sourceCampaignId: row.sourceLeadEvent.sourceCampaignId,
        normalizedPayloadJson: row.sourceLeadEvent.normalizedPayloadJson,
        buyerClientAccountId: input.clientAccountId,
        db,
        cache: originCache,
      });
      if (!origin.eligible) {
        exclusionCounts.originClient += 1;
        continue;
      }

      const fingerprints = buildIdentityFingerprints(row.sourceLeadEvent.normalizedPayloadJson);
      if (!fingerprints.phoneFingerprint && !fingerprints.emailFingerprint) {
        exclusionCounts.invalidIdentity += 1;
        continue;
      }

      const buyerReady = evaluatePplBuyerReadyEligibility(
        row.sourceLeadEvent.normalizedPayloadJson,
        {
          rawPayloadJson: row.sourceLeadEvent.rawPayloadJson,
          metadataJson: row.metadataJson,
          enrichmentMetadataJson: row.sourceLeadEvent.enrichmentMetadataJson,
          evaluatedAt: input.evaluatedAt,
          nicheKey: input.nicheKey,
        }
      );
      if (!buyerReady.ok) {
        exclusionCounts.notBuyerReady += 1;
        applyBuyerReadyExclusionCounters(exclusionCounts, buyerReady.reasons);
        continue;
      }
      if (buyerReady.reviewFlags.length > 0) {
        exclusionCounts.nameReviewFlagged += 1;
      }

      const phoneLookups = fingerprints.phoneFingerprintLookups;
      if (
        anyPhoneFingerprintHit(phoneLookups, phoneFingerprints, excludePhones) ||
        (fingerprints.emailFingerprint &&
          (emailFingerprints.has(fingerprints.emailFingerprint) ||
            excludeEmails.has(fingerprints.emailFingerprint)))
      ) {
        exclusionCounts.sameBuyerPriorDelivery += 1;
        continue;
      }

      const batchDup =
        anyPhoneFingerprintHit(phoneLookups, batchPhones) ||
        (fingerprints.emailFingerprint != null &&
          batchEmails.has(fingerprints.emailFingerprint));
      if (batchDup) {
        exclusionCounts.currentBatchDuplicate += 1;
        continue;
      }

      for (const fingerprint of phoneLookups) batchPhones.add(fingerprint);
      if (fingerprints.emailFingerprint) batchEmails.add(fingerprints.emailFingerprint);

      candidates.push({
        item: row,
        inventoryLot: row.inventoryLot,
        sourceLeadEvent: row.sourceLeadEvent,
        ageDays,
        commerceAgeBucketKey,
        phoneFingerprint: fingerprints.phoneFingerprint,
        phoneFingerprintLookups: phoneLookups,
        emailFingerprint: fingerprints.emailFingerprint,
        resolvedConsumerAge: buyerReady.resolvedAge,
      });

      if (candidates.length >= targetEligible) break;
    }

    // Short page ⇒ natural DB exhaustion (do not label as scan ceiling).
    if (rows.length < take) break;
    if (rowsScanned >= maxScannedRows && candidates.length < targetEligible) {
      // Full page consumed at the budget limit ⇒ unread rows may remain.
      scanCeilingHit = true;
      break;
    }
  }

  return {
    candidates,
    exclusionCounts,
    rowsScanned,
    pagesRead,
    scanCeilingHit,
  };
}

type LockedCandidateRow = {
  id: string;
  status: string;
  commerceExcludedAt: Date | null;
  originClientAccountId: string | null;
  metadataJson: Prisma.JsonValue;
  sourceRouteKey?: string | null;
  sourceProvider: string | null;
  sourceCampaignId: string | null;
  receivedAt: Date | null;
  normalizedPayloadJson: Prisma.JsonValue;
  rawPayloadJson: Prisma.JsonValue;
  enrichmentMetadataJson: Prisma.JsonValue;
};

/** Thrown inside the reservation transaction when the age policy fails at commit time. */
export const CONSUMER_AGE_REVALIDATION_FAILED = "consumer_age_revalidation_failed";
export const BUYER_READY_REVALIDATION_FAILED = "buyer_ready_revalidation_failed";
export const AGED_SALE_INTAKE_REVALIDATION_FAILED =
  "aged_sale_intake_revalidation_failed";
const ORIGIN_CLIENT_INELIGIBLE = "origin_client_ineligible";

/**
 * Authoritative commit-time revalidation under the inventory row lock.
 *
 * Re-resolves CONSUMER age from the locked row's own stored payloads instead of
 * trusting the preview-time resolution, so a stale candidate, a mutated
 * payload, or a DOB that has since crossed a birthday fails closed. `FOR UPDATE
 * OF i` keeps the existing lock scope (LeadInventoryItem only).
 */
async function revalidateCandidateUnderLock(
  tx: Prisma.TransactionClient,
  itemId: string,
  evaluatedAt: Date,
  nicheKey: string | undefined,
  buyerClientAccountId: string
): Promise<ResolvedConsumerAge> {
  const locked = await tx.$queryRaw<LockedCandidateRow[]>`
    SELECT
      i.id,
      i.status::text AS status,
      i."commerceExcludedAt",
      i."originClientAccountId",
      i."metadataJson",
      e."sourceRouteKey",
      e."sourceProvider"::text AS "sourceProvider",
      e."sourceCampaignId",
      e."receivedAt",
      e."normalizedPayloadJson",
      e."rawPayloadJson",
      e."enrichmentMetadataJson"
    FROM "LeadInventoryItem" i
    JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
    WHERE i.id = ${itemId}
    FOR UPDATE OF i
  `;
  const row = locked[0];
  if (!row || row.status !== "available" || row.commerceExcludedAt != null) {
    throw new Error("inventory_revalidation_failed");
  }
  if (isCompanySheetsInternalPilotLead(row)) {
    throw new Error("company_sheets_internal_pilot");
  }
  const agedSaleEligibility = evaluateAgedSaleEligibility({
    firstSa360EntryAt: row.receivedAt,
    evaluatedAt,
  });
  if (!agedSaleEligibility.eligible) {
    throw new Error(AGED_SALE_INTAKE_REVALIDATION_FAILED);
  }
  const origin = await evaluateSellPathOrigin({
    originClientAccountId: row.originClientAccountId,
    sourceProvider: row.sourceProvider,
    sourceCampaignId: row.sourceCampaignId,
    normalizedPayloadJson: row.normalizedPayloadJson,
    buyerClientAccountId,
    db: tx,
  });
  if (!origin.eligible) {
    throw new Error(ORIGIN_CLIENT_INELIGIBLE);
  }

  const buyerReady = evaluatePplBuyerReadyEligibility(row.normalizedPayloadJson, {
    rawPayloadJson: row.rawPayloadJson,
    metadataJson: row.metadataJson,
    enrichmentMetadataJson: row.enrichmentMetadataJson,
    evaluatedAt,
    nicheKey,
  });
  if (!buyerReady.ok) {
    if (buyerReady.reasons.some((reason) => reason.startsWith("consumer_age_"))) {
      throw new Error(CONSUMER_AGE_REVALIDATION_FAILED);
    }
    throw new Error(BUYER_READY_REVALIDATION_FAILED);
  }
  return buyerReady.resolvedAge;
}

/** @deprecated Use queryEligibleInventoryCandidatesBounded — kept for narrow callers. */
async function queryEligibleInventoryCandidates(
  input: {
    nicheKey: string;
    states: string[];
    commerceAgeBucketKeys: CommerceAgeBucketRequestKey[];
    clientAccountId: string;
    exclusions: ProtectedAgentExclusionRecord[];
    evaluatedAt: Date;
    excludeInventoryItemIds?: string[];
    excludePhoneFingerprints?: string[];
    excludeEmailFingerprints?: string[];
    targetEligible?: number;
  },
  db: PrismaClient
): Promise<PplInventoryCandidate[]> {
  const result = await queryEligibleInventoryCandidatesBounded(
    {
      ...input,
      targetEligible:
        input.targetEligible ??
        PPL_SELECTION_MAX_SCANNED_ROWS + PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN,
    },
    db
  );
  return result.candidates;
}

/**
 * Diagnostic exclusion breakdown for operator rehearsal / FOWB evidence.
 * Uses the same bounded scan as selection (counts reflect scanned window only).
 */
export async function analyzePplInventoryExclusions(
  input: {
    nicheKey: string;
    states: string[];
    commerceAgeBucketKeys: CommerceAgeBucketRequestKey[];
    clientAccountId: string;
    evaluatedAt?: Date;
    targetEligible?: number;
  },
  db: PrismaClient = prisma
): Promise<PplExclusionCounts> {
  const evaluatedAt = input.evaluatedAt ?? new Date();
  const exclusions = await listActiveExclusions(db);
  const scan = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: input.nicheKey,
      states: input.states,
      commerceAgeBucketKeys: input.commerceAgeBucketKeys,
      clientAccountId: input.clientAccountId,
      exclusions,
      evaluatedAt,
      targetEligible: input.targetEligible ?? 1,
    },
    db
  );
  return scan.exclusionCounts;
}

/**
 * Scan ceiling is only an incomplete-search problem when the requested
 * quantity was not satisfied. Collecting the safety margin is best-effort.
 */
export function isIncompleteCandidateSearch(input: {
  scanCeilingHit: boolean;
  selectedQuantity: number;
  requestedQuantity: number;
}): boolean {
  return input.scanCeilingHit && input.selectedQuantity < input.requestedQuantity;
}

function buildScanDiagnostics(input: {
  requestedQuantity: number;
  selectedQuantity: number;
  eligibleQuantity: number;
  rowsScanned: number;
  pagesRead: number;
  scanCeilingHit: boolean;
}): PplSelectionScanDiagnostics {
  const selectionComplete = !isIncompleteCandidateSearch({
    scanCeilingHit: input.scanCeilingHit,
    selectedQuantity: input.selectedQuantity,
    requestedQuantity: input.requestedQuantity,
  });
  return {
    rowsScanned: input.rowsScanned,
    pagesRead: input.pagesRead,
    eligibleQuantity: input.eligibleQuantity,
    selectedQuantity: input.selectedQuantity,
    shortfallQuantity: selectionComplete
      ? computeShortfallQuantity(input.requestedQuantity, input.selectedQuantity)
      : 0,
    scanCeilingHit: input.scanCeilingHit,
    selectionComplete,
  };
}

function buildScanLimitReachedResult(input: {
  requestedQuantity: number;
  eligibleQuantity: number;
  rowsScanned: number;
  pagesRead: number;
  exclusionCounts?: PplExclusionCounts;
}): PplInventorySelectionResult {
  return {
    ok: false,
    code: "scan_limit_reached",
    reasons: ["candidate_scan_incomplete"],
    requestedQuantity: input.requestedQuantity,
    eligibleQuantity: input.eligibleQuantity,
    selectedQuantity: 0,
    // Not a confirmed inventory shortfall — search was truncated.
    shortfallQuantity: undefined,
    exclusionCounts: input.exclusionCounts,
    diagnostics: buildScanDiagnostics({
      requestedQuantity: input.requestedQuantity,
      selectedQuantity: 0,
      eligibleQuantity: input.eligibleQuantity,
      rowsScanned: input.rowsScanned,
      pagesRead: input.pagesRead,
      scanCeilingHit: true,
    }),
  };
}

/**
 * One-for-one replacement selection: qty=1 (min qty does not apply).
 * Original identity fingerprints and inventory item ids are excluded.
 */
export async function selectAndReservePplReplacementCandidate(
  input: {
    orderId: string;
    idempotencyKey: string;
    commerceAgeBucketKeys?: unknown;
    excludeInventoryItemIds?: string[];
    excludePhoneFingerprints?: string[];
    excludeEmailFingerprints?: string[];
    /** billable_replacement increments purchased qty; unbilled_review uses reviewCapacityAllowance. */
    capacityMode?: "billable_replacement" | "unbilled_review";
  },
  db: PrismaClient = prisma
): Promise<
  | {
      ok: true;
      orderId: string;
      allocationId: string;
      inventoryItemId: string;
      eligibleQuantity: number;
    }
  | {
      ok: false;
      code:
        | "selection_disabled"
        | "order_not_found"
        | "order_not_active"
        | "unsupported_order_kind"
        | "priced_bucket_mismatch"
        | "shortage"
        | "scan_limit_reached"
        | "consumer_age_required"
        | "not_buyer_ready"
        | "idempotency_replay_failed"
        | "availability_interest_only"
        | "historical_delivery_suppression_unavailable";
      reasons: string[];
      eligibleQuantity?: number;
      diagnostics?: PplSelectionScanDiagnostics;
    }
> {
  if (!isPplSelectionEnabled()) {
    return {
      ok: false,
      code: "selection_disabled",
      reasons: ["ppl_selection_disabled"],
    };
  }

  const batchKey = input.idempotencyKey.trim();
  if (!batchKey) {
    return {
      ok: false,
      code: "idempotency_replay_failed",
      reasons: ["idempotency_key_required"],
    };
  }

  const slotKey = input.capacityMode === "unbilled_review" ? "operator_review" : "replacement";
  const existing = await db.leadAllocation.findFirst({
    where: {
      idempotencyKey: buildPplSelectionAllocationIdempotencyKey(batchKey, slotKey),
    },
    select: { id: true, leadInventoryItemId: true, leadOrderId: true },
  });
  if (existing?.leadInventoryItemId) {
    return {
      ok: true,
      orderId: existing.leadOrderId,
      allocationId: existing.id,
      inventoryItemId: existing.leadInventoryItemId,
      eligibleQuantity: 1,
    };
  }

  const order = await findLeadOrderById(input.orderId, db);
  if (!order) {
    return { ok: false, code: "order_not_found", reasons: ["order_not_found"] };
  }
  if (agedPplFulfillmentBlocker(order)) {
    return {
      ok: false,
      code: "availability_interest_only",
      reasons: ["availability_interest_only"],
    };
  }
  if (order.status !== "active" || order.canceledAt || order.completedAt || order.pausedAt) {
    return { ok: false, code: "order_not_active", reasons: ["order_not_active"] };
  }
  if (order.orderKind && order.orderKind !== "pay_per_lead") {
    return {
      ok: false,
      code: "unsupported_order_kind",
      reasons: [`order_kind_${order.orderKind}`],
    };
  }

  const { bucketResolution } = await selectionBucketsForOrder(
    order,
    parseCommerceAgeBucketKeys(input.commerceAgeBucketKeys),
    db
  );
  if (!bucketResolution.ok) {
    return {
      ok: false,
      code: bucketResolution.code,
      reasons: bucketResolution.reasons,
    };
  }
  const commerceAgeBucketKeys = bucketResolution.commerceAgeBucketKeys;
  const exclusions = await listActiveExclusions(db);
  const evaluatedAt = new Date();
  const scan = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: order.nicheKey,
      states: parseOrderStates(order.statesJson),
      commerceAgeBucketKeys,
      clientAccountId: order.clientAccountId,
      exclusions,
      evaluatedAt,
      targetEligible: 1 + PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN,
      excludeInventoryItemIds: input.excludeInventoryItemIds,
      excludePhoneFingerprints: input.excludePhoneFingerprints,
      excludeEmailFingerprints: input.excludeEmailFingerprints,
    },
    db
  );
  if (scan.suppressionUnavailable) return historicalDeliverySuppressionFailure();
  const eligible = scan.candidates;

  const selected = eligible[0];
  if (!selected) {
    if (scan.scanCeilingHit) {
      return {
        ok: false,
        code: "scan_limit_reached",
        reasons: ["candidate_scan_incomplete"],
        eligibleQuantity: 0,
        diagnostics: buildScanDiagnostics({
          requestedQuantity: 1,
          selectedQuantity: 0,
          eligibleQuantity: 0,
          rowsScanned: scan.rowsScanned,
          pagesRead: scan.pagesRead,
          scanCeilingHit: true,
        }),
      };
    }
    return {
      ok: false,
      code: "shortage",
      reasons: ["eligible_inventory_shortage"],
      eligibleQuantity: 0,
    };
  }

  try {
    const allocationId = await db.$transaction(
      async (tx) => {
        await revalidateCandidateUnderLock(
          tx,
          selected.item.id,
          new Date(),
          order.nicheKey,
          order.clientAccountId
        );

        const allocation = await tx.leadAllocation.create({
          data: {
            sourceLeadEventId: selected.sourceLeadEvent.id,
            leadOrderId: order.id,
            clientAccountId: order.clientAccountId,
            leadInventoryItemId: selected.item.id,
            status: "shadow",
            allocationPolicyVersion: PPL_ALLOCATION_POLICY_VERSION,
            decisionReasonsJson: [
              input.capacityMode === "unbilled_review"
                ? "ppl_operator_review_unbilled"
                : "ppl_duplicate_replacement",
              selected.commerceAgeBucketKey ?? "commerce_bucket_unresolved",
            ],
            candidateCount: eligible.length,
            idempotencyKey: buildPplSelectionAllocationIdempotencyKey(batchKey, slotKey),
            proposedAt: evaluatedAt,
          },
        });

        // One-for-one billed replacements bump requestedQuantity.
        // Operator-review buffers/supplementals use unbilled reviewCapacityAllowance.
        await tx.leadOrder.update({
          where: { id: order.id },
          data:
            input.capacityMode === "unbilled_review"
              ? {
                  proposedQuantity: { increment: 1 },
                  reviewCapacityAllowance: { increment: 1 },
                }
              : {
                  proposedQuantity: { increment: 1 },
                  requestedQuantity: { increment: 1 },
                },
        });

        const reservationIdempotencyKey = buildReservationIdempotencyKey(allocation.id);
        const reserveResult = await reserveLeadAllocationAtomicTx(
          allocation.id,
          reservationIdempotencyKey,
          tx
        );
        if (!reserveResult.reserved) {
          throw new Error("reservation_failed");
        }
        return allocation.id;
      },
      { isolationLevel: PrismaNamespace.TransactionIsolationLevel.Serializable }
    );

    return {
      ok: true,
      orderId: order.id,
      allocationId,
      inventoryItemId: selected.item.id,
      eligibleQuantity: eligible.length,
    };
  } catch (err) {
    if (err instanceof Error && err.message === CONSUMER_AGE_REVALIDATION_FAILED) {
      return {
        ok: false,
        code: "consumer_age_required",
        reasons: [CONSUMER_AGE_REVALIDATION_FAILED],
        eligibleQuantity: eligible.length,
      };
    }
    if (err instanceof Error && err.message === BUYER_READY_REVALIDATION_FAILED) {
      return {
        ok: false,
        code: "not_buyer_ready",
        reasons: [BUYER_READY_REVALIDATION_FAILED],
        eligibleQuantity: eligible.length,
      };
    }
    if (err instanceof Error && err.message === AGED_SALE_INTAKE_REVALIDATION_FAILED) {
      return {
        ok: false,
        code: "shortage",
        reasons: [AGED_SALE_INTAKE_REVALIDATION_FAILED],
        eligibleQuantity: eligible.length,
      };
    }
    if (err instanceof Error && err.message === ORIGIN_CLIENT_INELIGIBLE) {
      return {
        ok: false,
        code: "shortage",
        reasons: [ORIGIN_CLIENT_INELIGIBLE],
        eligibleQuantity: eligible.length,
      };
    }
    if (
      err instanceof Error &&
      (err.message === "inventory_revalidation_failed" ||
        err.message === "company_sheets_internal_pilot" ||
        err.message === "inventory_reserve_failed" ||
        err.message === "reservation_failed" ||
        err.message === "capacity_claim_failed")
    ) {
      return {
        ok: false,
        code: "shortage",
        reasons: [err.message],
        eligibleQuantity: eligible.length,
      };
    }
    if (isPrismaSerializableConflict(err)) {
      return {
        ok: false,
        code: "shortage",
        reasons: [INVENTORY_CHANGED_RETRY_REASON],
        eligibleQuantity: eligible.length,
      };
    }
    throw err;
  }
}

export async function previewPplReplacementCandidate(
  input: {
    orderId: string;
    commerceAgeBucketKeys?: unknown;
    excludeInventoryItemIds?: string[];
    excludePhoneFingerprints?: string[];
    excludeEmailFingerprints?: string[];
  },
  db: PrismaClient = prisma
): Promise<
  | {
      ok: true;
      orderId: string;
      eligibleQuantity: number;
      selectedItemId: string | null;
      diagnostics?: PplSelectionScanDiagnostics;
    }
  | {
      ok: false;
      code:
        | "selection_disabled"
        | "order_not_found"
        | "order_not_active"
        | "unsupported_order_kind"
        | "priced_bucket_mismatch"
        | "shortage"
        | "scan_limit_reached"
        | "availability_interest_only"
        | "historical_delivery_suppression_unavailable";
      reasons: string[];
      eligibleQuantity?: number;
      diagnostics?: PplSelectionScanDiagnostics;
    }
> {
  if (!isPplSelectionEnabled()) {
    return {
      ok: false,
      code: "selection_disabled",
      reasons: ["ppl_selection_disabled"],
    };
  }

  const order = await findLeadOrderById(input.orderId, db);
  if (!order) {
    return { ok: false, code: "order_not_found", reasons: ["order_not_found"] };
  }
  if (agedPplFulfillmentBlocker(order)) {
    return {
      ok: false,
      code: "availability_interest_only",
      reasons: ["availability_interest_only"],
    };
  }
  if (order.status !== "active" || order.canceledAt || order.completedAt || order.pausedAt) {
    return { ok: false, code: "order_not_active", reasons: ["order_not_active"] };
  }
  if (order.orderKind && order.orderKind !== "pay_per_lead") {
    return {
      ok: false,
      code: "unsupported_order_kind",
      reasons: [`order_kind_${order.orderKind}`],
    };
  }

  const { bucketResolution } = await selectionBucketsForOrder(
    order,
    parseCommerceAgeBucketKeys(input.commerceAgeBucketKeys),
    db
  );
  if (!bucketResolution.ok) {
    return {
      ok: false,
      code: bucketResolution.code,
      reasons: bucketResolution.reasons,
    };
  }
  const commerceAgeBucketKeys = bucketResolution.commerceAgeBucketKeys;
  const exclusions = await listActiveExclusions(db);
  const scan = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: order.nicheKey,
      states: parseOrderStates(order.statesJson),
      commerceAgeBucketKeys,
      clientAccountId: order.clientAccountId,
      exclusions,
      evaluatedAt: new Date(),
      targetEligible: 1 + PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN,
      excludeInventoryItemIds: input.excludeInventoryItemIds,
      excludePhoneFingerprints: input.excludePhoneFingerprints,
      excludeEmailFingerprints: input.excludeEmailFingerprints,
    },
    db
  );
  if (scan.suppressionUnavailable) return historicalDeliverySuppressionFailure();
  const eligible = scan.candidates;

  if (eligible.length === 0) {
    if (scan.scanCeilingHit) {
      return {
        ok: false,
        code: "scan_limit_reached",
        reasons: ["candidate_scan_incomplete"],
        eligibleQuantity: 0,
        diagnostics: buildScanDiagnostics({
          requestedQuantity: 1,
          selectedQuantity: 0,
          eligibleQuantity: 0,
          rowsScanned: scan.rowsScanned,
          pagesRead: scan.pagesRead,
          scanCeilingHit: true,
        }),
      };
    }
    return {
      ok: false,
      code: "shortage",
      reasons: ["eligible_inventory_shortage"],
      eligibleQuantity: 0,
      diagnostics: buildScanDiagnostics({
        requestedQuantity: 1,
        selectedQuantity: 0,
        eligibleQuantity: 0,
        rowsScanned: scan.rowsScanned,
        pagesRead: scan.pagesRead,
        scanCeilingHit: false,
      }),
    };
  }

  return {
    ok: true,
    orderId: order.id,
    eligibleQuantity: eligible.length,
    selectedItemId: eligible[0]?.item.id ?? null,
    diagnostics: buildScanDiagnostics({
      requestedQuantity: 1,
      selectedQuantity: 1,
      eligibleQuantity: eligible.length,
      rowsScanned: scan.rowsScanned,
      pagesRead: scan.pagesRead,
      scanCeilingHit: scan.scanCeilingHit,
    }),
  };
}

async function selectionBucketsForOrder(
  order: { id: string; notes?: string | null },
  requestBuckets: CommerceAgeBucketRequestKey[],
  db: PrismaClient
) {
  const pricedLine = await loadPricedPplOrderLine(order.id, db);
  const portalLock = pricedLine ? null : await loadPortalAgeSelectionLock(order.id, db);
  const aged = readClientAgedCommerceOptions(order.notes);
  return {
    pricedLine,
    portalLock,
    bucketResolution: resolveSelectionCommerceBuckets({
      requestBuckets,
      pricedCommerceAgeBucketKey: pricedLine?.commerceAgeBucketKey ?? null,
      portalSelectionLock: portalLock?.commerceAgeBucketKeys ?? null,
      shortfallPolicy: aged.shortfallPolicy,
    }),
  };
}

export async function resolveSelectionContext(
  input: {
    orderId: string;
    commerceAgeBucketKeys?: unknown;
    requestedQuantity?: number;
  },
  db: PrismaClient
): Promise<
  | {
      ok: true;
      order: NonNullable<Awaited<ReturnType<typeof findLeadOrderById>>>;
      commerceAgeBucketKeys: CommerceAgeBucketRequestKey[];
      requestedQuantity: number;
      exclusions: ProtectedAgentExclusionRecord[];
      pricedLine: Awaited<ReturnType<typeof loadPricedPplOrderLine>>;
    }
  | { ok: false; result: PplInventorySelectionResult }
> {
  if (!isPplSelectionEnabled()) {
    return {
      ok: false,
      result: {
        ok: false,
        code: "selection_disabled",
        reasons: ["ppl_selection_disabled"],
      },
    };
  }

  const order = await findLeadOrderById(input.orderId, db);
  if (!order) {
    return {
      ok: false,
      result: { ok: false, code: "order_not_found", reasons: ["order_not_found"] },
    };
  }
  if (agedPplFulfillmentBlocker(order)) {
    return {
      ok: false,
      result: {
        ok: false,
        code: "availability_interest_only",
        reasons: ["availability_interest_only"],
      },
    };
  }

  if (order.status !== "active" || order.canceledAt || order.completedAt || order.pausedAt) {
    return {
      ok: false,
      result: { ok: false, code: "order_not_active", reasons: ["order_not_active"] },
    };
  }

  if (order.orderKind && order.orderKind !== "pay_per_lead") {
    return {
      ok: false,
      result: {
        ok: false,
        code: "unsupported_order_kind",
        reasons: [`order_kind_${order.orderKind}`],
      },
    };
  }

  const requestBuckets = parseCommerceAgeBucketKeys(input.commerceAgeBucketKeys);
  const { pricedLine, portalLock, bucketResolution } = await selectionBucketsForOrder(
    order,
    requestBuckets,
    db
  );
  const quantityResolution = resolveAuthoritativeRequestedQuantity({
    requestQuantity: input.requestedQuantity,
    pricedRequestedQuantity: pricedLine?.requestedQuantity ?? portalLock?.requestedQuantity ?? null,
    orderRequestedQuantity: order.requestedQuantity ?? null,
    orderLeadVolume: order.leadVolume ?? null,
  });
  if (!quantityResolution.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        code: quantityResolution.code,
        reasons: quantityResolution.reasons,
        requestedQuantity: quantityResolution.requestedQuantity,
      },
    };
  }
  const requestedQuantity = quantityResolution.requestedQuantity;
  const quantityValidation = validatePplRequestedQuantity(requestedQuantity);
  if (!quantityValidation.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        code: quantityValidation.code,
        reasons: [quantityValidation.code],
        requestedQuantity,
      },
    };
  }

  if (!bucketResolution.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        code: bucketResolution.code,
        reasons: bucketResolution.reasons,
        requestedQuantity,
      },
    };
  }
  const commerceAgeBucketKeys = bucketResolution.commerceAgeBucketKeys;

  const exclusions = await listActiveExclusions(db);

  return {
    ok: true,
    order,
    commerceAgeBucketKeys,
    requestedQuantity,
    exclusions,
    pricedLine,
  };
}

async function maybeAttachInventoryFunnel(
  result: PplInventorySelectionResult,
  input: {
    orderId: string;
    commerceAgeBucketKeys?: unknown;
    requestedQuantity?: number;
  },
  db: PrismaClient
): Promise<PplInventorySelectionResult> {
  const counter = (db.leadInventoryItem as { count?: unknown } | undefined)?.count;
  if (typeof counter !== "function") return result;
  const { diagnosePplInventorySelection } = await import(
    "./inventory-selection-funnel-diagnostic.js"
  );
  const diagnosed = await diagnosePplInventorySelection(input, db);
  if (!diagnosed.ok) return result;
  return { ...result, inventoryFunnel: diagnosed.report };
}

export async function previewPplInventorySelection(
  input: {
    orderId: string;
    commerceAgeBucketKeys?: unknown;
    requestedQuantity?: number;
  },
  db: PrismaClient = prisma
): Promise<PplInventorySelectionResult> {
  const context = await resolveSelectionContext(input, db);
  if (!context.ok) return context.result;

  const { order, commerceAgeBucketKeys, requestedQuantity, exclusions, pricedLine } = context;
  const evaluatedAt = new Date();
  const targetEligible = requestedQuantity + PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN;
  const scan = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: order.nicheKey,
      states: parseOrderStates(order.statesJson),
      commerceAgeBucketKeys,
      clientAccountId: order.clientAccountId,
      exclusions,
      evaluatedAt,
      targetEligible,
    },
    db
  );
  if (scan.suppressionUnavailable) return historicalDeliverySuppressionFailure();

  const eligibleQuantity = scan.candidates.length;
  const selected = scan.candidates.slice(0, requestedQuantity);
  const selectedQuantity = selected.length;
  const attachEconomics = (selectedQty: number, scanLimitReached = false) =>
    pricedLine && pricedLine.unitPriceCents >= 1 && pricedLine.lineTotalCents >= 1
      ? {
          economics: computePartialFulfillmentEconomics({
            requestedQuantity,
            selectedQuantity: selectedQty,
            unitPriceCents: pricedLine.unitPriceCents,
            scanLimitReached,
          }),
          pricedCommerceAgeBucketKey: pricedLine.commerceAgeBucketKey,
          unitPriceCents: pricedLine.unitPriceCents,
          pricingVersion: pricedLine.pricingVersion,
        }
      : {};

  if (
    isIncompleteCandidateSearch({
      scanCeilingHit: scan.scanCeilingHit,
      selectedQuantity,
      requestedQuantity,
    })
  ) {
    return maybeAttachInventoryFunnel(
      {
        ...buildScanLimitReachedResult({
          requestedQuantity,
          eligibleQuantity,
          rowsScanned: scan.rowsScanned,
          pagesRead: scan.pagesRead,
          exclusionCounts: scan.exclusionCounts,
        }),
        ...attachEconomics(0, true),
      },
      input,
      db
    );
  }

  const shortfallQuantity = computeShortfallQuantity(requestedQuantity, selectedQuantity);
  const diagnostics = buildScanDiagnostics({
    requestedQuantity,
    selectedQuantity,
    eligibleQuantity,
    rowsScanned: scan.rowsScanned,
    pagesRead: scan.pagesRead,
    scanCeilingHit: scan.scanCeilingHit,
  });

  if (selectedQuantity === 0) {
    return maybeAttachInventoryFunnel(
      {
        ok: false,
        code: "no_inventory",
        reasons: ["eligible_inventory_shortage"],
        eligibleQuantity: 0,
        requestedQuantity,
        selectedQuantity: 0,
        shortfallQuantity: requestedQuantity,
        exclusionCounts: scan.exclusionCounts,
        diagnostics,
        ...attachEconomics(0),
      },
      input,
      db
    );
  }

  return maybeAttachInventoryFunnel(
    {
      ok: true,
      orderId: order.id,
      requestedQuantity,
      selectedQuantity,
      eligibleQuantity,
      shortfallQuantity,
      selectedItemIds: selected.map((candidate) => candidate.item.id),
      commerceAgeBucketKeys,
      exclusionCounts: scan.exclusionCounts,
      diagnostics,
      ...attachEconomics(selectedQuantity),
    },
    input,
    db
  );
}

export async function commitPplInventorySelection(
  input: {
    orderId: string;
    commerceAgeBucketKeys?: unknown;
    requestedQuantity?: number;
    idempotencyKey: string;
  },
  db: PrismaClient = prisma
): Promise<PplInventorySelectionResult> {
  const batchKey = input.idempotencyKey.trim();
  if (!batchKey) {
    return {
      ok: false,
      code: "idempotency_replay_failed",
      reasons: ["idempotency_key_required"],
    };
  }

  const existingAllocations = await db.leadAllocation.findMany({
    where: {
      idempotencyKey: { startsWith: buildPplSelectionBatchPrefix(batchKey) },
    },
    select: { id: true, leadInventoryItemId: true, leadOrderId: true },
    orderBy: { createdAt: "asc" },
  });
  if (existingAllocations.length > 0) {
    const orderId = existingAllocations[0]?.leadOrderId ?? input.orderId.trim();
    const order = await findLeadOrderById(orderId, db);
    if (order && agedPplFulfillmentBlocker(order)) {
      return {
        ok: false,
        code: "availability_interest_only",
        reasons: ["availability_interest_only"],
      };
    }
    const pricedLine = await loadPricedPplOrderLine(orderId, db);
    const portalLock = pricedLine ? null : await loadPortalAgeSelectionLock(orderId, db);
    const requestedQuantity =
      input.requestedQuantity ??
      order?.requestedQuantity ??
      portalLock?.requestedQuantity ??
      order?.leadVolume ??
      existingAllocations.length;
    const selectedQuantity = existingAllocations.length;
    const commerceAgeBucketKeys = pricedLine
      ? [pricedLine.commerceAgeBucketKey]
      : (portalLock?.commerceAgeBucketKeys ??
        parseCommerceAgeBucketKeys(input.commerceAgeBucketKeys));
    return {
      ok: true,
      orderId,
      requestedQuantity,
      selectedQuantity,
      eligibleQuantity: selectedQuantity,
      shortfallQuantity: computeShortfallQuantity(requestedQuantity, selectedQuantity),
      selectedItemIds: existingAllocations
        .map((allocation) => allocation.leadInventoryItemId)
        .filter((itemId): itemId is string => itemId != null),
      allocationIds: existingAllocations.map((allocation) => allocation.id),
      commerceAgeBucketKeys,
      ...(pricedLine && pricedLine.unitPriceCents >= 1 && pricedLine.lineTotalCents >= 1
        ? {
            economics: computePartialFulfillmentEconomics({
              requestedQuantity,
              selectedQuantity,
              unitPriceCents: pricedLine.unitPriceCents,
            }),
            pricedCommerceAgeBucketKey: pricedLine.commerceAgeBucketKey,
            unitPriceCents: pricedLine.unitPriceCents,
            pricingVersion: pricedLine.pricingVersion,
          }
        : {}),
    };
  }

  const context = await resolveSelectionContext(input, db);
  if (!context.ok) return context.result;

  const { order, commerceAgeBucketKeys, requestedQuantity, exclusions, pricedLine } = context;
  const evaluatedAt = new Date();
  const targetEligible = requestedQuantity + PPL_SELECTION_ELIGIBLE_SAFETY_MARGIN;
  const scan = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: order.nicheKey,
      states: parseOrderStates(order.statesJson),
      commerceAgeBucketKeys,
      clientAccountId: order.clientAccountId,
      exclusions,
      evaluatedAt,
      targetEligible,
    },
    db
  );
  if (scan.suppressionUnavailable) return historicalDeliverySuppressionFailure();

  const eligible = scan.candidates;
  const eligibleQuantity = eligible.length;
  const selected = eligible.slice(0, requestedQuantity);
  const attachEconomics = (selectedQty: number, scanLimitReached = false) =>
    pricedLine && pricedLine.unitPriceCents >= 1 && pricedLine.lineTotalCents >= 1
      ? {
          economics: computePartialFulfillmentEconomics({
            requestedQuantity,
            selectedQuantity: selectedQty,
            unitPriceCents: pricedLine.unitPriceCents,
            scanLimitReached,
          }),
          pricedCommerceAgeBucketKey: pricedLine.commerceAgeBucketKey,
          unitPriceCents: pricedLine.unitPriceCents,
          pricingVersion: pricedLine.pricingVersion,
        }
      : {};

  // Fail closed: never reserve a partial set when the candidate search was truncated.
  if (
    isIncompleteCandidateSearch({
      scanCeilingHit: scan.scanCeilingHit,
      selectedQuantity: selected.length,
      requestedQuantity,
    })
  ) {
    return maybeAttachInventoryFunnel(
      {
        ...buildScanLimitReachedResult({
          requestedQuantity,
          eligibleQuantity,
          rowsScanned: scan.rowsScanned,
          pagesRead: scan.pagesRead,
          exclusionCounts: scan.exclusionCounts,
        }),
        ...attachEconomics(0, true),
      },
      input,
      db
    );
  }

  if (selected.length === 0) {
    const diagnostics = buildScanDiagnostics({
      requestedQuantity,
      selectedQuantity: 0,
      eligibleQuantity: 0,
      rowsScanned: scan.rowsScanned,
      pagesRead: scan.pagesRead,
      scanCeilingHit: scan.scanCeilingHit,
    });
    return maybeAttachInventoryFunnel(
      {
        ok: false,
        code: "no_inventory",
        reasons: ["eligible_inventory_shortage"],
        eligibleQuantity: 0,
        requestedQuantity,
        selectedQuantity: 0,
        shortfallQuantity: requestedQuantity,
        exclusionCounts: scan.exclusionCounts,
        diagnostics,
        ...attachEconomics(0),
      },
      input,
      db
    );
  }

  const allocationIds: string[] = [];
  const shortfallForDecision =
    selected.length < requestedQuantity
      ? `shortfall_${requestedQuantity - selected.length}`
      : null;

  for (let attempt = 0; attempt < MAX_SELECTION_SERIALIZABLE_ATTEMPTS; attempt += 1) {
    allocationIds.length = 0;
    try {
      await db.$transaction(
        async (tx) => {
          const reservationEvaluatedAt = new Date();
          for (const candidate of selected) {
            await revalidateCandidateUnderLock(
              tx,
              candidate.item.id,
              reservationEvaluatedAt,
              order.nicheKey,
              order.clientAccountId
            );

            const allocation = await tx.leadAllocation.create({
              data: {
                sourceLeadEventId: candidate.sourceLeadEvent.id,
                leadOrderId: order.id,
                clientAccountId: order.clientAccountId,
                leadInventoryItemId: candidate.item.id,
                status: "shadow",
                allocationPolicyVersion: PPL_ALLOCATION_POLICY_VERSION,
                decisionReasonsJson: [
                  "ppl_aged_inventory_selection",
                  candidate.commerceAgeBucketKey ?? "commerce_bucket_unresolved",
                  ...(shortfallForDecision ? [shortfallForDecision] : []),
                ],
                candidateCount: eligible.length,
                idempotencyKey: buildPplSelectionAllocationIdempotencyKey(
                  batchKey,
                  candidate.item.id
                ),
                proposedAt: evaluatedAt,
              },
            });

            await tx.leadOrder.update({
              where: { id: order.id },
              data: { proposedQuantity: { increment: 1 } },
            });

            const reservationIdempotencyKey = buildReservationIdempotencyKey(allocation.id);
            const reserveResult = await reserveLeadAllocationAtomicTx(
              allocation.id,
              reservationIdempotencyKey,
              tx
            );
            if (!reserveResult.reserved) {
              throw new Error("reservation_failed");
            }

            allocationIds.push(allocation.id);
          }
        },
        {
          isolationLevel: PrismaNamespace.TransactionIsolationLevel.Serializable,
          maxWait: PPL_SELECTION_TRANSACTION_MAX_WAIT_MS,
          timeout: PPL_SELECTION_TRANSACTION_TIMEOUT_MS,
        }
      );
      break;
    } catch (err) {
      if (err instanceof Error) {
        if (err.message === CONSUMER_AGE_REVALIDATION_FAILED) {
          // Serializable TX rolled back — no partial reservation remains.
          return {
            ok: false,
            code: "consumer_age_required",
            reasons: [CONSUMER_AGE_REVALIDATION_FAILED],
            eligibleQuantity,
            requestedQuantity,
            selectedQuantity: 0,
            shortfallQuantity: requestedQuantity,
            exclusionCounts: scan.exclusionCounts,
            diagnostics: buildScanDiagnostics({
              requestedQuantity,
              selectedQuantity: 0,
              eligibleQuantity,
              rowsScanned: scan.rowsScanned,
              pagesRead: scan.pagesRead,
              scanCeilingHit: scan.scanCeilingHit,
            }),
          };
        }
        if (err.message === BUYER_READY_REVALIDATION_FAILED) {
          return {
            ok: false,
            code: "not_buyer_ready",
            reasons: [BUYER_READY_REVALIDATION_FAILED],
            eligibleQuantity,
            requestedQuantity,
            selectedQuantity: 0,
            shortfallQuantity: requestedQuantity,
            exclusionCounts: scan.exclusionCounts,
            diagnostics: buildScanDiagnostics({
              requestedQuantity,
              selectedQuantity: 0,
              eligibleQuantity,
              rowsScanned: scan.rowsScanned,
              pagesRead: scan.pagesRead,
              scanCeilingHit: scan.scanCeilingHit,
            }),
          };
        }
        if (err.message === AGED_SALE_INTAKE_REVALIDATION_FAILED) {
          return {
            ok: false,
            code: "shortage",
            reasons: [AGED_SALE_INTAKE_REVALIDATION_FAILED],
            eligibleQuantity,
            requestedQuantity,
            selectedQuantity: 0,
            shortfallQuantity: requestedQuantity,
            exclusionCounts: scan.exclusionCounts,
            diagnostics: buildScanDiagnostics({
              requestedQuantity,
              selectedQuantity: 0,
              eligibleQuantity,
              rowsScanned: scan.rowsScanned,
              pagesRead: scan.pagesRead,
              scanCeilingHit: scan.scanCeilingHit,
            }),
          };
        }
        if (err.message === ORIGIN_CLIENT_INELIGIBLE) {
          return {
            ok: false,
            code: "shortage",
            reasons: [ORIGIN_CLIENT_INELIGIBLE],
            eligibleQuantity,
            requestedQuantity,
            selectedQuantity: 0,
            shortfallQuantity: requestedQuantity,
            exclusionCounts: scan.exclusionCounts,
            diagnostics: buildScanDiagnostics({
              requestedQuantity,
              selectedQuantity: 0,
              eligibleQuantity,
              rowsScanned: scan.rowsScanned,
              pagesRead: scan.pagesRead,
              scanCeilingHit: scan.scanCeilingHit,
            }),
          };
        }
        if (
          err.message === "inventory_revalidation_failed" ||
          err.message === "company_sheets_internal_pilot" ||
          err.message === "inventory_reserve_failed" ||
          err.message === "reservation_failed" ||
          err.message === "capacity_claim_failed"
        ) {
          // Domain-only reasons; never forward driver/SQL text.
          return {
            ok: false,
            code: "shortage",
            reasons: [err.message],
            eligibleQuantity,
            requestedQuantity,
            selectedQuantity: 0,
            shortfallQuantity: requestedQuantity,
            exclusionCounts: scan.exclusionCounts,
            diagnostics: buildScanDiagnostics({
              requestedQuantity,
              selectedQuantity: 0,
              eligibleQuantity,
              rowsScanned: scan.rowsScanned,
              pagesRead: scan.pagesRead,
              scanCeilingHit: scan.scanCeilingHit,
            }),
          };
        }
      }
      if (isPrismaSerializableConflict(err)) {
        if (attempt + 1 < MAX_SELECTION_SERIALIZABLE_ATTEMPTS) {
          continue;
        }
        // Serializable TX rolled back — no partial reservation remains.
        return {
          ok: false,
          code: "reservation_conflict",
          reasons: [INVENTORY_CHANGED_RETRY_REASON],
          eligibleQuantity,
          requestedQuantity,
          selectedQuantity: 0,
          shortfallQuantity: requestedQuantity,
        };
      }
      throw err;
    }
  }

  const selectedQuantity = selected.length;
  const shortfallQuantity = computeShortfallQuantity(requestedQuantity, selectedQuantity);

  return {
    ok: true,
    orderId: order.id,
    requestedQuantity,
    selectedQuantity,
    eligibleQuantity,
    shortfallQuantity,
    selectedItemIds: selected.map((candidate) => candidate.item.id),
    allocationIds,
    commerceAgeBucketKeys,
    exclusionCounts: scan.exclusionCounts,
    diagnostics: buildScanDiagnostics({
      requestedQuantity,
      selectedQuantity,
      eligibleQuantity,
      rowsScanned: scan.rowsScanned,
      pagesRead: scan.pagesRead,
      scanCeilingHit: scan.scanCeilingHit,
    }),
    ...attachEconomics(selectedQuantity),
  };
}

export async function releasePplAllocation(
  input: { allocationId: string; reason: string },
  db: PrismaClient = prisma
): Promise<
  | { ok: true }
  | {
      ok: false;
      code:
        | "allocation_not_found"
        | "buyer_already_delivered"
        | "invalid_allocation_status"
        | "release_transition_failed";
    }
> {
  const allocationId = input.allocationId.trim();
  const allocation = await db.leadAllocation.findUnique({
    where: { id: allocationId },
    select: {
      id: true,
      status: true,
      leadOrderId: true,
      leadInventoryItemId: true,
    },
  });
  if (!allocation) {
    return { ok: false, code: "allocation_not_found" };
  }

  const delivered = await db.buyerDeliveredIdentity.findFirst({
    where: { leadAllocationId: allocation.id },
    select: { id: true },
  });
  if (delivered) {
    return { ok: false, code: "buyer_already_delivered" };
  }

  const replacementLocked = await db.leadReplacementRequest.findFirst({
    where: {
      OR: [
        { originalAllocationId: allocation.id },
        { replacementAllocationId: allocation.id },
      ],
      status: { in: ["requested", "approved", "fulfilled"] },
    },
    select: { id: true },
  });
  if (replacementLocked) {
    return { ok: false, code: "buyer_already_delivered" };
  }

  if (allocation.status !== "reserved") {
    return { ok: false, code: "invalid_allocation_status" };
  }

  const now = new Date();
  try {
    await db.$transaction(async (tx) => {
      const released = await tx.leadAllocation.updateMany({
        where: { id: allocation.id, status: "reserved" },
        data: {
          status: "released",
          releasedAt: now,
          releaseReasonJson: { code: input.reason.trim(), detail: null },
        },
      });
      if (released.count !== 1) throw new Error("release_transition_failed");

      const orderUpdated = await tx.$executeRaw`
        UPDATE "LeadOrder"
        SET
          "reservedQuantity" = "reservedQuantity" - 1,
          "updatedAt" = ${now}
        WHERE id = ${allocation.leadOrderId}
          AND "reservedQuantity" > 0
      `;
      if (orderUpdated !== 1) throw new Error("release_transition_failed");

      if (allocation.leadInventoryItemId) {
        const itemUpdated = await tx.leadInventoryItem.updateMany({
          where: {
            id: allocation.leadInventoryItemId,
            status: "reserved",
          },
          data: {
            status: "available",
            reservedAt: null,
          },
        });
        if (itemUpdated.count !== 1) throw new Error("release_transition_failed");
      }
    });
  } catch (err) {
    if (err instanceof Error && err.message === "release_transition_failed") {
      return { ok: false, code: "release_transition_failed" };
    }
    throw err;
  }

  return { ok: true };
}
