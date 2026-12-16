import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SYNTHETIC_DEMO_ZIPS } from "../config/fixtures/fex-poc.v1.js";
import type { RawQuery } from "../attribution/attribution-capture.js";
import { answerSequence, HAPPY_ANSWERS, startSession } from "../testing/funnel-test-harness.js";
import { buildFunnelStepView } from "./view-model.js";
import { syntheticFunnel } from "../testing/funnel-test-harness.js";

/**
 * Anti-cloaking invariant (Phase 0 section 6.4): with identical answers, the
 * question sequence, qualification outcome, and consent text are identical no
 * matter what the visitor's attribution, referrer, or crawler-like input is.
 */
const VARIANTS: Array<{ name: string; query: RawQuery; referrer?: string }> = [
  { name: "direct", query: {} },
  { name: "burial campaign", query: { campaign_id: "syn_cmp_fex_burial_01", ad_id: "syn_ad_fex_burial_v1", fbclid: "syn_fbclid_0001" } },
  { name: "ad override", query: { campaign_id: "syn_cmp_fex_burial_01", ad_id: "syn_ad_fex_family_v2" } },
  { name: "unknown campaign", query: { campaign_id: "syn_cmp_unknown_99" } },
  { name: "unresolved macros", query: { campaign_id: "{{campaign.id}}", ad_id: "{{ad.id}}" } },
  { name: "hostile", query: { ad_id: "<script>", utm_term: "x".repeat(3000), email: "a@b.test" } },
  { name: "bare fbclid", query: { fbclid: "syn_fbclid_manual" } },
  { name: "crawler referrer", query: {}, referrer: "https://www.googlebot.com/" },
  { name: "facebook referrer", query: {}, referrer: "https://l.facebook.com/" },
  { name: "reviewer-looking query", query: { utm_source: "reviewer", utm_campaign: "compliance_review", utm_medium: "audit" } },
];

async function runFlow(variant: (typeof VARIANTS)[number], zip: string, age: string) {
  const { session, ctx } = startSession(variant.query, { referrer: variant.referrer });
  const { version, brand } = syntheticFunnel();
  const answers = [
    { stepKey: "zip", value: zip },
    { stepKey: "age_range", value: age },
    ...HAPPY_ANSWERS.slice(2),
  ];
  let current = session;
  const stepKeys: string[] = [current.currentStepKey];
  for (const answer of answers) {
    if (current.status !== "active") break;
    const done = await answerSequence(ctx, current, [answer]);
    current = done.session;
    stepKeys.push(...done.stepKeys.slice(1));
  }
  const result = { session: current, stepKeys };
  const view = buildFunnelStepView({ version, brand, session: result.session });
  return {
    stepKeys: result.stepKeys,
    status: result.session.status,
    disqualification: result.session.disqualification,
    consentHash: view.step?.consent?.disclosureTextHash,
    consentText: view.step?.consent?.disclosureText,
    optionValues: view.step?.options?.map((option) => option.value),
    revision: result.session.revision,
  };
}

describe("flow invariance across attribution and referrer", () => {
  for (const [label, zip, age] of [
    ["available market, eligible age", SYNTHETIC_DEMO_ZIPS.availableGeorgia, "70-79"],
    ["unavailable market", SYNTHETIC_DEMO_ZIPS.unavailableNewYork, "70-79"],
    ["ineligible age", SYNTHETIC_DEMO_ZIPS.availableOhio, "over_85"],
  ] as const) {
    it(`${label}: identical path and outcome for every visitor variant`, async () => {
      const baseline = await runFlow(VARIANTS[0]!, zip, age);
      for (const variant of VARIANTS.slice(1)) {
        const observed = await runFlow(variant, zip, age);
        assert.deepEqual(observed, baseline, `variant "${variant.name}" diverged`);
      }
    });
  }

  it("the direct visitor reaches consent, so attribution is never required", async () => {
    const result = await runFlow(VARIANTS[0]!, SYNTHETIC_DEMO_ZIPS.availableGeorgia, "70-79");
    assert.equal(result.status, "active");
    assert.equal(result.stepKeys.at(-1), "consent");
  });

  it("presentation differs by attribution while the questions do not", () => {
    const { version, brand } = syntheticFunnel();
    const headlines = new Set<string>();
    const options = new Set<string>();
    for (const variant of VARIANTS) {
      const { session } = startSession(variant.query, { referrer: variant.referrer });
      const view = buildFunnelStepView({ version, brand, session });
      headlines.add(view.presentation.headline);
      options.add(JSON.stringify([view.step?.prompt, view.step?.type, view.step?.key]));
    }
    assert.ok(headlines.size > 1);
    assert.equal(options.size, 1);
  });
});
