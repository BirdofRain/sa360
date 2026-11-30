import type { Prisma } from "@prisma/client";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Business policy confirmed 2026-11-30: inventory must dwell in SA360 for 60 elapsed days. */
export const AGED_SALE_MINIMUM_SA360_DWELL_DAYS = 60;
export const AGED_SALE_ELIGIBILITY_POLICY_VERSION =
  "aged-sale-first-sa360-entry-60d-v1";

export type AgedSaleEligibilityReason =
  | "first_sa360_entry_missing"
  | "first_sa360_entry_invalid"
  | "minimum_sa360_dwell_not_elapsed";

export type AgedSaleEligibilityResult =
  | {
      eligible: true;
      policyVersion: typeof AGED_SALE_ELIGIBILITY_POLICY_VERSION;
      eligibleAt: Date;
    }
  | {
      eligible: false;
      policyVersion: typeof AGED_SALE_ELIGIBILITY_POLICY_VERSION;
      reason: AgedSaleEligibilityReason;
      eligibleAt: Date | null;
    };

/**
 * Earliest instant that inventory received by SA360 can be sold as aged inventory.
 *
 * This is elapsed-duration math, not a local-calendar calculation, so DST and
 * timezone offsets cannot move the exact boundary.
 */
export function agedSaleEligibleAt(firstSa360EntryAt: Date): Date | null {
  const firstEntryMs = firstSa360EntryAt.getTime();
  if (!Number.isFinite(firstEntryMs)) return null;
  const eligibleAt = new Date(
    firstEntryMs + AGED_SALE_MINIMUM_SA360_DWELL_DAYS * MS_PER_DAY
  );
  return Number.isFinite(eligibleAt.getTime()) ? eligibleAt : null;
}

/** Latest first-entry timestamp eligible at one evaluation instant. */
export function agedSaleFirstEntryCutoff(evaluatedAt: Date): Date | null {
  const evaluatedMs = evaluatedAt.getTime();
  if (!Number.isFinite(evaluatedMs)) return null;
  const cutoff = new Date(
    evaluatedMs - AGED_SALE_MINIMUM_SA360_DWELL_DAYS * MS_PER_DAY
  );
  return Number.isFinite(cutoff.getTime()) ? cutoff : null;
}

/**
 * Canonical aged-sale predicate.
 *
 * `firstSa360EntryAt` is the durable `SourceLeadEvent.receivedAt` linked by
 * `LeadInventoryItem.sourceLeadEventId`. `LeadInventoryItem.generatedAt`
 * remains the original lead-generation timestamp for reporting and pricing.
 */
export function evaluateAgedSaleEligibility(input: {
  firstSa360EntryAt: Date | null | undefined;
  evaluatedAt: Date;
}): AgedSaleEligibilityResult {
  if (input.firstSa360EntryAt == null) {
    return {
      eligible: false,
      policyVersion: AGED_SALE_ELIGIBILITY_POLICY_VERSION,
      reason: "first_sa360_entry_missing",
      eligibleAt: null,
    };
  }

  const eligibleAt = agedSaleEligibleAt(input.firstSa360EntryAt);
  if (!eligibleAt || !Number.isFinite(input.evaluatedAt.getTime())) {
    return {
      eligible: false,
      policyVersion: AGED_SALE_ELIGIBILITY_POLICY_VERSION,
      reason: "first_sa360_entry_invalid",
      eligibleAt: null,
    };
  }

  if (input.evaluatedAt.getTime() < eligibleAt.getTime()) {
    return {
      eligible: false,
      policyVersion: AGED_SALE_ELIGIBILITY_POLICY_VERSION,
      reason: "minimum_sa360_dwell_not_elapsed",
      eligibleAt,
    };
  }

  return {
    eligible: true,
    policyVersion: AGED_SALE_ELIGIBILITY_POLICY_VERSION,
    eligibleAt,
  };
}

/**
 * SQL prefilter matching the canonical predicate's exact inclusive boundary.
 * Invalid/missing receipt timestamps fail closed before Node classification.
 */
export function agedSaleSourceEventWhere(
  evaluatedAt: Date
): Prisma.SourceLeadEventWhereInput {
  const cutoff = agedSaleFirstEntryCutoff(evaluatedAt);
  if (!cutoff) return { id: { in: [] } };
  return { receivedAt: { lte: cutoff } };
}
