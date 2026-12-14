import type { Condition, FunnelStepConfig, StepTarget } from "../config/funnel-config.schema.js";

/**
 * Pure branching evaluator (Phase 0 section 6.4).
 *
 * The context type is deliberately tiny: prior answers and the server's geo
 * result. There is no field here for attribution, IP, user agent, referrer,
 * host, or time, so a rule cannot depend on them even by mistake.
 */
export type BranchContext = {
  answers: Readonly<Record<string, string>>;
  geo?: { state: string; available: boolean } | undefined;
};

export function evaluateCondition(condition: Condition, ctx: BranchContext): boolean {
  if ("all" in condition) return condition.all.every((child) => evaluateCondition(child, ctx));
  if ("any" in condition) return condition.any.some((child) => evaluateCondition(child, ctx));
  if ("not" in condition) return !evaluateCondition(condition.not, ctx);
  if ("geo" in condition) {
    if (!ctx.geo) return false;
    return condition.geo === "available" ? ctx.geo.available : !ctx.geo.available;
  }
  if ("geoState" in condition) {
    if (!ctx.geo) return false;
    const listed = condition.value.includes(ctx.geo.state as (typeof condition.value)[number]);
    return condition.geoState === "in" ? listed : !listed;
  }

  const answer = ctx.answers[condition.answer];
  switch (condition.op) {
    case "exists":
      return answer !== undefined;
    case "eq":
      return answer !== undefined && answer === condition.value;
    case "neq":
      return answer !== undefined && answer !== condition.value;
    case "in":
      return answer !== undefined && Array.isArray(condition.value) && condition.value.includes(answer);
    case "not_in":
      return answer !== undefined && Array.isArray(condition.value) && !condition.value.includes(answer);
  }
}

/** First matching rule wins. `defaultNext` guarantees a path forward. */
export function resolveTarget(step: FunnelStepConfig, ctx: BranchContext): StepTarget {
  for (const rule of step.next) {
    if (evaluateCondition(rule.when, ctx)) return rule.then;
  }
  return step.defaultNext;
}
