/**
 * Mapping assertions for the keys the live active forms actually post.
 *
 * The key sets here were read from the provider's own delivery log — the exact
 * webhook bodies SA360 received — rather than reconstructed from the alias
 * table, so a gap asserted here is a gap a real lead hits.
 *
 * Two gaps are closed by alias additions and asserted below. The rest are
 * deliberately left as gaps, and are asserted as gaps so a later change cannot
 * close them the wrong way: a generic `buttons` key has no single meaning to
 * alias to, an age must never become a date of birth, and a campaign key has no
 * canonical attribute to land in because campaign identity comes from routing.
 * Closing any of those three needs a provider-side form change, not an alias.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { resolveIncomingPayloadFields } from "./incoming-field-resolution.js";
import { extractSourceAttributesFromPayload } from "./source-attribute-extractor.service.js";

const SOURCE_SYSTEM = "leadcapture_io_nextgen";
const RECEIVED_AT = "2026-12-01T12:00:00.000Z";

function resolve(raw: Record<string, unknown>) {
  return resolveIncomingPayloadFields(raw, { sourceSystem: SOURCE_SYSTEM });
}

function resolveAttributes(raw: Record<string, unknown>) {
  return extractSourceAttributesFromPayload(raw, {
    sourceSystem: SOURCE_SYSTEM,
    receivedAt: RECEIVED_AT,
  });
}

test("zippostal resolves as a postal code", () => {
  // LeadCapture's Zip/Postal field type posts this key by default, so the Self
  // Employed Health form's zip was being preserved as an unmapped field. Zip is
  // contact identity rather than a lead attribute, so it lands in `identity`.
  const res = resolve({ zippostal: "33101" });
  assert.equal(res.identity.zip, "33101");

  const extracted = extractSourceAttributesFromPayload(
    { zippostal: "33101" },
    { sourceSystem: SOURCE_SYSTEM, receivedAt: RECEIVED_AT }
  );
  assert.ok(
    !extracted.unmappedSourceFieldKeys.includes("zippostal"),
    "zippostal must no longer be reported as unmapped"
  );
});

test("the existing zip spellings still resolve", () => {
  for (const key of ["zip", "zip_code", "zipCode", "zipcode", "postal_code", "postalCode"]) {
    assert.equal(resolve({ [key]: "33101" }).identity.zip, "33101", `expected ${key} to resolve`);
  }
});

test("xxTrustedFormCertUrl resolves as the TrustedForm certificate url", () => {
  const certUrl = "https://cert.trustedform.com/example";
  const res = resolve({ xxTrustedFormCertUrl: certUrl });
  assert.equal(res.attributes.trustedform_cert_url, certUrl);

  const extracted = extractSourceAttributesFromPayload(
    { xxTrustedFormCertUrl: certUrl },
    { sourceSystem: SOURCE_SYSTEM, receivedAt: RECEIVED_AT }
  );
  assert.equal(extracted.sourceAttributes.trustedform_cert_url, certUrl);
  assert.ok(
    !extracted.unmappedSourceFieldKeys.includes("xxTrustedFormCertUrl"),
    "the certificate url must no longer be reported as unmapped"
  );
});

test("a reported age never becomes a date of birth", () => {
  // Three active forms post `age` with no birthday. Inventory and aged
  // eligibility need a date, and the temptation is to derive one. A derived
  // birthday is a fabricated fact about a person, so intake must keep the two
  // apart even when only one is present.
  const res = resolve({ age: "47" });
  assert.equal(String(res.attributes.age), "47");
  assert.equal(
    res.attributes.date_of_birth,
    undefined,
    "no date_of_birth may be synthesized from an age"
  );

  // And the reverse: a form that sends a birthday must not have it overwritten
  // by an age that happens to disagree.
  const both = resolve({ age: "47", date_of_birth: "1979-04-12" });
  assert.equal(String(both.attributes.age), "47");
  assert.equal(both.attributes.date_of_birth, "1979-04-12");

  // The coerced attribute set keeps them separate too.
  const extracted = extractSourceAttributesFromPayload(
    { age: "47" },
    { sourceSystem: SOURCE_SYSTEM, receivedAt: RECEIVED_AT }
  );
  assert.equal(extracted.sourceAttributes.date_of_birth, undefined);
});

test("the generic buttons keys stay unmapped rather than guessing a meaning", () => {
  // Asserted so that nobody closes this gap with an alias. `buttons` is
  // LeadCapture's default key for a multiple-choice step, so its meaning
  // differs per form and per step; two forms' `buttons` are different
  // questions. The fix is to rename the key on the form.
  const extracted = extractSourceAttributesFromPayload(
    { buttons: "Yes", buttons_copy: "No" },
    { sourceSystem: SOURCE_SYSTEM, receivedAt: RECEIVED_AT }
  );
  assert.deepEqual([...extracted.unmappedSourceFieldKeys].sort(), ["buttons", "buttons_copy"]);
  // Preserved, not dropped: an operator can still read the answer.
  assert.deepEqual(
    extracted.unmappedSourceFields.map((f) => f.key).sort(),
    ["buttons", "buttons_copy"]
  );
});

test("a campaign key contributes no campaign attribution even when populated", () => {
  // Both the James Torrey `campaign` field and the Self Employed Health
  // `campaign_id` field arrive empty in production, so neither could attribute
  // anything today. The durable reason is stronger than that: there is no
  // canonical campaign attribute to map either key to. Campaign identity comes
  // from routing, and `utm_campaign` is a reserved raw key kept as metadata
  // precisely so a display name cannot become an authoritative identifier.
  // This fails if someone adds a campaign attribute to carry one of them.
  const populated = resolve({
    campaign: "James To...",
    campaign_id: "120251906469550374",
    adset_id: "120251906469550374",
  });
  assert.equal(populated.attributes.adset_id, "120251906469550374");
  assert.ok(
    !Object.keys(populated.attributes).some((key) => key.includes("campaign")),
    `no campaign attribute may exist: ${JSON.stringify(populated.attributes)}`
  );

  // Empty is the production reality on both forms, and an empty value is
  // dropped rather than recorded, so a misconfigured hidden field does not
  // leave every lead carrying a blank answer for an operator to triage.
  const empty = resolveAttributes({ campaign: "", campaign_id: "" });
  assert.deepEqual([...empty.unmappedSourceFieldKeys], []);
});
