import type { FunnelConfig, FunnelStepConfig, StepTarget } from "../config/funnel-config.schema.js";
import type { FunnelSession } from "../types.js";
import { resolveTarget, type BranchContext } from "./branching.js";

export function indexSteps(config: FunnelConfig): Map<string, FunnelStepConfig> {
  return new Map(config.steps.map((step) => [step.key, step]));
}

export type PathState = Pick<FunnelSession, "answers" | "contact" | "geo">;

function branchContext(state: PathState): BranchContext {
  return {
    answers: state.answers,
    geo: state.geo ? { state: state.geo.state, available: state.geo.available } : undefined,
  };
}

export function isStepAnswered(step: FunnelStepConfig, state: PathState): boolean {
  switch (step.type) {
    case "zip":
    case "single_choice":
      return state.answers[step.key] !== undefined;
    case "contact":
      return state.contact !== undefined;
    case "consent":
      return false;
  }
}

export type PathWalk = {
  /** Answered steps, in order, from the entry step. */
  visited: string[];
  /** First step on the path that has no answer yet. */
  frontier?: string;
  /** Set when the walk ends at a disqualification or completion. */
  terminal?: StepTarget;
};

/** Walks the graph from the entry step using only stored answers and geo. */
export function walkPath(config: FunnelConfig, state: PathState): PathWalk {
  const steps = indexSteps(config);
  const visited: string[] = [];
  let key = config.entryStepKey;
  for (let guard = 0; guard <= config.steps.length; guard += 1) {
    const step = steps.get(key);
    if (!step) return { visited };
    if (!isStepAnswered(step, state)) return { visited, frontier: key };
    visited.push(key);
    const target = resolveTarget(step, branchContext(state));
    if (!("goto" in target)) return { visited, terminal: target };
    key = target.goto;
  }
  return { visited };
}

/** Every step reachable from `startKey` through any branch, including itself. */
export function reachableFrom(config: FunnelConfig, startKey: string): Set<string> {
  const steps = indexSteps(config);
  const seen = new Set<string>();
  const stack = [startKey];
  while (stack.length > 0) {
    const key = stack.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const step = steps.get(key);
    if (!step) continue;
    for (const target of [...step.next.map((rule) => rule.then), step.defaultNext]) {
      if ("goto" in target) stack.push(target.goto);
    }
  }
  return seen;
}

/** Fewest steps still to answer from `fromKey` through the consent step, inclusive. */
export function minStepsToConsent(config: FunnelConfig, fromKey: string): number {
  const steps = indexSteps(config);
  const memo = new Map<string, number>();
  const visit = (key: string): number => {
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const step = steps.get(key);
    if (!step) return Number.POSITIVE_INFINITY;
    if (step.type === "consent") {
      memo.set(key, 1);
      return 1;
    }
    let best = Number.POSITIVE_INFINITY;
    for (const target of [...step.next.map((rule) => rule.then), step.defaultNext]) {
      if ("goto" in target) best = Math.min(best, 1 + visit(target.goto));
    }
    memo.set(key, best);
    return best;
  };
  return visit(fromKey);
}
