import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateAgedSaleEligibility } from "./aged-sale-eligibility.js";
import { evaluateProvenanceEligibility } from "./provenance-eligibility.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const EVALUATED_AT = new Date("2026-11-30T18:00:00.000Z");

function firstEntryDaysAgo(days: number): Date {
  return new Date(EVALUATED_AT.getTime() - days * DAY_MS);
}

function combinedEligibility(input: {
  firstSa360EntryAt: Date;
  originClientAccountId?: string | null;
  itemSourceProvider?: string | null;
  eventSourceProvider?: string | null;
  eventSourceSystem?: string | null;
  verifiedAcquisitionEvidenceId?: string | null;
}) {
  const agedSale = evaluateAgedSaleEligibility({
    firstSa360EntryAt: input.firstSa360EntryAt,
    evaluatedAt: EVALUATED_AT,
  });
  const provenance = evaluateProvenanceEligibility(input);
  return {
    eligible: agedSale.eligible && provenance.eligible,
    agedSale,
    provenance,
  };
}

describe("draft proof: compose 60-day and unresolved-origin gates", () => {
  it("keeps a confirmed-origin item blocked before 60 elapsed days", () => {
    const result = combinedEligibility({
      firstSa360EntryAt: firstEntryDaysAgo(59),
      originClientAccountId: "client_origin",
      itemSourceProvider: "manual_import",
      eventSourceProvider: "manual_import",
      eventSourceSystem: "csv_import",
    });

    assert.equal(result.agedSale.eligible, false);
    assert.equal(result.provenance.eligible, true);
    assert.equal(result.eligible, false);
  });

  it("newly excludes 60-day inventory whose import origin is unresolved", () => {
    const result = combinedEligibility({
      firstSa360EntryAt: firstEntryDaysAgo(60),
      originClientAccountId: null,
      itemSourceProvider: "manual_import",
      eventSourceProvider: "manual_import",
      eventSourceSystem: "csv_import",
    });

    assert.equal(result.agedSale.eligible, true);
    assert.equal(result.provenance.eligible, false);
    assert.equal(result.provenance.code, "unresolved_origin");
    assert.equal(result.eligible, false);
  });

  it("allows inventory only when both the 60-day and confirmed-origin gates pass", () => {
    const result = combinedEligibility({
      firstSa360EntryAt: firstEntryDaysAgo(61),
      originClientAccountId: "client_origin",
      itemSourceProvider: "manual_import",
      eventSourceProvider: "manual_import",
      eventSourceSystem: "csv_import",
    });

    assert.equal(result.agedSale.eligible, true);
    assert.equal(result.provenance.code, "eligible_confirmed_origin");
    assert.equal(result.eligible, true);
  });

  it("preserves the explicit verified-acquisition exception after 60 days", () => {
    const result = combinedEligibility({
      firstSa360EntryAt: firstEntryDaysAgo(61),
      originClientAccountId: null,
      itemSourceProvider: "manual_import",
      eventSourceProvider: "manual_import",
      eventSourceSystem: "csv_import",
      verifiedAcquisitionEvidenceId: "verified_acquisition_1",
    });

    assert.equal(result.agedSale.eligible, true);
    assert.equal(result.provenance.code, "eligible_verified_acquisition");
    assert.equal(result.eligible, true);
  });

  it("documents the canonical unstamped LeadCapture exception for runtime reconciliation", () => {
    const result = combinedEligibility({
      firstSa360EntryAt: firstEntryDaysAgo(61),
      originClientAccountId: null,
      itemSourceProvider: "leadcapture_io",
      eventSourceProvider: "leadcapture_io",
      eventSourceSystem: "leadcapture_io_nextgen",
    });

    assert.equal(result.agedSale.eligible, true);
    assert.equal(result.provenance.code, "eligible_leadcapture_unstamped");
    assert.equal(result.eligible, true);
  });
});
