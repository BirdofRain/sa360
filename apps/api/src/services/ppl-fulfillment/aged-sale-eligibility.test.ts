import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  AGED_SALE_MINIMUM_SA360_DWELL_DAYS,
  agedSaleFirstEntryCutoff,
  evaluateAgedSaleEligibility,
} from "./aged-sale-eligibility.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const EVALUATED_AT = new Date("2026-11-30T15:32:00.000Z");

function daysBeforeEvaluation(days: number): Date {
  return new Date(EVALUATED_AT.getTime() - days * DAY_MS);
}

describe("60-day aged-sale eligibility", () => {
  it("holds inventory at 59 elapsed days", () => {
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: daysBeforeEvaluation(59),
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(result.eligible, false);
    if (result.eligible) return;
    assert.equal(result.reason, "minimum_sa360_dwell_not_elapsed");
  });

  it("becomes eligible at the exact 60-day instant", () => {
    const firstEntry = daysBeforeEvaluation(AGED_SALE_MINIMUM_SA360_DWELL_DAYS);
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: firstEntry,
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(result.eligible, true);
    assert.equal(result.eligibleAt.toISOString(), EVALUATED_AT.toISOString());
    assert.equal(
      agedSaleFirstEntryCutoff(EVALUATED_AT)?.toISOString(),
      firstEntry.toISOString()
    );
  });

  it("allows inventory after 61 elapsed days", () => {
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: daysBeforeEvaluation(61),
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(result.eligible, true);
  });

  it("uses instants rather than local calendar dates across timezone offsets", () => {
    const firstEntry = new Date("2026-10-01T11:32:00.000-04:00");
    const sameBoundaryInTokyo = new Date("2026-12-01T00:32:00.000+09:00");

    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: firstEntry,
      evaluatedAt: sameBoundaryInTokyo,
    });

    assert.equal(result.eligible, true);
    assert.equal(result.eligibleAt.getTime(), sameBoundaryInTokyo.getTime());
  });

  it("fails closed when the verified first-entry timestamp is missing or invalid", () => {
    const missing = evaluateAgedSaleEligibility({
      firstSa360EntryAt: null,
      evaluatedAt: EVALUATED_AT,
    });
    const invalid = evaluateAgedSaleEligibility({
      firstSa360EntryAt: new Date(Number.NaN),
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(missing.eligible, false);
    if (!missing.eligible) assert.equal(missing.reason, "first_sa360_entry_missing");
    assert.equal(invalid.eligible, false);
    if (!invalid.eligible) assert.equal(invalid.reason, "first_sa360_entry_invalid");
  });

  it("fails closed when the eligibility instant exceeds the supported date range", () => {
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: new Date(8.64e15),
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(result.eligible, false);
    if (!result.eligible) assert.equal(result.reason, "first_sa360_entry_invalid");
  });

  it("does not reset the clock for duplicate intake or retry timestamps", () => {
    const firstEntry = daysBeforeEvaluation(61);
    const duplicateReceivedAt = daysBeforeEvaluation(1);

    const canonical = evaluateAgedSaleEligibility({
      firstSa360EntryAt: firstEntry,
      evaluatedAt: EVALUATED_AT,
    });
    const incorrectlyReset = evaluateAgedSaleEligibility({
      firstSa360EntryAt: duplicateReceivedAt,
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(canonical.eligible, true);
    assert.equal(incorrectlyReset.eligible, false);
  });

  it("starts historical imports from SA360 receipt, not original generation time", () => {
    const historicalLeadGeneratedAt = new Date("2022-01-01T00:00:00.000Z");
    const importedIntoSa360At = daysBeforeEvaluation(10);

    assert.ok(historicalLeadGeneratedAt < daysBeforeEvaluation(60));
    const result = evaluateAgedSaleEligibility({
      firstSa360EntryAt: importedIntoSa360At,
      evaluatedAt: EVALUATED_AT,
    });

    assert.equal(result.eligible, false);
  });
});
