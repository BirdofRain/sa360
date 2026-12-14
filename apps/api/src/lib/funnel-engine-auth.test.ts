import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkFunnelEngineKey } from "./funnel-engine-auth.js";

const KEY = "synthetic-funnel-key-0123456789abcdef-xyz";
const env = { SA360_FUNNEL_ENGINE_KEY: KEY };

describe("checkFunnelEngineKey", () => {
  it("accepts only the exact key", () => {
    assert.equal(checkFunnelEngineKey(KEY, env), "ok");
    for (const header of [undefined, "", "wrong", KEY.slice(1), `${KEY} `, [KEY], "x".repeat(600)]) {
      assert.equal(checkFunnelEngineKey(header as never, env), "invalid", String(header));
    }
  });

  it("is unconfigured, never a pass, when the server key is missing or short", () => {
    for (const configured of [undefined, "", "short"]) {
      for (const header of [undefined, "", configured, KEY]) {
        assert.equal(checkFunnelEngineKey(header, { SA360_FUNNEL_ENGINE_KEY: configured }), "unconfigured");
      }
    }
  });
});
