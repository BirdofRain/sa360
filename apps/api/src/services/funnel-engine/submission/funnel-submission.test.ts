import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { lifecycleEventSchema } from "../../../schemas/lifecycle-event.schema.js";
import { extractLeadProofPacket } from "../../lead-proof/lead-proof.service.js";
import { captureFunnelAttribution } from "../attribution/attribution-capture.js";
import { renderDisclosure } from "../engine/consent.js";
import { completeSession, observeAttribution, prepareSubmission } from "../engine/step-machine.js";
import { answerSequence, ctxAfterDwell, HAPPY_ANSWERS, startSession, syntheticFunnel } from "../testing/funnel-test-harness.js";
import { buildFunnelSubmissionPayload, FUNNEL_HOUSE_CLIENT_ACCOUNT_ID } from "./build-funnel-lifecycle-payload.js";
import type { ConsentEvidence } from "./funnel-submission-adapter.js";
import { MockFunnelSubmissionAdapter } from "./mock-funnel-submission-adapter.js";

const BURIAL = {
  utm_source: "facebook",
  utm_medium: "paid_social",
  utm_campaign: "syn_fex_burial",
  campaign_id: "syn_cmp_fex_burial_01",
  adset_id: "syn_ads_fex_6079_01",
  ad_id: "syn_ad_fex_burial_v1",
  placement: "fb_feed",
  site_source_name: "fb",
  fbclid: "syn_fbclid_0001",
};

async function completedPayload(query: Record<string, string>, later?: Record<string, string>) {
  const started = startSession(query);
  const { version, brand } = syntheticFunnel();
  let session = (await answerSequence(started.ctx, started.session, HAPPY_ANSWERS)).session;
  const ctx = ctxAfterDwell(started.ctx, session);
  if (later) {
    session = observeAttribution(ctx, session, captureFunnelAttribution({ query: later, now: ctx.now })).session;
  }
  const disclosure = renderDisclosure(version.config, brand);
  const input = {
    stepKey: "consent",
    revision: session.revision,
    consent: { accepted: true, disclosureVersionKey: disclosure.versionKey, disclosureTextHash: disclosure.textHash },
  };
  const prepared = prepareSubmission(ctx, session, input);
  assert.equal(prepared.kind, "ready");
  const evidence: ConsentEvidence = {
    disclosureVersionKey: disclosure.versionKey,
    disclosureTextHash: disclosure.textHash,
    disclosureText: disclosure.text,
    sellerNames: [...version.config.consent.sellerNames],
    checkboxState: true,
    submitButtonLabel: disclosure.submitButtonLabel,
    consentedAt: ctx.now.toISOString(),
    ipAddress: "203.0.113.9",
    ipTrust: "unverified",
    userAgent: "synthetic-agent/1.0",
    pageUrl: "https://fex-demo.localhost/funnel/fex-poc",
    privacyPolicyUrl: brand.privacyPolicyUrl,
    termsUrl: brand.termsUrl,
  };
  const payload = buildFunnelSubmissionPayload({
    session,
    version,
    brand,
    leadTypeKey: "final_expense_web_form",
    consent: evidence,
    now: ctx.now,
  });
  return { payload, session, ctx, evidence };
}

describe("buildFunnelSubmissionPayload", () => {
  it("scenario B: carries brand, funnel, niche, answers, geo, first touch, consent version", async () => {
    const { payload, session } = await completedPayload(BURIAL);
    const lifecycle = lifecycleEventSchema.parse(payload.lifecycle);
    assert.equal(lifecycle.client_account_id, FUNNEL_HOUSE_CLIENT_ACCOUNT_ID);
    assert.equal(lifecycle.contact.state, "GA");
    assert.equal(lifecycle.contact.zip, "30301");
    assert.equal(lifecycle.contact.phone_e164, "+14045550123");
    assert.equal(lifecycle.contact.email, "pat.example@example.test");
    assert.equal(lifecycle.contact.lead_uid, `funnel_${session.sessionId}`);
    assert.equal(lifecycle.attribution?.source_platform, "facebook");
    assert.equal(lifecycle.attribution?.source_type, "first_party_funnel");
    assert.equal(lifecycle.attribution?.campaign_id, "syn_cmp_fex_burial_01");
    assert.equal(lifecycle.attribution?.adset_id, "syn_ads_fex_6079_01");
    assert.equal(lifecycle.attribution?.ad_id, "syn_ad_fex_burial_v1");
    assert.equal(lifecycle.event.send_to_meta, false);
    assert.equal(lifecycle.state.lifecycle_stage, "NEW");

    const routing = lifecycle.routing as Record<string, unknown>;
    assert.equal(routing.funnel_key, "fex-poc");
    assert.equal(routing.funnel_version, "1");
    assert.match(String(routing.funnel_config_hash), /^[0-9a-f]{64}$/);
    assert.equal(routing.brand_key, "demo-senior-benefits");
    assert.equal(routing.presentation_variant, "burial-cost");
    assert.equal(routing.lead_type_key, "final_expense_web_form");
    assert.equal(routing.submission_mode, "mock");
    assert.equal(routing.placement, "fb_feed");
    assert.equal(routing.subsequent_touch, undefined);
    assert.ok(routing.niche_key);

    const details = JSON.stringify(lifecycle.lead_details);
    assert.ok(details.includes("70-79") || details.includes("coverage_amount"));
  });

  it("scenario H: a direct visit is labelled sa360_funnel and carries no ad ids", async () => {
    const { payload } = await completedPayload({});
    const lifecycle = lifecycleEventSchema.parse(payload.lifecycle);
    assert.equal(lifecycle.attribution?.source_platform, "sa360_funnel");
    assert.equal(lifecycle.attribution?.campaign_id, undefined);
    assert.equal(lifecycle.attribution?.ad_id, undefined);
    assert.equal((lifecycle.routing as Record<string, unknown>).presentation_variant, "default");
  });

  it("scenario I: the subsequent touch is recorded apart from first touch", async () => {
    const { payload } = await completedPayload(BURIAL, { ...BURIAL, ad_id: "syn_ad_fex_family_v2" });
    const lifecycle = lifecycleEventSchema.parse(payload.lifecycle);
    assert.equal(lifecycle.attribution?.ad_id, "syn_ad_fex_burial_v1");
    const routing = lifecycle.routing as Record<string, unknown>;
    const subsequent = routing.subsequent_touch as Record<string, string>;
    assert.equal(subsequent.ad_id, "syn_ad_fex_family_v2");
    assert.equal(routing.subsequent_touch_count, 1);
    assert.equal(routing.presentation_variant, "burial-cost");
  });

  it("the proof envelope is readable by the existing extractLeadProofPacket with the same ids", async () => {
    const { payload, evidence } = await completedPayload(BURIAL);
    const extracted = extractLeadProofPacket(payload.proofEnvelope);
    assert.equal(extracted.ok, true);
    if (!extracted.ok) return;
    const packet = extracted.proofPacket;
    assert.equal(packet.campaignId, "syn_cmp_fex_burial_01");
    assert.equal(packet.adsetId, "syn_ads_fex_6079_01");
    assert.equal(packet.adId, "syn_ad_fex_burial_v1");
    assert.equal(packet.consentVersion, evidence.disclosureVersionKey);
    assert.equal(packet.consentText, evidence.disclosureText);
    assert.equal(packet.landingPageUrl, evidence.pageUrl);
    assert.equal(packet.ipAddress, "203.0.113.9");
    assert.equal(packet.userAgent, "synthetic-agent/1.0");
    assert.ok(packet.submittedAt instanceof Date);
    assert.equal(packet.sourceLeadId, "sess_test_0001");
  });

  it("the landing page URL contains no query string and no PII", async () => {
    const { payload } = await completedPayload(BURIAL);
    const url = String(payload.proofEnvelope.landing_page_url);
    assert.equal(url.includes("?"), false);
    assert.equal(url.includes("fbclid"), false);
  });

  it("refuses to build before contact and ZIP exist", () => {
    const started = startSession();
    const { version, brand } = syntheticFunnel();
    assert.throws(() =>
      buildFunnelSubmissionPayload({
        session: started.session,
        version,
        brand,
        leadTypeKey: "final_expense_web_form",
        consent: {} as ConsentEvidence,
        now: started.ctx.now,
      })
    );
  });

  it("completeSession after building leaves no contact PII in the session", async () => {
    const { session, ctx } = await completedPayload(BURIAL);
    const completed = completeSession(ctx, session, { adapter: "mock", reference: "mock_ref" });
    assert.equal(JSON.stringify(completed).includes("example.test"), false);
    assert.equal(JSON.stringify(completed).includes("5550123"), false);
  });
});

describe("MockFunnelSubmissionAdapter", () => {
  it("is idempotent by key, validates the payload, and logs only a redacted summary", async () => {
    const { payload } = await completedPayload(BURIAL);
    const logged: Array<Record<string, unknown>> = [];
    const adapter = new MockFunnelSubmissionAdapter({ info: (summary) => logged.push(summary) });
    const first = await adapter.submit({ payload, idempotencyKey: "k1" });
    const again = await adapter.submit({ payload, idempotencyKey: "k1" });
    const other = await adapter.submit({ payload, idempotencyKey: "k2" });
    assert.equal(first.status, "accepted");
    assert.equal(again.status, "duplicate");
    assert.equal(again.reference, first.reference);
    assert.notEqual(other.reference, first.reference);
    assert.equal(adapter.submitCalls, 3);
    assert.equal(adapter.name, "mock");
    assert.equal(logged.length, 2);
    const text = JSON.stringify(logged);
    for (const secret of ["Pat", "Example", "example.test", "5550123", "30301", "203.0.113.9", "syn_cmp_fex", "syn_fbclid", "syn_ad_"]) {
      assert.equal(text.includes(secret), false, `log leaked ${secret}`);
    }
    assert.equal(adapter.redactedSummaries[0]?.hasFirstTouchAttribution, true);
    assert.equal(adapter.redactedSummaries[0]?.state, "GA");
  });

  it("rejects a payload that violates the lifecycle contract", async () => {
    const { payload } = await completedPayload({});
    const adapter = new MockFunnelSubmissionAdapter();
    const broken = { ...payload, lifecycle: { ...payload.lifecycle, unexpected_key: true } };
    await assert.rejects(() => adapter.submit({ payload: broken as never, idempotencyKey: "bad" }));
  });

  it("bounds its idempotency memory", async () => {
    const { payload } = await completedPayload({});
    const adapter = new MockFunnelSubmissionAdapter();
    for (let i = 0; i < 1_200; i += 1) await adapter.submit({ payload, idempotencyKey: `key_${i}` });
    assert.ok(adapter.trackedKeys <= 1_000);
    assert.ok(adapter.redactedSummaries.length <= 50);
  });
});
