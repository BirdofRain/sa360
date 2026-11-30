import assert from "node:assert/strict";
import test from "node:test";

import { FUNNEL_DUPLICATION_FORBIDDEN } from "./funnel-management.js";
import {
  NATIVE_FUNNEL_DUPLICATE_FORBIDDEN,
  cloneNativeFunnelContent,
  isNativeFunnelPublicPath,
  nativeFunnelAttribution,
  nativeFunnelContentEquals,
  nativeFunnelDraftsEnabled,
  nativeFunnelPubliclyAccessible,
  nativeFunnelPublicRenderingEnabled,
  nativeFunnelPublicRoute,
  nativeFunnelSchedulingAssociation,
  nativeFunnelTemplate,
  normalizeNativeFunnelSlug,
  planNativeFunnelDuplicate,
  suggestDuplicateSlug,
  validateNativeFunnelContent,
  validateNativeFunnelName,
  validateNativeFunnelNote,
  type NativeFunnelContent,
} from "./native-funnel.js";

const CONTENT: NativeFunnelContent = {
  headline: "Veteran mortgage protection",
  subheadline: "A short plain-text line.",
  bodyCopy: ["First paragraph.", "Second paragraph."],
  ctaLabel: "Get a quote",
};

test("both native funnel flags are off unless the value is exactly true", () => {
  for (const value of [undefined, null, "", "1", "TRUE", "yes", "false"]) {
    assert.equal(nativeFunnelDraftsEnabled(value), false);
    assert.equal(nativeFunnelPublicRenderingEnabled(value), false);
  }
  assert.equal(nativeFunnelDraftsEnabled("true"), true);
  assert.equal(nativeFunnelPublicRenderingEnabled("true"), true);
});

test("slug normalization accepts a bare slug or a /f/ route and lowercases it", () => {
  for (const input of ["vet-offer", "/f/vet-offer", "  VET-Offer  ", "/f/VET-OFFER"]) {
    const result = normalizeNativeFunnelSlug(input);
    assert.ok(result.ok, `expected ${input} to normalize`);
    assert.equal(result.slug, "vet-offer");
    assert.equal(result.publicRoute, "/f/vet-offer");
  }
});

test("slug normalization rejects application paths, hosts, and unsafe values", () => {
  for (const input of [
    "",
    "a",
    "/get-started",
    "/portal/orders",
    "https://go.example.com/learn",
    "go.example.com/learn",
    "/f/vet offer",
    "/f/vet_offer",
    "/f/-vet",
    "/f/vet/offer",
    "/f/vet?utm=1",
    "/f/<script>",
    "/f/javascript:alert(1)",
    "/f/../get-started",
    `/f/${"v".repeat(64)}`,
  ]) {
    assert.equal(normalizeNativeFunnelSlug(input).ok, false, `expected ${input} to be rejected`);
  }
});

test("public path matching only covers legal native routes", () => {
  assert.equal(isNativeFunnelPublicPath("/f/vet-offer"), true);
  assert.equal(isNativeFunnelPublicPath("/f/vet-offer/"), true);
  assert.equal(isNativeFunnelPublicPath("/f/vet-offer/extra"), false);
  assert.equal(isNativeFunnelPublicPath("/f/"), false);
  assert.equal(isNativeFunnelPublicPath("/f"), false);
  assert.equal(isNativeFunnelPublicPath("/get-started"), false);
  assert.equal(isNativeFunnelPublicPath("/portal"), false);
});

test("content validation collapses whitespace and rejects markup or injection", () => {
  const ok = validateNativeFunnelContent({
    headline: "  Veteran   mortgage protection ",
    subheadline: "",
    bodyCopy: ["  One  paragraph  "],
    ctaLabel: "Get a quote",
  });
  assert.ok(ok.ok);
  assert.equal(ok.content.headline, "Veteran mortgage protection");
  assert.equal(ok.content.subheadline, "");
  assert.deepEqual(ok.content.bodyCopy, ["One paragraph"]);

  for (const headline of [
    "<b>bold</b>",
    "javascript:alert(1)",
    "data:text/html,x",
    "&#x3c;script&#x3e;",
    "line\u0000break",
    "x".repeat(161),
    "",
    42,
  ]) {
    const result = validateNativeFunnelContent({ ...CONTENT, headline });
    assert.equal(result.ok, false, `expected headline ${String(headline)} to be rejected`);
  }
});

test("content validation rejection does not echo the rejected string", () => {
  const secret = "<script>steal()</script>";
  const result = validateNativeFunnelContent({ ...CONTENT, headline: secret });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(JSON.stringify(result.issues).includes("steal"), false);
});

test("content validation rejects unknown fields and oversized body copy", () => {
  const unknown = validateNativeFunnelContent({ ...CONTENT, schedulingUrl: "https://x.example" });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.ok(unknown.issues.some((issue) => issue.path === "schedulingUrl"));
  }
  const tooMany = validateNativeFunnelContent({
    ...CONTENT,
    bodyCopy: Array.from({ length: 9 }, (_, index) => `Paragraph ${index}.`),
  });
  assert.equal(tooMany.ok, false);
});

test("name and note validation stay plain text", () => {
  assert.deepEqual(validateNativeFunnelName("  Vet  offer "), { ok: true, name: "Vet offer" });
  assert.equal(validateNativeFunnelName("<b>x</b>").ok, false);
  assert.equal(validateNativeFunnelName("").ok, false);
  assert.deepEqual(validateNativeFunnelNote(null), { ok: true, note: null });
  assert.deepEqual(validateNativeFunnelNote(""), { ok: true, note: null });
  assert.deepEqual(validateNativeFunnelNote("Launch copy"), { ok: true, note: "Launch copy" });
  assert.equal(validateNativeFunnelNote("<i>x</i>").ok, false);
});

test("clone and equality are structural, not referential", () => {
  const copy = cloneNativeFunnelContent(CONTENT);
  assert.notEqual(copy.bodyCopy, CONTENT.bodyCopy);
  assert.equal(nativeFunnelContentEquals(copy, CONTENT), true);
  copy.bodyCopy.push("Third.");
  assert.equal(nativeFunnelContentEquals(copy, CONTENT), false);
  assert.equal(CONTENT.bodyCopy.length, 2);
});

test("a duplicate plan takes a new route and name and never inherits publication", () => {
  const planned = planNativeFunnelDuplicate({
    source: {
      name: "Vet offer",
      slug: "vet-offer",
      templateKey: "lal_scheduling_offer",
      draft: CONTENT,
    },
    requestedSlug: "vet-offer-copy",
  });
  assert.ok(planned.ok);
  assert.equal(planned.draft.slug, "vet-offer-copy");
  assert.equal(planned.draft.name, "Vet offer copy");
  assert.equal(planned.draft.lifecycle, "draft");
  assert.equal(planned.draft.leadDeliveryEnabled, false);
  assert.equal(planned.draft.publiclyAccessible, false);
  assert.equal(planned.draft.templateKey, "lal_scheduling_offer");
  assert.deepEqual(planned.draft.content, CONTENT);
  assert.deepEqual(planned.draft.forbidden, FUNNEL_DUPLICATION_FORBIDDEN);
});

test("a duplicate cannot reuse the source route", () => {
  const planned = planNativeFunnelDuplicate({
    source: { name: "Vet offer", slug: "vet-offer", templateKey: "lal_basic_lead_capture", draft: CONTENT },
    requestedSlug: "/f/VET-OFFER",
  });
  assert.equal(planned.ok, false);
  if (planned.ok) return;
  assert.equal(planned.issues[0]?.path, "slug");
});

test("duplicate slug suggestions skip taken routes", () => {
  assert.equal(suggestDuplicateSlug("vet-offer", []), "vet-offer-copy");
  assert.equal(suggestDuplicateSlug("vet-offer", ["vet-offer-copy"]), "vet-offer-copy-2");
  assert.equal(
    suggestDuplicateSlug("vet-offer-copy", ["vet-offer-copy", "/f/vet-offer-copy-2"]),
    "vet-offer-copy-3"
  );
  assert.equal(suggestDuplicateSlug("!", []), null);
});

test("forbidden duplicate fields are funnel_management_v1's list, unchanged", () => {
  assert.deepEqual(NATIVE_FUNNEL_DUPLICATE_FORBIDDEN, FUNNEL_DUPLICATION_FORBIDDEN);
  for (const field of [
    "prospects",
    "analytics_events",
    "conversion_counts",
    "delivery_receipts",
    "routing_associations",
    "credentials",
    "provider_funnel_id",
    "public_route_identity",
    "lead_delivery_activation",
  ]) {
    assert.ok(NATIVE_FUNNEL_DUPLICATE_FORBIDDEN.includes(field as never), `${field} must stay forbidden`);
  }
});

test("scheduling stays delegated to B01 and keyed by this funnel's own identity", () => {
  const association = nativeFunnelSchedulingAssociation({
    sourceFunnelId: "cfunnel000000000000000001",
    storeAvailable: false,
  });
  assert.equal(association.contractVersion, "lal_funnel_operator_settings_v1");
  assert.equal(association.persistence, "delegated_to_b01");
  assert.equal(association.sourceFunnelId, "cfunnel000000000000000001");
  assert.equal(
    association.adminEndpoint,
    "/admin/v1/source-funnels/cfunnel000000000000000001/operator-settings"
  );
  assert.equal(association.storeAvailable, false);

  const duplicate = nativeFunnelSchedulingAssociation({
    sourceFunnelId: "cfunnel000000000000000002",
    storeAvailable: false,
  });
  assert.notEqual(duplicate.sourceFunnelId, association.sourceFunnelId);
  assert.notEqual(duplicate.adminEndpoint, association.adminEndpoint);
});

test("attribution is per funnel and projects no counts", () => {
  const original = nativeFunnelAttribution({ sourceFunnelId: "src-1", slug: "vet-offer" });
  const duplicate = nativeFunnelAttribution({ sourceFunnelId: "src-2", slug: "vet-offer-copy" });
  assert.equal(original.sourceCampaignId, "sa360_funnel:vet-offer");
  assert.equal(original.publicRoute, "/f/vet-offer");
  assert.equal(original.provider, "sa360_hosted");
  assert.equal(original.countsAvailable, false);
  assert.notEqual(duplicate.sourceFunnelId, original.sourceFunnelId);
  assert.notEqual(duplicate.sourceCampaignId, original.sourceCampaignId);
});

test("only a published funnel with a published revision is publicly accessible", () => {
  assert.equal(nativeFunnelPubliclyAccessible({ lifecycle: "draft", publishedRevisionNumber: null }), false);
  assert.equal(nativeFunnelPubliclyAccessible({ lifecycle: "draft", publishedRevisionNumber: 3 }), false);
  assert.equal(nativeFunnelPubliclyAccessible({ lifecycle: "archived", publishedRevisionNumber: 3 }), false);
  assert.equal(nativeFunnelPubliclyAccessible({ lifecycle: "published", publishedRevisionNumber: null }), false);
  assert.equal(nativeFunnelPubliclyAccessible({ lifecycle: "published", publishedRevisionNumber: 3 }), true);
});

test("template keys are an allowlist and public routes are prefixed", () => {
  assert.equal(nativeFunnelTemplate("lal_basic_lead_capture"), "lal_basic_lead_capture");
  assert.equal(nativeFunnelTemplate("leadcapture:quiz"), null);
  assert.equal(nativeFunnelPublicRoute("vet-offer"), "/f/vet-offer");
});
