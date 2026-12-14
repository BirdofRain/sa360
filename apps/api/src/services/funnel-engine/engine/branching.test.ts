import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Condition } from "../config/funnel-config.schema.js";
import { SYNTHETIC_FEX_CONFIG_V1 } from "../config/fixtures/fex-poc.v1.js";
import { evaluateCondition, resolveTarget, type BranchContext } from "./branching.js";

const ctx: BranchContext = { answers: { objective: "burial", age: "70-79" }, geo: { state: "GA", available: true } };

describe("evaluateCondition", () => {
  const cases: Array<[string, Condition, boolean]> = [
    ["eq true", { answer: "objective", op: "eq", value: "burial" }, true],
    ["eq false", { answer: "objective", op: "eq", value: "other" }, false],
    ["neq", { answer: "objective", op: "neq", value: "other" }, true],
    ["in", { answer: "age", op: "in", value: ["60-69", "70-79"] }, true],
    ["not_in", { answer: "age", op: "not_in", value: ["60-69"] }, true],
    ["exists", { answer: "age", op: "exists" }, true],
    ["missing exists", { answer: "ghost", op: "exists" }, false],
    ["missing eq", { answer: "ghost", op: "eq", value: "x" }, false],
    ["missing neq is false, never a default pass", { answer: "ghost", op: "neq", value: "x" }, false],
    ["missing not_in is false", { answer: "ghost", op: "not_in", value: ["x"] }, false],
    ["geo available", { geo: "available" }, true],
    ["geo unavailable", { geo: "unavailable" }, false],
    ["geoState in", { geoState: "in", value: ["GA", "TX"] }, true],
    ["geoState not_in", { geoState: "not_in", value: ["GA"] }, false],
    ["all", { all: [{ geo: "available" }, { answer: "age", op: "eq", value: "70-79" }] }, true],
    ["any", { any: [{ geo: "unavailable" }, { answer: "age", op: "eq", value: "70-79" }] }, true],
    ["not", { not: { geo: "available" } }, false],
  ];
  for (const [name, condition, expected] of cases) {
    it(name, () => assert.equal(evaluateCondition(condition, ctx), expected));
  }

  it("treats geo conditions as false when geo has not been resolved", () => {
    assert.equal(evaluateCondition({ geo: "available" }, { answers: {} }), false);
    assert.equal(evaluateCondition({ geo: "unavailable" }, { answers: {} }), false);
    assert.equal(evaluateCondition({ geoState: "in", value: ["GA"] }, { answers: {} }), false);
  });
});

describe("resolveTarget", () => {
  const steps = new Map(SYNTHETIC_FEX_CONFIG_V1.steps.map((step) => [step.key, step]));

  it("uses the first matching rule, otherwise defaultNext", () => {
    const objective = steps.get("coverage_objective")!;
    assert.deepEqual(resolveTarget(objective, { answers: { coverage_objective: "replace_existing" } }), {
      goto: "existing_coverage",
    });
    assert.deepEqual(resolveTarget(objective, { answers: { coverage_objective: "burial_funeral" } }), {
      goto: "coverage_amount",
    });
  });

  it("zip step disqualifies unavailable markets and advances available ones", () => {
    const zip = steps.get("zip")!;
    assert.deepEqual(resolveTarget(zip, { answers: {}, geo: { state: "NY", available: false } }), {
      disqualify: "not_available",
    });
    assert.deepEqual(resolveTarget(zip, { answers: {}, geo: { state: "GA", available: true } }), { goto: "age_range" });
  });
});
