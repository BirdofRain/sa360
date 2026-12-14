import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SYNTHETIC_DEMO_ZIPS } from "../config/fixtures/fex-poc.v1.js";
import {
  answerSequence,
  ctxAfterDwell,
  GOOD_CONTACT,
  HAPPY_ANSWERS,
  makeContext,
  startSession,
} from "../testing/funnel-test-harness.js";
import {
  applyAnswer,
  applyBack,
  canGoBack,
  completeSession,
  observeAttribution,
  prepareSubmission,
  MIN_CONSENT_DWELL_MS,
} from "./step-machine.js";
import { captureFunnelAttribution } from "../attribution/attribution-capture.js";
import { renderDisclosure } from "./consent.js";

const ZIP = SYNTHETIC_DEMO_ZIPS;

describe("happy path", () => {
  it("walks zip -> age -> objective -> amount -> contact -> consent", async () => {
    const { session, ctx } = startSession();
    const done = await answerSequence(ctx, session, HAPPY_ANSWERS);
    assert.deepEqual(done.stepKeys, [
      "zip",
      "age_range",
      "coverage_objective",
      "coverage_amount",
      "contact",
      "consent",
    ]);
    assert.equal(done.session.status, "active");
    assert.equal(done.session.geo?.state, "GA");
    assert.equal(done.session.geo?.available, true);
    assert.equal(done.session.contact?.phoneE164, "+14045550123");
    assert.equal(done.session.contact?.email, "pat.example@example.test");
    assert.equal(done.session.revision, 5);
    assert.ok(done.session.consentViewedAt);
  });

  it("includes the conditional follow-up when replacing existing coverage", async () => {
    const { session, ctx } = startSession();
    const answers = [
      { stepKey: "zip", value: ZIP.availableTexas },
      { stepKey: "age_range", value: "60-69" },
      { stepKey: "coverage_objective", value: "replace_existing" },
      { stepKey: "existing_coverage", value: "term_life" },
      { stepKey: "coverage_amount", value: "5k_10k" },
      { stepKey: "contact", contact: GOOD_CONTACT },
    ];
    const done = await answerSequence(ctx, session, answers);
    assert.deepEqual(done.stepKeys.slice(3, 6), ["existing_coverage", "coverage_amount", "contact"]);
    assert.equal(done.session.answers.existing_coverage, "term_life");
  });
});

describe("disqualification", () => {
  it("unavailable market ends in a truthful outcome, not a decoy", async () => {
    const { session, ctx } = startSession();
    const done = await answerSequence(ctx, session, [{ stepKey: "zip", value: ZIP.unavailableNewYork }]);
    assert.equal(done.session.status, "disqualified");
    assert.deepEqual(done.session.disqualification, { key: "not_available", stepKey: "zip" });
    assert.ok(done.events.some((event) => event.type === "geo_unavailable"));
    assert.ok(done.events.some((event) => event.type === "disqualified"));
  });

  for (const age of ["under_50", "over_85"]) {
    it(`age ${age} is disqualified as outside the program`, async () => {
      const { session, ctx } = startSession();
      const done = await answerSequence(ctx, session, [
        { stepKey: "zip", value: ZIP.availableOhio },
        { stepKey: "age_range", value: age },
      ]);
      assert.equal(done.session.status, "disqualified");
      assert.equal(done.session.disqualification?.key, "age_outside_program");
    });
  }

  it("rejects answers while disqualified until the visitor goes back", async () => {
    const { session, ctx } = startSession();
    const dq = (await answerSequence(ctx, session, [{ stepKey: "zip", value: ZIP.unavailableCalifornia }])).session;
    const stale = await applyAnswer(ctx, dq, { stepKey: "zip", revision: dq.revision, value: ZIP.availableGeorgia });
    assert.equal(stale.kind, "stale");
  });

  it("going back from a disqualification reopens the same step with the prior answer", async () => {
    const { session, ctx } = startSession();
    const dq = (await answerSequence(ctx, session, [{ stepKey: "zip", value: ZIP.unavailableNewYork }])).session;
    assert.equal(canGoBack(dq), true);
    const back = applyBack(ctx, dq, { stepKey: dq.currentStepKey, revision: dq.revision });
    assert.equal(back.kind, "ok");
    if (back.kind !== "ok") return;
    assert.equal(back.session.status, "active");
    assert.equal(back.session.currentStepKey, "zip");
    assert.equal(back.session.answers.zip, ZIP.unavailableNewYork);
    const retry = await applyAnswer(ctx, back.session, {
      stepKey: "zip",
      revision: back.session.revision,
      value: ZIP.availableGeorgia,
    });
    assert.equal(retry.kind, "ok");
    if (retry.kind === "ok") assert.equal(retry.session.currentStepKey, "age_range");
  });
});

describe("answer validation", () => {
  const cases: Array<{ name: string; value: unknown; reason: string }> = [
    { name: "short zip", value: "1234", reason: "zip_format" },
    { name: "letters", value: "abcde", reason: "zip_format" },
    { name: "object", value: { zip: "30301" }, reason: "zip_format" },
    { name: "array", value: ["30301"], reason: "zip_format" },
    { name: "missing", value: undefined, reason: "zip_format" },
    { name: "unresolvable", value: ZIP.unresolvable, reason: "zip_unresolved" },
  ];
  for (const testCase of cases) {
    it(`rejects ${testCase.name} without advancing`, async () => {
      const { session, ctx } = startSession();
      const result = await applyAnswer(ctx, session, { stepKey: "zip", revision: 0, value: testCase.value });
      assert.equal(result.kind, "rejected");
      if (result.kind !== "rejected") return;
      assert.equal(result.session.currentStepKey, "zip");
      assert.equal(result.session.status, "active");
      assert.equal(result.session.answers.zip, undefined);
      assert.deepEqual(result.events.map((event) => event.data?.reason), [testCase.reason]);
      assert.equal(result.session.revision, session.revision + 1);
      assert.equal(result.errors[0]?.field, "zip");
    });
  }

  it("accepts ZIP+4 and trims whitespace", async () => {
    const { session, ctx } = startSession();
    const result = await applyAnswer(ctx, session, { stepKey: "zip", revision: 0, value: " 30301-1234 " });
    assert.equal(result.kind, "ok");
    if (result.kind === "ok") assert.equal(result.session.answers.zip, "30301");
  });

  it("rejects a choice that is not an option and non-string choices", async () => {
    const { session, ctx } = startSession();
    const atAge = (await answerSequence(ctx, session, [{ stepKey: "zip", value: ZIP.availableGeorgia }])).session;
    for (const value of ["teenager", "", 70, null, ["70-79"], { v: "70-79" }, "70-79 "]) {
      const result = await applyAnswer(ctx, atAge, { stepKey: "age_range", revision: atAge.revision, value });
      assert.equal(result.kind, "rejected", JSON.stringify(value));
    }
  });

  it("rejects bad contact fields with per-field errors and echoes the visitor's own input", async () => {
    const { session, ctx } = startSession();
    const atContact = (
      await answerSequence(ctx, session, HAPPY_ANSWERS.slice(0, 4))
    ).session;
    const result = await applyAnswer(ctx, atContact, {
      stepKey: "contact",
      revision: atContact.revision,
      contact: { firstName: "", lastName: "X<script>", email: "nope", phone: "123" },
    });
    assert.equal(result.kind, "rejected");
    if (result.kind !== "rejected") return;
    assert.deepEqual(
      result.errors.map((error) => error.field),
      ["firstName", "lastName", "email", "phone"]
    );
    assert.equal(result.session.contact, undefined);
    assert.equal(result.session.lastRejection?.values?.email, "nope");
  });

  it("normalizes phone numbers and rejects impossible ones", async () => {
    const { session, ctx } = startSession();
    const atContact = (await answerSequence(ctx, session, HAPPY_ANSWERS.slice(0, 4))).session;
    for (const [phone, ok] of [
      ["404-555-0123", true],
      ["+1 (404) 555 0123", true],
      ["14045550123", true],
      ["0045550123", false],
      ["404-155-0123", false],
      ["404555012", false],
      ["404555012345", false],
    ] as const) {
      const result = await applyAnswer(ctx, atContact, {
        stepKey: "contact",
        revision: atContact.revision,
        contact: { ...GOOD_CONTACT, phone },
      });
      assert.equal(result.kind === "ok", ok, phone);
    }
  });
});

describe("skipping and stale requests", () => {
  it("rejects an answer for a step that is not current", async () => {
    const { session, ctx } = startSession();
    const result = await applyAnswer(ctx, session, { stepKey: "contact", revision: 0, contact: GOOD_CONTACT });
    assert.equal(result.kind, "stale");
    assert.equal(session.currentStepKey, "zip");
  });

  it("rejects a stale revision and a replayed answer", async () => {
    const { session, ctx } = startSession();
    const first = await applyAnswer(ctx, session, { stepKey: "zip", revision: 0, value: ZIP.availableGeorgia });
    assert.equal(first.kind, "ok");
    const replay = await applyAnswer(ctx, session, { stepKey: "zip", revision: 0, value: ZIP.availableTexas });
    // The original object is unchanged (purity), but the replay against the advanced state is stale.
    assert.equal(replay.kind, "ok");
    if (first.kind !== "ok") return;
    const replayAgainstAdvanced = await applyAnswer(ctx, first.session, {
      stepKey: "zip",
      revision: 0,
      value: ZIP.availableTexas,
    });
    assert.equal(replayAgainstAdvanced.kind, "stale");
  });

  it("cannot reach consent or submit without answering every step on the path", async () => {
    const { session, ctx } = startSession();
    const forged = { ...session, currentStepKey: "consent", consentViewedAt: new Date(ctx.now.getTime() - 60_000).toISOString() };
    const disclosure = renderDisclosure(ctx.version.config, ctx.brand);
    const result = prepareSubmission(ctx, forged, {
      stepKey: "consent",
      revision: forged.revision,
      consent: { accepted: true, disclosureVersionKey: disclosure.versionKey, disclosureTextHash: disclosure.textHash },
    });
    assert.equal(result.kind, "stale");
  });

  it("is pure: transitions never mutate the input session", async () => {
    const { session, ctx } = startSession();
    const frozen = structuredClone(session);
    await applyAnswer(ctx, session, { stepKey: "zip", revision: 0, value: ZIP.availableGeorgia });
    assert.deepEqual(session, frozen);
  });
});

describe("back navigation and re-evaluated branching", () => {
  it("returns to the previous step with the prior answer pre-filled and re-answerable", async () => {
    const { session, ctx } = startSession();
    const atObjective = (
      await answerSequence(ctx, session, HAPPY_ANSWERS.slice(0, 2))
    ).session;
    assert.equal(atObjective.currentStepKey, "coverage_objective");
    const back = applyBack(ctx, atObjective, { stepKey: atObjective.currentStepKey, revision: atObjective.revision });
    assert.equal(back.kind, "ok");
    if (back.kind !== "ok") return;
    assert.equal(back.session.currentStepKey, "age_range");
    assert.equal(back.session.answers.age_range, "70-79");
    assert.deepEqual(back.session.history, ["zip"]);
  });

  it("is a no-op at the first step", () => {
    const { session, ctx } = startSession();
    const back = applyBack(ctx, session, { stepKey: "zip", revision: 0 });
    assert.equal(back.kind, "ok");
    if (back.kind === "ok") {
      assert.equal(back.session.revision, 0);
      assert.equal(canGoBack(back.session), false);
    }
  });

  it("changing an earlier answer drops downstream answers that are off the new path", async () => {
    const { session, ctx } = startSession();
    const full = await answerSequence(ctx, session, [
      { stepKey: "zip", value: ZIP.availableGeorgia },
      { stepKey: "age_range", value: "70-79" },
      { stepKey: "coverage_objective", value: "replace_existing" },
      { stepKey: "existing_coverage", value: "whole_life" },
      { stepKey: "coverage_amount", value: "15k_25k" },
      { stepKey: "contact", contact: GOOD_CONTACT },
    ]);
    assert.equal(full.session.currentStepKey, "consent");

    let current = full.session;
    for (let i = 0; i < 4; i += 1) {
      const back = applyBack(ctx, current, { stepKey: current.currentStepKey, revision: current.revision });
      assert.equal(back.kind, "ok");
      if (back.kind !== "ok") return;
      current = back.session;
    }
    assert.equal(current.currentStepKey, "coverage_objective");

    const changed = await applyAnswer(ctx, current, {
      stepKey: "coverage_objective",
      revision: current.revision,
      value: "burial_funeral",
    });
    assert.equal(changed.kind, "ok");
    if (changed.kind !== "ok") return;
    assert.equal(changed.session.answers.existing_coverage, undefined, "follow-up answer must be discarded");
    assert.equal(changed.session.answers.coverage_amount, "15k_25k", "still-on-path answer is kept for prefill");
    assert.ok(changed.session.contact, "contact is still on the path");
    assert.equal(changed.session.currentStepKey, "coverage_amount");
  });

  it("changing to a disqualifying answer erases downstream answers and contact PII", async () => {
    const { session, ctx } = startSession();
    const full = await answerSequence(ctx, session, HAPPY_ANSWERS);
    let current = full.session;
    for (let i = 0; i < 4; i += 1) {
      const back = applyBack(ctx, current, { stepKey: current.currentStepKey, revision: current.revision });
      if (back.kind !== "ok") throw new Error("back failed");
      current = back.session;
    }
    assert.equal(current.currentStepKey, "age_range");
    const changed = await applyAnswer(ctx, current, {
      stepKey: "age_range",
      revision: current.revision,
      value: "over_85",
    });
    assert.equal(changed.kind, "ok");
    if (changed.kind !== "ok") return;
    assert.equal(changed.session.status, "disqualified");
    assert.deepEqual(Object.keys(changed.session.answers).sort(), ["age_range", "zip"]);
    assert.equal(changed.session.contact, undefined);
    assert.equal(changed.session.consentViewedAt, undefined);
  });

  it("changing the ZIP to an unavailable market clears everything after it", async () => {
    const { session, ctx } = startSession();
    const full = await answerSequence(ctx, session, HAPPY_ANSWERS);
    let current = full.session;
    for (let i = 0; i < 5; i += 1) {
      const back = applyBack(ctx, current, { stepKey: current.currentStepKey, revision: current.revision });
      if (back.kind !== "ok") throw new Error("back failed");
      current = back.session;
    }
    assert.equal(current.currentStepKey, "zip");
    const changed = await applyAnswer(ctx, current, { stepKey: "zip", revision: current.revision, value: ZIP.unavailableNewYork });
    assert.equal(changed.kind, "ok");
    if (changed.kind !== "ok") return;
    assert.equal(changed.session.status, "disqualified");
    assert.deepEqual(Object.keys(changed.session.answers), ["zip"]);
    assert.equal(changed.session.contact, undefined);
    assert.equal(changed.session.geo?.available, false);
  });
});

describe("consent submission", () => {
  async function atConsent() {
    const { session, ctx } = startSession();
    const done = await answerSequence(ctx, session, HAPPY_ANSWERS);
    const readyCtx = ctxAfterDwell(ctx, done.session);
    const disclosure = renderDisclosure(readyCtx.version.config, readyCtx.brand);
    const input = {
      stepKey: "consent",
      revision: done.session.revision,
      consent: { accepted: true, disclosureVersionKey: disclosure.versionKey, disclosureTextHash: disclosure.textHash },
    };
    return { session: done.session, ctx: readyCtx, input, disclosure };
  }

  it("accepts a correct, dwelled submission", async () => {
    const { session, ctx, input } = await atConsent();
    const result = prepareSubmission(ctx, session, input);
    assert.equal(result.kind, "ready");
  });

  it("requires the checkbox, the exact disclosure version, and the exact rendered hash", async () => {
    const { session, ctx, input } = await atConsent();
    const cases = [
      { ...input, consent: { ...input.consent, accepted: false } },
      { ...input, consent: { ...input.consent, accepted: "true" } },
      { ...input, consent: { ...input.consent, accepted: undefined } },
      { ...input, consent: { ...input.consent, disclosureVersionKey: "other" } },
      { ...input, consent: { ...input.consent, disclosureTextHash: "0".repeat(64) } },
    ];
    for (const attempt of cases) {
      const result = prepareSubmission(ctx, session, attempt);
      assert.equal(result.kind, "rejected", JSON.stringify(attempt.consent));
    }
  });

  it("rejects a filled honeypot and a submit that is faster than a human could review", async () => {
    const { session, ctx, input } = await atConsent();
    assert.equal(prepareSubmission(ctx, session, { ...input, honeypot: "http://spam" }).kind, "rejected");
    const early = { ...ctx, now: new Date(Date.parse(session.consentViewedAt!) + MIN_CONSENT_DWELL_MS - 1) };
    assert.equal(prepareSubmission(early, session, input).kind, "rejected");
  });

  it("is stale for the wrong step key or revision", async () => {
    const { session, ctx, input } = await atConsent();
    assert.equal(prepareSubmission(ctx, session, { ...input, stepKey: "contact" }).kind, "stale");
    assert.equal(prepareSubmission(ctx, session, { ...input, revision: input.revision - 1 }).kind, "stale");
  });

  it("completeSession finalizes the session and drops contact PII", async () => {
    const { session, ctx } = await atConsent();
    const completed = completeSession(ctx, session, { adapter: "mock", reference: "mock_x" });
    assert.equal(completed.status, "completed");
    assert.equal(completed.contact, undefined);
    assert.equal(completed.submission?.reference, "mock_x");
    assert.equal(completed.revision, session.revision + 1);
    const again = await applyAnswer(ctx, completed, { stepKey: "consent", revision: completed.revision, value: "x" });
    assert.equal(again.kind, "stale");
  });
});

describe("first touch is immutable (scenario I)", () => {
  const first = { utm_campaign: "syn_fex_burial", campaign_id: "syn_cmp_fex_burial_01", ad_id: "syn_ad_fex_burial_v1" };
  const second = { ...first, ad_id: "syn_ad_fex_family_v2" };

  it("records a differing query as lastObserved and leaves firstTouch and the variant alone", () => {
    const { session, ctx } = startSession(first);
    assert.equal(session.presentationVariant, "burial-cost");
    const later = captureFunnelAttribution({ query: second, now: new Date(ctx.now.getTime() + 1000) });
    const observed = observeAttribution(ctx, session, later);
    assert.equal(observed.session.attribution.firstTouch.ad_id, "syn_ad_fex_burial_v1");
    assert.equal(observed.session.attribution.lastObserved?.ad_id, "syn_ad_fex_family_v2");
    assert.equal(observed.session.attribution.observedCount, 1);
    assert.equal(observed.session.presentationVariant, "burial-cost");
    assert.deepEqual(
      observed.events.map((event) => event.type),
      ["session_resumed", "attribution_observed"]
    );
    assert.equal(observed.session.revision, session.revision + 1);
  });

  it("does not record an identical query, an empty query, or a hostile one", () => {
    const { session, ctx } = startSession(first);
    const same = observeAttribution(ctx, session, captureFunnelAttribution({ query: first, now: ctx.now }));
    assert.equal(same.session, session);
    const empty = observeAttribution(ctx, session, captureFunnelAttribution({ query: {}, now: ctx.now }));
    assert.equal(empty.session, session);
    const junk = observeAttribution(ctx, session, captureFunnelAttribution({ query: { ad_id: "<x>", junk: "1" }, now: ctx.now }));
    assert.equal(junk.session, session);
  });

  it("the firstTouch object is frozen, so code cannot overwrite it in place", () => {
    const { session } = startSession(first);
    assert.throws(() => {
      "use strict";
      (session.attribution.firstTouch as { ad_id?: string }).ad_id = "syn_ad_hijack";
    }, TypeError);
    assert.equal(session.attribution.firstTouch.ad_id, "syn_ad_fex_burial_v1");
  });

  it("a direct first visit keeps an empty first touch even after a later attributed visit", () => {
    const { session, ctx } = startSession({});
    const later = captureFunnelAttribution({ query: second, now: ctx.now });
    const observed = observeAttribution(ctx, session, later);
    assert.equal(observed.session.attribution.firstTouch.campaign_id, undefined);
    assert.equal(observed.session.attribution.lastObserved?.campaign_id, "syn_cmp_fex_burial_01");
    assert.equal(observed.session.presentationVariant, "default");
  });
});

describe("session TTL window", () => {
  it("extends the window on activity (sliding) by the configured hours", async () => {
    const { session, ctx } = startSession();
    assert.equal(Date.parse(session.expiresAt) - Date.parse(session.startedAt), 72 * 3_600_000);
    const later = makeContext(new Date(ctx.now.getTime() + 3_600_000));
    const next = await applyAnswer(later, session, { stepKey: "zip", revision: 0, value: ZIP.availableGeorgia });
    assert.equal(next.kind, "ok");
    if (next.kind === "ok") {
      assert.equal(Date.parse(next.session.expiresAt), later.now.getTime() + 72 * 3_600_000);
      assert.equal(next.session.startedAt, session.startedAt);
    }
  });
});
