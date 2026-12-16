import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FUNNEL_ENGINE_ENABLED_ENV,
  FUNNEL_ENGINE_KEY_ENV,
  FUNNEL_SUBMISSION_MODE_ENV,
  isFunnelEngineEnabled,
  readFunnelEngineKey,
  resolveFunnelSubmissionMode,
} from "./funnel-engine-env.js";

describe("funnel engine flags", () => {
  it("is disabled when unset or anything other than the exact string true", () => {
    assert.equal(isFunnelEngineEnabled({}), false);
    for (const value of ["", "1", "TRUE", "True", "yes", " true", "true ", "on"]) {
      assert.equal(isFunnelEngineEnabled({ [FUNNEL_ENGINE_ENABLED_ENV]: value }), false, JSON.stringify(value));
    }
    assert.equal(isFunnelEngineEnabled({ [FUNNEL_ENGINE_ENABLED_ENV]: "true" }), true);
  });

  it("reads the process environment by default, which is off in the test environment", () => {
    assert.equal(isFunnelEngineEnabled(), false);
  });

  it("submission mode is mock when unset or blank and throws for anything else", () => {
    assert.equal(resolveFunnelSubmissionMode({}), "mock");
    assert.equal(resolveFunnelSubmissionMode({ [FUNNEL_SUBMISSION_MODE_ENV]: "  " }), "mock");
    assert.equal(resolveFunnelSubmissionMode({ [FUNNEL_SUBMISSION_MODE_ENV]: "mock" }), "mock");
    for (const mode of ["source_intake", "MOCK", "ghl", "live", "true"]) {
      assert.throws(() => resolveFunnelSubmissionMode({ [FUNNEL_SUBMISSION_MODE_ENV]: mode }), /must be "mock"/, mode);
    }
  });

  it("requires a key of at least 32 characters", () => {
    assert.equal(readFunnelEngineKey({}), null);
    assert.equal(readFunnelEngineKey({ [FUNNEL_ENGINE_KEY_ENV]: "short" }), null);
    assert.equal(readFunnelEngineKey({ [FUNNEL_ENGINE_KEY_ENV]: "k".repeat(31) }), null);
    assert.equal(readFunnelEngineKey({ [FUNNEL_ENGINE_KEY_ENV]: `  ${"k".repeat(32)}  ` }), "k".repeat(32));
  });
});
