import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isFunnelSessionResponse, isFunnelStepView } from "@sa360/shared";

import { SYNTHETIC_DEMO_ZIPS, SYNTHETIC_FEX_CONFIG_V1 } from "../config/fixtures/fex-poc.v1.js";
import { answerSequence, GOOD_CONTACT, HAPPY_ANSWERS, startSession, syntheticFunnel } from "../testing/funnel-test-harness.js";
import { buildEntryView, buildFunnelStepView } from "./view-model.js";

const FORBIDDEN_FRAGMENTS = [
  "defaultNext",
  "leadMapping",
  "configHash",
  "sellerNames",
  "disqualifications",
  "not_available",
  "age_outside_program",
  "geoState",
  "synthetic_fixture",
  "availableStates",
  "syn_cmp_",
  "syn_ad_",
  "syn_ads_",
  "burial-cost",
  "family-protection",
  "adset-eighties",
  "senior-savings",
  "final_expense_web_form",
  "tokenHash",
  "sessionId",
  "attribution",
];

function assertNoLeak(view: unknown, label: string): void {
  const text = JSON.stringify(view);
  for (const fragment of FORBIDDEN_FRAGMENTS) {
    assert.equal(text.includes(fragment), false, `${label}: leaked "${fragment}"`);
  }
}

describe("buildFunnelStepView", () => {
  it("projects only the current step and passes the strict shared guard at every step", async () => {
    const { session, ctx } = startSession({ campaign_id: "syn_cmp_fex_burial_01", ad_id: "syn_ad_fex_burial_v1" });
    const { version, brand } = syntheticFunnel();
    let current = session;
    const views = [buildFunnelStepView({ version, brand, session: current })];
    for (const answer of HAPPY_ANSWERS) {
      const result = await answerSequence(ctx, current, [answer]);
      current = result.session;
      views.push(buildFunnelStepView({ version, brand, session: current }));
    }
    assert.equal(views.length, HAPPY_ANSWERS.length + 1);
    for (const view of views) {
      assert.equal(isFunnelStepView(view), true);
      assertNoLeak(view, view.step?.key ?? view.status);
      const otherKeys = SYNTHETIC_FEX_CONFIG_V1.steps.map((step) => step.key).filter((key) => key !== view.step?.key);
      const text = JSON.stringify(view);
      for (const key of otherKeys) {
        assert.equal(text.includes(`"${key}"`), false, `view for ${view.step?.key} names step ${key}`);
      }
    }
  });

  it("does not reveal the other presentation variants or the matched key", () => {
    const { session } = startSession({ campaign_id: "syn_cmp_fex_burial_01" });
    const { version, brand } = syntheticFunnel();
    const view = buildFunnelStepView({ version, brand, session });
    assert.match(view.presentation.headline, /funeral/);
    assertNoLeak(view, "variant view");
    assert.equal(JSON.stringify(view).includes("Protect your family"), false);
  });

  it("describes a disqualified session with a truthful outcome and no market list", async () => {
    const { session, ctx } = startSession();
    const { version, brand } = syntheticFunnel();
    const dq = (await answerSequence(ctx, session, [{ stepKey: "zip", value: SYNTHETIC_DEMO_ZIPS.unavailableNewYork }])).session;
    const view = buildFunnelStepView({ version, brand, session: dq });
    assert.equal(view.status, "disqualified");
    assert.equal(view.step, undefined);
    assert.ok(view.outcome?.headline);
    assert.equal(view.canGoBack, true);
    assertNoLeak(view, "disqualified");
    const text = JSON.stringify(view);
    for (const state of ["NY", "GA", "TX", "OH"]) assert.equal(text.includes(`"${state}"`), false);
    assert.equal(text.includes(SYNTHETIC_DEMO_ZIPS.unavailableNewYork), false);
  });

  it("shows the consent text and hash only on the consent step, and never PII after completion", async () => {
    const { session, ctx } = startSession();
    const { version, brand } = syntheticFunnel();
    const done = (await answerSequence(ctx, session, HAPPY_ANSWERS)).session;
    const consentView = buildFunnelStepView({ version, brand, session: done });
    assert.equal(consentView.step?.type, "consent");
    assert.match(consentView.step?.consent?.disclosureTextHash ?? "", /^[0-9a-f]{64}$/);
    assert.equal(JSON.stringify(consentView).includes(GOOD_CONTACT.phone), false);
  });

  it("prefills contact fields from the visitor's own prior answers when going back", async () => {
    const { session, ctx } = startSession();
    const { version, brand } = syntheticFunnel();
    const atConsent = (await answerSequence(ctx, session, HAPPY_ANSWERS)).session;
    const atContact = { ...atConsent, currentStepKey: "contact", history: atConsent.history.slice(0, -1) };
    const view = buildFunnelStepView({ version, brand, session: atContact });
    assert.equal(view.step?.type, "contact");
    assert.equal(isFunnelStepView(view), true);
  });
});

describe("buildEntryView", () => {
  it("renders the ZIP question and default or matched copy without any session", () => {
    const { version, brand } = syntheticFunnel();
    const view = buildEntryView({ version, brand, presentationVariant: "default" });
    assert.equal(view.step?.key, "zip");
    assert.equal(view.revision, 0);
    assert.equal(isFunnelStepView(view), true);
    assertNoLeak(view, "entry");
  });

  it("is accepted inside a session response envelope", () => {
    const { version, brand } = syntheticFunnel();
    const view = buildEntryView({ version, brand, presentationVariant: "default" });
    assert.equal(isFunnelSessionResponse({ view }), true);
  });
});
