import assert from "node:assert/strict";
import test from "node:test";

import { normalizeFunnelCtaLabel, normalizeFunnelSchedulingUrl } from "./funnel-scheduling-url.js";

test("normalizeFunnelSchedulingUrl accepts https booking links", () => {
  const result = normalizeFunnelSchedulingUrl("https://api.leadconnectorhq.com/widget/booking/abc123");
  assert.notEqual(typeof result, "string");
  if (typeof result === "string") return;
  assert.equal(result.schedulingHost, "api.leadconnectorhq.com");
  assert.match(result.schedulingPathPrefix, /booking/);
});

test("normalizeFunnelSchedulingUrl rejects non-https", () => {
  assert.equal(
    normalizeFunnelSchedulingUrl("http://api.leadconnectorhq.com/widget/booking/abc123"),
    "scheduling_url_not_https"
  );
});

test("normalizeFunnelSchedulingUrl rejects credentials in URL", () => {
  assert.equal(
    normalizeFunnelSchedulingUrl("https://user:pass@api.leadconnectorhq.com/widget/booking/abc123"),
    "scheduling_url_invalid"
  );
});

test("normalizeFunnelCtaLabel clears label when CTA disabled", () => {
  assert.deepEqual(normalizeFunnelCtaLabel(false, "Book now"), { ok: true, label: null });
});

test("normalizeFunnelCtaLabel requires label when enabled", () => {
  assert.deepEqual(normalizeFunnelCtaLabel(true, "   "), { ok: false, code: "cta_label_required" });
});