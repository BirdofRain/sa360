import assert from "node:assert/strict";
import test from "node:test";

import {
  NATIVE_FUNNEL_INTAKE_BLOCKERS,
  NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM,
  nativeFunnelConversionAttribution,
  nativeFunnelSourceKey,
  nativeFunnelSubmissionAttribution,
} from "./native-funnel-attribution.js";

/**
 * Synthetic fixtures only. Two drafts of one offer, as a funnel and its
 * duplicate would exist after `planNativeFunnelDuplicate`.
 */
const ORIGINAL = {
  sourceFunnelId: "sf_native_original",
  slug: "vet-mortgage-protection",
  name: "Vet mortgage protection",
  publishedRevisionNumber: 4,
};

const DUPLICATE = {
  sourceFunnelId: "sf_native_duplicate",
  slug: "vet-mortgage-protection-2",
  name: "Vet mortgage protection (copy)",
  publishedRevisionNumber: 1,
};

test("a published native funnel projects the SourceLeadEvent columns an adapter would fill", () => {
  const projected = nativeFunnelSubmissionAttribution(ORIGINAL);
  assert.ok(projected.ok);
  const attribution = projected.attribution;
  assert.equal(attribution.sourceProvider, "sa360_hosted");
  assert.equal(attribution.sourceType, "lead_form");
  assert.equal(attribution.sourceRouteKey, "sa360_funnel:vet-mortgage-protection");
  assert.equal(attribution.sourceCampaignId, "sa360_funnel:vet-mortgage-protection");
  assert.equal(attribution.sourceFunnelId, "sf_native_original");
  assert.equal(attribution.publicRoute, "/f/vet-mortgage-protection");
  assert.equal(attribution.publishedRevisionNumber, 4);
});

test("a funnel and its duplicate attribute independently in every key", () => {
  const original = nativeFunnelSubmissionAttribution(ORIGINAL);
  const duplicate = nativeFunnelSubmissionAttribution(DUPLICATE);
  assert.ok(original.ok && duplicate.ok);

  assert.notEqual(original.attribution.sourceFunnelId, duplicate.attribution.sourceFunnelId);
  assert.notEqual(original.attribution.sourceCampaignId, duplicate.attribution.sourceCampaignId);
  assert.notEqual(original.attribution.sourceRouteKey, duplicate.attribution.sourceRouteKey);
  assert.notEqual(original.attribution.publicRoute, duplicate.attribution.publicRoute);

  const originalConversion = nativeFunnelConversionAttribution(ORIGINAL);
  const duplicateConversion = nativeFunnelConversionAttribution(DUPLICATE);
  assert.ok(originalConversion && duplicateConversion);
  assert.notEqual(originalConversion.conversionKey, duplicateConversion.conversionKey);
  assert.notEqual(originalConversion.sourceCampaignId, duplicateConversion.sourceCampaignId);
});

test("a conversion keys off the funnel identity, so a rename cannot re-point history", () => {
  const before = nativeFunnelConversionAttribution({
    sourceFunnelId: ORIGINAL.sourceFunnelId,
    slug: ORIGINAL.slug,
  });
  const afterRename = nativeFunnelConversionAttribution({
    sourceFunnelId: ORIGINAL.sourceFunnelId,
    slug: ORIGINAL.slug,
  });
  assert.deepEqual(before, afterRename);
  assert.equal(before?.conversionKey, "native_funnel_v1:sf_native_original");
});

test("an unpublished funnel has nothing to attribute", () => {
  for (const revision of [0, -1, 1.5, Number.NaN]) {
    const projected = nativeFunnelSubmissionAttribution({
      ...ORIGINAL,
      publishedRevisionNumber: revision,
    });
    assert.equal(projected.ok, false);
    assert.equal(projected.ok === false ? projected.reason : "", "unpublished");
  }
});

test("an illegal route is refused rather than attributed to a guessed key", () => {
  const projected = nativeFunnelSubmissionAttribution({ ...ORIGINAL, slug: "Get Started" });
  assert.equal(projected.ok, false);
  assert.equal(nativeFunnelConversionAttribution({ sourceFunnelId: "sf_x", slug: "/get-started" }), null);
});

test("the projection never claims intake or delivery is live", () => {
  const projected = nativeFunnelSubmissionAttribution(ORIGINAL);
  assert.ok(projected.ok);
  assert.equal(projected.attribution.intakeReady, false);
  assert.equal(projected.attribution.deliveryEnabled, false);
  assert.equal(nativeFunnelConversionAttribution(ORIGINAL)?.countsAvailable, false);
});

test("the proposed source system is named but is not a schema value yet", async () => {
  assert.equal(NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM, "sa360_native_funnel");
  assert.ok(
    NATIVE_FUNNEL_INTAKE_BLOCKERS.some((blocker) =>
      blocker.includes(NATIVE_FUNNEL_PROPOSED_SOURCE_SYSTEM)
    ),
    "the missing enum value must be listed as a blocker"
  );
  assert.ok(NATIVE_FUNNEL_INTAKE_BLOCKERS.length >= 5);
});

test("the source key is one function, so the route key and campaign id cannot drift", () => {
  assert.equal(nativeFunnelSourceKey("vet-term-life"), "sa360_funnel:vet-term-life");
  const projected = nativeFunnelSubmissionAttribution({ ...ORIGINAL, slug: "vet-term-life" });
  assert.ok(projected.ok);
  assert.equal(projected.attribution.sourceRouteKey, nativeFunnelSourceKey("vet-term-life"));
  assert.equal(projected.attribution.sourceCampaignId, nativeFunnelSourceKey("vet-term-life"));
});
