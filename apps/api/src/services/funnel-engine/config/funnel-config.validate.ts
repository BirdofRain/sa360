import {
  funnelConfigSchema,
  RESERVED_VARIANT_KEY,
  type Condition,
  type FunnelConfig,
  type FunnelStepConfig,
  type StepTarget,
} from "./funnel-config.schema.js";

/**
 * Load-time validation of a funnel version (Phase 0 section 6.4). The same
 * checks would run at publish time in a later phase.
 *
 * Boundary 2 is enforced here in code: conditions may read only prior answers
 * and the geo result. A rule that names attribution, IP, user agent, referrer,
 * host, or time is rejected with a specific message.
 */

export type FunnelConfigValidation =
  | { ok: true; config: FunnelConfig }
  | { ok: false; issues: string[] };

const CONDITION_KEYS = new Set(["all", "any", "not", "answer", "op", "value", "geo", "geoState"]);

const FORBIDDEN_SIGNAL_TOKENS = new Set([
  "attribution",
  "fbclid",
  "fbc",
  "fbp",
  "campaign",
  "campaignid",
  "adset",
  "adsetid",
  "adid",
  "placement",
  "referrer",
  "referer",
  "host",
  "hostname",
  "domain",
  "origin",
  "ip",
  "ipaddress",
  "useragent",
  "ua",
  "crawler",
  "bot",
  "cookie",
  "header",
  "geoip",
  "timeofday",
]);

/** Whole-token match, so "zip" is not mistaken for "ip". */
function looksLikeRequestSignal(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("utm")) return true;
  if (FORBIDDEN_SIGNAL_TOKENS.has(lower.replace(/[^a-z0-9]/g, ""))) return true;
  return lower.split(/[^a-z0-9]+/).some((token) => token !== "" && FORBIDDEN_SIGNAL_TOKENS.has(token));
}

export function targetsOf(step: FunnelStepConfig): StepTarget[] {
  return [...step.next.map((rule) => rule.then), step.defaultNext];
}

function collectConditionIssues(
  raw: unknown,
  path: string,
  issues: string[],
  depth = 0
): void {
  if (depth > 12) {
    issues.push(`${path}: condition nesting is too deep`);
    return;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!CONDITION_KEYS.has(key)) {
      issues.push(
        looksLikeRequestSignal(key)
          ? `${path}: condition key "${key}" references a request or attribution signal; conditions may use only prior answers and geo`
          : `${path}: unknown condition key "${key}"`
      );
      continue;
    }
    if (key === "answer" && typeof value === "string" && looksLikeRequestSignal(value)) {
      issues.push(
        `${path}: condition answer "${value}" looks like an attribution or request signal; conditions may use only prior answers and geo`
      );
    }
    if (key === "all" || key === "any") {
      if (Array.isArray(value)) {
        value.forEach((child, index) => collectConditionIssues(child, `${path}.${key}[${index}]`, issues, depth + 1));
      }
    } else if (key === "not") {
      collectConditionIssues(value, `${path}.not`, issues, depth + 1);
    }
  }
}

/** Scans the untrusted raw input so the message names the forbidden signal, not just a schema failure. */
function collectRawForbiddenSignals(raw: unknown): string[] {
  const issues: string[] = [];
  if (!raw || typeof raw !== "object") return issues;
  const steps = (raw as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return issues;
  steps.forEach((step, stepIndex) => {
    const next = (step as { next?: unknown } | null)?.next;
    if (!Array.isArray(next)) return;
    next.forEach((rule, ruleIndex) => {
      const when = (rule as { when?: unknown } | null)?.when;
      collectConditionIssues(when, `steps[${stepIndex}].next[${ruleIndex}].when`, issues);
    });
  });
  return issues;
}

function conditionRefs(condition: Condition, out: { answers: Set<string>; geo: boolean }): void {
  if ("all" in condition) condition.all.forEach((child) => conditionRefs(child, out));
  else if ("any" in condition) condition.any.forEach((child) => conditionRefs(child, out));
  else if ("not" in condition) conditionRefs(condition.not, out);
  else if ("answer" in condition) out.answers.add(condition.answer);
  else out.geo = true;
}

function conditionAnswerChecks(
  condition: Condition,
  stepByKey: Map<string, FunnelStepConfig>,
  path: string,
  issues: string[]
): void {
  if ("all" in condition) {
    condition.all.forEach((child, i) => conditionAnswerChecks(child, stepByKey, `${path}.all[${i}]`, issues));
  } else if ("any" in condition) {
    condition.any.forEach((child, i) => conditionAnswerChecks(child, stepByKey, `${path}.any[${i}]`, issues));
  } else if ("not" in condition) {
    conditionAnswerChecks(condition.not, stepByKey, `${path}.not`, issues);
  } else if ("answer" in condition) {
    const referenced = stepByKey.get(condition.answer);
    if (!referenced) return;
    if (referenced.type === "contact" || referenced.type === "consent") {
      issues.push(`${path}: conditions may not read ${referenced.type} step "${referenced.key}"`);
      return;
    }
    if (referenced.type === "single_choice") {
      const values = new Set(referenced.options.map((option) => option.value));
      const compared =
        condition.value === undefined ? [] : Array.isArray(condition.value) ? condition.value : [condition.value];
      for (const value of compared) {
        if (!values.has(value)) {
          issues.push(`${path}: value "${value}" is not an option of step "${referenced.key}"`);
        }
      }
    }
  }
}

export function validateFunnelConfig(raw: unknown): FunnelConfigValidation {
  const issues: string[] = collectRawForbiddenSignals(raw);

  const parsed = funnelConfigSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push(`schema: ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    }
    return { ok: false, issues };
  }
  if (issues.length > 0) return { ok: false, issues };

  const config = parsed.data;
  const stepByKey = new Map<string, FunnelStepConfig>();
  for (const step of config.steps) {
    if (stepByKey.has(step.key)) issues.push(`duplicate step key "${step.key}"`);
    stepByKey.set(step.key, step);
  }
  if (!stepByKey.has(config.entryStepKey)) {
    issues.push(`entryStepKey "${config.entryStepKey}" is not a step`);
    return { ok: false, issues };
  }

  const variantKeys = new Set<string>();
  for (const variant of config.presentation.variants) {
    if (variant.variantKey === RESERVED_VARIANT_KEY) {
      issues.push(`variant key "${RESERVED_VARIANT_KEY}" is reserved for the default presentation`);
    }
    if (variantKeys.has(variant.variantKey)) issues.push(`duplicate variant key "${variant.variantKey}"`);
    variantKeys.add(variant.variantKey);
  }

  const consentSteps = config.steps.filter((step) => step.type === "consent");
  if (consentSteps.length !== 1) issues.push(`exactly one consent step is required (found ${consentSteps.length})`);
  const zipSteps = config.steps.filter((step) => step.type === "zip");
  if (zipSteps.length > 1) issues.push("at most one zip step is supported");
  if (config.steps.filter((step) => step.type === "contact").length > 1) {
    issues.push("at most one contact step is supported");
  }

  for (const step of config.steps) {
    if (step.type === "single_choice") {
      const values = new Set<string>();
      for (const option of step.options) {
        if (values.has(option.value)) issues.push(`step "${step.key}": duplicate option value "${option.value}"`);
        values.add(option.value);
      }
    }
    if (step.type === "contact") {
      const names = new Set<string>();
      for (const field of step.fields) {
        if (names.has(field.name)) issues.push(`step "${step.key}": duplicate field "${field.name}"`);
        names.add(field.name);
      }
    }
    for (const target of targetsOf(step)) {
      if ("goto" in target) {
        if (!stepByKey.has(target.goto)) issues.push(`step "${step.key}": goto "${target.goto}" is not a step`);
        if (target.goto === step.key) issues.push(`step "${step.key}": goto itself`);
      } else if ("disqualify" in target) {
        if (!config.disqualifications[target.disqualify]) {
          issues.push(`step "${step.key}": disqualification "${target.disqualify}" is not defined`);
        }
      } else if (step.type !== "consent") {
        issues.push(`step "${step.key}": complete is allowed only from the consent step`);
      }
    }
    if (step.type === "consent") {
      if (step.next.length > 0) issues.push(`consent step "${step.key}" may not branch`);
      if (!("complete" in step.defaultNext)) {
        issues.push(`consent step "${step.key}" must complete`);
      }
    } else if ("complete" in step.defaultNext) {
      issues.push(`step "${step.key}": defaultNext may not complete`);
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const order = topologicalOrder(config, stepByKey, issues);
  if (!order) return { ok: false, issues };

  const reachable = new Set<string>([config.entryStepKey]);
  const predecessors = new Map<string, Set<string>>();
  for (const key of order) {
    const step = stepByKey.get(key)!;
    if (!reachable.has(key)) continue;
    for (const target of targetsOf(step)) {
      if (!("goto" in target)) continue;
      reachable.add(target.goto);
      const set = predecessors.get(target.goto) ?? new Set<string>();
      set.add(key);
      predecessors.set(target.goto, set);
    }
  }
  for (const step of config.steps) {
    if (!reachable.has(step.key)) issues.push(`step "${step.key}" is not reachable from "${config.entryStepKey}"`);
  }
  for (const consent of consentSteps) {
    if (!reachable.has(consent.key)) issues.push(`consent step "${consent.key}" is not reachable`);
  }

  const dominators = computeDominators(order, config.entryStepKey, predecessors);

  for (const step of config.steps) {
    const doms = dominators.get(step.key) ?? new Set<string>();
    step.next.forEach((rule, index) => {
      const path = `step "${step.key}" rule ${index}`;
      const refs = { answers: new Set<string>(), geo: false };
      conditionRefs(rule.when, refs);
      for (const answerKey of refs.answers) {
        const referenced = stepByKey.get(answerKey);
        if (!referenced) {
          issues.push(`${path}: condition reads unknown step "${answerKey}"`);
        } else if (!doms.has(answerKey)) {
          issues.push(`${path}: condition reads "${answerKey}", which is not guaranteed to precede "${step.key}"`);
        }
      }
      if (refs.geo) {
        const hasZip = [...doms].some((key) => stepByKey.get(key)?.type === "zip");
        if (!hasZip) issues.push(`${path}: geo condition needs a zip step that always precedes "${step.key}"`);
      }
      conditionAnswerChecks(rule.when, stepByKey, path, issues);
    });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, config };
}

export function assertValidFunnelConfig(raw: unknown): FunnelConfig {
  const result = validateFunnelConfig(raw);
  if (!result.ok) {
    throw new Error(`Invalid funnel config:\n- ${result.issues.join("\n- ")}`);
  }
  return result.config;
}

function topologicalOrder(
  config: FunnelConfig,
  stepByKey: Map<string, FunnelStepConfig>,
  issues: string[]
): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const order: string[] = [];
  let cyclic = false;

  const visit = (key: string): void => {
    if (cyclic) return;
    const current = state.get(key);
    if (current === "done") return;
    if (current === "visiting") {
      cyclic = true;
      issues.push(`cycle detected at step "${key}"; back is navigation history, not a graph edge`);
      return;
    }
    state.set(key, "visiting");
    const step = stepByKey.get(key)!;
    for (const target of targetsOf(step)) {
      if ("goto" in target) visit(target.goto);
    }
    state.set(key, "done");
    order.push(key);
  };
  visit(config.entryStepKey);
  if (cyclic) return null;
  // Reverse post-order is a topological order of the reachable subgraph.
  return order.reverse();
}

function computeDominators(
  order: string[],
  entry: string,
  predecessors: Map<string, Set<string>>
): Map<string, Set<string>> {
  const dominators = new Map<string, Set<string>>();
  for (const key of order) {
    if (key === entry) {
      dominators.set(key, new Set([key]));
      continue;
    }
    const predDomSets = [...(predecessors.get(key) ?? [])]
      .map((pred) => dominators.get(pred))
      .filter((set): set is Set<string> => set !== undefined);
    const intersection: Set<string> | null =
      predDomSets.length === 0
        ? null
        : predDomSets.reduce<Set<string>>(
            (acc, set) => new Set<string>([...acc].filter((candidate) => set.has(candidate))),
            new Set<string>(predDomSets[0])
          );
    const result = intersection ?? new Set<string>();
    result.add(key);
    dominators.set(key, result);
  }
  return dominators;
}
