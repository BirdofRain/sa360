import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isFunnelSessionResponse, isFunnelStepView, type FunnelStepView } from "./public-funnel-view.js";

function baseView(): FunnelStepView {
  return {
    status: "active",
    revision: 0,
    brand: {
      displayName: "Demo Senior Benefits",
      legalEntityName: "Demo Senior Benefits (synthetic)",
      theme: { primaryColor: "#0b5cab", accentColor: "#f2a900" },
      privacyPolicyUrl: "/legal/privacy",
      termsUrl: "/legal/terms",
    },
    presentation: { headline: "Final expense coverage" },
    progress: { percent: 0 },
    canGoBack: false,
    step: { key: "zip", type: "zip", prompt: "What is your ZIP code?" },
  };
}

describe("isFunnelStepView", () => {
  it("accepts a minimal valid view", () => {
    assert.equal(isFunnelStepView(baseView()), true);
  });

  it("rejects private configuration keys at every level", () => {
    const leaks: Array<(view: Record<string, unknown>) => void> = [
      (v) => (v.next = [{ when: {}, then: { goto: "age_range" } }]),
      (v) => (v.attribution = { fbclid: "x" }),
      (v) => ((v.step as Record<string, unknown>).defaultNext = { goto: "age_range" }),
      (v) => ((v.step as Record<string, unknown>).validation = { pattern: "zip5" }),
      (v) => ((v.presentation as Record<string, unknown>).variantKey = "burial-cost"),
      (v) => ((v.brand as Record<string, unknown>).domains = []),
    ];
    for (const leak of leaks) {
      const view = structuredClone(baseView()) as unknown as Record<string, unknown>;
      leak(view);
      assert.equal(isFunnelStepView(view), false);
    }
  });

  it("rejects malformed shapes", () => {
    assert.equal(isFunnelStepView(null), false);
    assert.equal(isFunnelStepView([]), false);
    assert.equal(isFunnelStepView({ ...baseView(), status: "mystery" }), false);
    assert.equal(isFunnelStepView({ ...baseView(), revision: 1.5 }), false);
    assert.equal(isFunnelStepView({ ...baseView(), step: { key: "x", type: "graph", prompt: "p" } }), false);
    assert.equal(isFunnelStepView({ ...baseView(), errors: [{ field: "zip" }] }), false);
  });
});

describe("isFunnelSessionResponse", () => {
  it("accepts a start response and rejects extra keys", () => {
    assert.equal(isFunnelSessionResponse({ sessionToken: "t", expiresAt: "2026-01-01T00:00:00Z", view: baseView() }), true);
    assert.equal(isFunnelSessionResponse({ view: baseView(), secret: "x" }), false);
    assert.equal(isFunnelSessionResponse({ view: { nope: true } }), false);
  });
});
