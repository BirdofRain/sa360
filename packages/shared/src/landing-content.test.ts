import assert from "node:assert/strict";
import test from "node:test";

import {
  AGED_VET_LANDING_DEFAULTS,
  AGED_VET_LANDING_EDITABLE_FIELDS,
  AGED_VET_LANDING_LOCKED,
  cloneAgedVetLandingContent,
  landingContentEquals,
  validateAgedVetLandingContent,
  validateLandingNote,
} from "./landing-content.ts";

test("built-in landing copy validates and keeps FAQ and testimonials hidden", () => {
  const result = validateAgedVetLandingContent(AGED_VET_LANDING_DEFAULTS);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.content.heroHeadline, "Veteran leads, built for agents who actually work them.");
  assert.equal(result.content.sections.preview, true);
  assert.equal(result.content.sections.faq, false);
  assert.equal(result.content.sections.testimonials, false);
  assert.equal(result.content.faqItems.length, 0);
  assert.equal(landingContentEquals(result.content, AGED_VET_LANDING_DEFAULTS), true);
});

test("editable catalog covers copy and visibility and omits destinations", () => {
  const paths = AGED_VET_LANDING_EDITABLE_FIELDS.map((field) => field.path);
  assert.ok(paths.includes("heroHeadline"));
  assert.ok(paths.includes("heroPrimaryCtaLabel"));
  assert.ok(paths.includes("faqItems"));
  assert.ok(paths.includes("testimonials"));
  assert.ok(paths.includes("sections.preview"));
  assert.equal(paths.some((path) => /href|url|color|html/i.test(path)), false);
  assert.ok(AGED_VET_LANDING_LOCKED.includes("CTA destinations"));
  assert.ok(AGED_VET_LANDING_LOCKED.includes("colors"));
});

test("validation drops unknown fields and rejects HTML, scripts, and unsafe URLs", () => {
  const dirty = {
    ...cloneAgedVetLandingContent(),
    heroHeadline: "A clearer headline",
    evilHtml: "<script>alert(1)</script>",
    href: "javascript:alert(1)",
  };
  const result = validateAgedVetLandingContent(dirty);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.content.heroHeadline, "A clearer headline");
  assert.equal("evilHtml" in result.content, false);
  assert.equal("href" in result.content, false);

  const xss = validateAgedVetLandingContent({
    ...cloneAgedVetLandingContent(),
    heroSubheading: "Hello <img src=x onerror=alert(1)>",
  });
  assert.equal(xss.ok, false);
  if (xss.ok) return;
  assert.equal(xss.issues.some((issue) => issue.path === "heroSubheading"), true);

  const url = validateAgedVetLandingContent({
    ...cloneAgedVetLandingContent(),
    heroPrimaryCtaLabel: "javascript:alert(1)",
  });
  assert.equal(url.ok, false);

  const entity = validateAgedVetLandingContent({
    ...cloneAgedVetLandingContent(),
    footerPrimary: "Click &lt;script&gt;",
  });
  assert.equal(entity.ok, false);
});

test("a visible FAQ requires a question and a hidden FAQ may be empty", () => {
  const hidden = validateAgedVetLandingContent(cloneAgedVetLandingContent());
  assert.equal(hidden.ok, true);

  const shown = validateAgedVetLandingContent({
    ...cloneAgedVetLandingContent(),
    sections: { ...AGED_VET_LANDING_DEFAULTS.sections, faq: true },
  });
  assert.equal(shown.ok, false);

  const filled = validateAgedVetLandingContent({
    ...cloneAgedVetLandingContent(),
    sections: { ...AGED_VET_LANDING_DEFAULTS.sections, faq: true },
    faqItems: [{ id: "faq-1", question: "Who is this for?", answer: "Licensed insurance agents." }],
  });
  assert.equal(filled.ok, true);
});

test("notes are optional plain text", () => {
  assert.deepEqual(validateLandingNote(undefined), { ok: true, note: "" });
  assert.deepEqual(validateLandingNote("  Morning update  "), { ok: true, note: "Morning update" });
  const rejected = validateLandingNote("<b>bold</b>");
  assert.equal(rejected.ok, false);
});
