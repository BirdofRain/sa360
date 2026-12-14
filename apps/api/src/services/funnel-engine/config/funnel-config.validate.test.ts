import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SYNTHETIC_FEX_CONFIG_V1 } from "./fixtures/fex-poc.v1.js";
import { validateFunnelConfig } from "./funnel-config.validate.js";
import { buildFunnelRegistry, hashFunnelConfig } from "./funnel-registry.js";
import {
  SYNTHETIC_BRAND,
  SYNTHETIC_DEFINITION,
  SYNTHETIC_FUNNEL_KEY,
  SYNTHETIC_FUNNEL_VERSION,
} from "./fixtures/fex-poc.v1.js";

type Mutable = Record<string, unknown> & {
  steps: Array<Record<string, any>>;
  presentation: Record<string, any>;
  disqualifications: Record<string, unknown>;
};

function clone(): Mutable {
  return structuredClone(SYNTHETIC_FEX_CONFIG_V1) as unknown as Mutable;
}

function step(config: Mutable, key: string) {
  const found = config.steps.find((candidate) => candidate.key === key);
  assert.ok(found, `step ${key}`);
  return found;
}

function issuesOf(raw: unknown): string[] {
  const result = validateFunnelConfig(raw);
  assert.equal(result.ok, false, "expected the config to be rejected");
  return result.ok ? [] : result.issues;
}

describe("validateFunnelConfig", () => {
  it("accepts the synthetic fex-poc v1 fixture", () => {
    const result = validateFunnelConfig(SYNTHETIC_FEX_CONFIG_V1);
    assert.equal(result.ok, true, result.ok ? "" : result.issues.join("\n"));
  });

  it("allows a rule to read its own step's answer and the geo result after a zip step", () => {
    const config = clone();
    step(config, "age_range").next.push({
      when: { all: [{ geo: "available" }, { answer: "age_range", op: "eq", value: "50-59" }] },
      then: { goto: "coverage_objective" },
    });
    assert.equal(validateFunnelConfig(config).ok, true);
  });

  it("does not mistake the step key 'zip' for an IP signal", () => {
    const config = clone();
    step(config, "age_range").next.push({
      when: { answer: "zip", op: "exists" },
      then: { goto: "coverage_objective" },
    });
    assert.equal(validateFunnelConfig(config).ok, true);
  });

  describe("boundary 2: conditions cannot read attribution or request signals", () => {
    const signalKeys = [
      "attribution",
      "fbclid",
      "utm_source",
      "utm_campaign",
      "campaign_id",
      "adset_id",
      "ad_id",
      "placement",
      "ip",
      "ipAddress",
      "userAgent",
      "referrer",
      "host",
    ];
    for (const signal of signalKeys) {
      it(`rejects a condition keyed on "${signal}"`, () => {
        const config = clone();
        step(config, "age_range").next.push({
          when: { [signal]: "x" },
          then: { disqualify: "age_outside_program" },
        });
        const issues = issuesOf(config);
        assert.ok(
          issues.some((issue) => issue.includes("references a request or attribution signal")),
          issues.join("\n")
        );
      });

      it(`rejects an answer condition that names "${signal}"`, () => {
        const config = clone();
        step(config, "age_range").next.push({
          when: { answer: signal, op: "eq", value: "x" },
          then: { disqualify: "age_outside_program" },
        });
        const issues = issuesOf(config);
        assert.ok(issues.length > 0);
      });
    }

    it("rejects unknown condition keys even when they do not look like signals", () => {
      const config = clone();
      step(config, "age_range").next.push({ when: { mood: "x" }, then: { goto: "coverage_objective" } });
      assert.ok(issuesOf(config).some((issue) => issue.includes('unknown condition key "mood"')));
    });

    it("rejects a rule nested inside all/any/not", () => {
      const config = clone();
      step(config, "age_range").next.push({
        when: { not: { any: [{ fbclid: "exists" }] } },
        then: { goto: "coverage_objective" },
      });
      assert.ok(issuesOf(config).some((issue) => issue.includes("fbclid")));
    });
  });

  describe("variant scope (section 6.6)", () => {
    it("rejects a variant that tries to set steps, options, consent, or disqualification", () => {
      for (const extra of [
        { steps: [] },
        { options: [] },
        { consent: { submitButtonLabel: "x" } },
        { disqualifications: {} },
        { skipSteps: ["zip"] },
        { hidden: true },
      ]) {
        const config = clone();
        config.presentation.variants.push({
          variantKey: "bad-scope",
          match: { campaign_id: "syn_cmp_x" },
          copy: { headline: "x", ...extra },
        });
        assert.equal(validateFunnelConfig(config).ok, false, JSON.stringify(extra));
      }
    });

    it("rejects an unknown match key and an empty match", () => {
      const a = clone();
      a.presentation.variants.push({ variantKey: "bad-a", match: { fbclid: "x" }, copy: {} });
      assert.equal(validateFunnelConfig(a).ok, false);
      const b = clone();
      b.presentation.variants.push({ variantKey: "bad-b", match: {}, copy: {} });
      assert.equal(validateFunnelConfig(b).ok, false);
    });

    it("rejects the reserved key and duplicates", () => {
      const reserved = clone();
      reserved.presentation.variants.push({ variantKey: "default", match: { ad_id: "syn_ad_x" }, copy: {} });
      assert.ok(issuesOf(reserved).some((issue) => issue.includes("reserved")));
      const dup = clone();
      dup.presentation.variants.push({ ...dup.presentation.variants[0] });
      assert.ok(issuesOf(dup).some((issue) => issue.includes("duplicate variant")));
    });
  });

  describe("graph rules", () => {
    it("rejects a goto to an unknown step", () => {
      const config = clone();
      step(config, "coverage_amount").defaultNext = { goto: "nope" };
      assert.ok(issuesOf(config).some((issue) => issue.includes('goto "nope"')));
    });

    it("rejects an undefined disqualification key", () => {
      const config = clone();
      step(config, "age_range").next[0].then = { disqualify: "ghost" };
      assert.ok(issuesOf(config).some((issue) => issue.includes('"ghost" is not defined')));
    });

    it("rejects a cycle", () => {
      const config = clone();
      step(config, "coverage_amount").defaultNext = { goto: "age_range" };
      assert.ok(issuesOf(config).some((issue) => issue.includes("cycle")));
    });

    it("rejects an unreachable step", () => {
      const config = clone();
      config.steps.splice(
        config.steps.findIndex((s) => s.key === "consent"),
        0,
        {
          key: "orphan",
          type: "single_choice",
          prompt: "Orphan?",
          required: true,
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
          next: [],
          defaultNext: { goto: "consent" },
        }
      );
      assert.ok(issuesOf(config).some((issue) => issue.includes('"orphan" is not reachable')));
    });

    it("rejects completion from a non-consent step and branching from consent", () => {
      const early = clone();
      step(early, "coverage_amount").defaultNext = { complete: true };
      assert.ok(issuesOf(early).length > 0);
      const branching = clone();
      step(branching, "consent").next.push({ when: { geo: "available" }, then: { goto: "zip" } });
      assert.ok(issuesOf(branching).length > 0);
    });

    it("requires exactly one consent step", () => {
      const config = clone();
      config.steps = config.steps.filter((s) => s.key !== "consent");
      step(config, "contact").defaultNext = { disqualify: "not_available" };
      assert.ok(issuesOf(config).some((issue) => issue.includes("exactly one consent step")));
    });

    it("rejects a condition that reads a step not guaranteed to precede it", () => {
      const config = clone();
      // existing_coverage is skipped on most paths, so coverage_amount cannot rely on it.
      step(config, "coverage_amount").next.push({
        when: { answer: "existing_coverage", op: "eq", value: "term_life" },
        then: { goto: "contact" },
      });
      assert.ok(issuesOf(config).some((issue) => issue.includes("not guaranteed to precede")));
    });

    it("rejects a condition that reads a later step", () => {
      const config = clone();
      step(config, "age_range").next.push({
        when: { answer: "coverage_amount", op: "eq", value: "5k_10k" },
        then: { goto: "coverage_objective" },
      });
      assert.ok(issuesOf(config).some((issue) => issue.includes("not guaranteed to precede")));
    });

    it("rejects conditions on contact or consent steps and on values that are not options", () => {
      const contact = clone();
      step(contact, "consent").next = [];
      step(contact, "coverage_amount").next.push({
        when: { answer: "contact", op: "exists" },
        then: { goto: "contact" },
      });
      assert.ok(issuesOf(contact).length > 0);
      const badValue = clone();
      step(badValue, "age_range").next[0].when = { answer: "age_range", op: "eq", value: "teenager" };
      assert.ok(issuesOf(badValue).some((issue) => issue.includes('"teenager" is not an option')));
    });

    it("rejects a geo condition on a path with no zip step before it", () => {
      const config = clone();
      config.entryStepKey = "age_range";
      config.steps = config.steps.filter((s) => s.key !== "zip");
      step(config, "age_range").next.push({ when: { geo: "available" }, then: { goto: "coverage_objective" } });
      assert.ok(issuesOf(config).some((issue) => issue.includes("geo condition needs a zip step")));
    });
  });
});

describe("funnel registry", () => {
  it("hashes canonical JSON independent of key order and detects changes", () => {
    const reverseKeys = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reverseKeys);
      if (value && typeof value === "object") {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .reverse()
            .map(([k, v]) => [k, reverseKeys(v)])
        );
      }
      return value;
    };
    const original = hashFunnelConfig(SYNTHETIC_FEX_CONFIG_V1);
    assert.match(original, /^[0-9a-f]{64}$/);
    assert.equal(hashFunnelConfig(reverseKeys(SYNTHETIC_FEX_CONFIG_V1) as typeof SYNTHETIC_FEX_CONFIG_V1), original);
    const changed = clone();
    step(changed, "zip").prompt = "Different prompt?";
    assert.notEqual(hashFunnelConfig(changed as unknown as typeof SYNTHETIC_FEX_CONFIG_V1), original);
  });

  it("refuses to build when a config is invalid", () => {
    const bad = clone();
    step(bad, "age_range").defaultNext = { goto: "ghost" };
    assert.throws(
      () =>
        buildFunnelRegistry([
          {
            definition: SYNTHETIC_DEFINITION,
            brand: SYNTHETIC_BRAND,
            versions: [{ version: SYNTHETIC_FUNNEL_VERSION, config: bad }],
          },
        ]),
      /Invalid funnel config/
    );
  });

  it("resolves only active brand domains and pins versions", () => {
    const registry = buildFunnelRegistry([
      {
        definition: SYNTHETIC_DEFINITION,
        brand: SYNTHETIC_BRAND,
        versions: [{ version: SYNTHETIC_FUNNEL_VERSION, config: SYNTHETIC_FEX_CONFIG_V1 }],
      },
    ]);
    assert.equal(registry.resolveHost("fex-demo.localhost")?.defaultFunnelKey, SYNTHETIC_FUNNEL_KEY);
    assert.equal(registry.resolveHost("evil.example"), null);
    assert.equal(registry.getVersion(SYNTHETIC_FUNNEL_KEY, 1)?.version, 1);
    assert.equal(registry.getVersion(SYNTHETIC_FUNNEL_KEY, 2), null);
  });
});
