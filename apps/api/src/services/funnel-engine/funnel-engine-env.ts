/**
 * Feature flags and mode ceilings for the funnel engine (Phase 0 section 8).
 * Every flag defaults off. The exact string `"true"` is the only enabling value,
 * matching the existing `*_ENABLED` convention (Phase 0 section 3.11).
 */

export const FUNNEL_ENGINE_ENABLED_ENV = "SA360_FUNNEL_ENGINE_ENABLED";
export const FUNNEL_ENGINE_KEY_ENV = "SA360_FUNNEL_ENGINE_KEY";
export const FUNNEL_SUBMISSION_MODE_ENV = "SA360_FUNNEL_SUBMISSION_MODE";

export const FUNNEL_ENGINE_KEY_MIN_LENGTH = 32;

type Env = Readonly<Record<string, string | undefined>>;

export function isFunnelEngineEnabled(env: Env = process.env): boolean {
  return env[FUNNEL_ENGINE_ENABLED_ENV] === "true";
}

/**
 * Phase 1 accepts only `mock`. Any other non-blank value throws, so a
 * misconfigured process fails at startup instead of silently selecting a
 * different adapter.
 */
export function resolveFunnelSubmissionMode(env: Env = process.env): "mock" {
  const raw = env[FUNNEL_SUBMISSION_MODE_ENV]?.trim();
  if (raw === undefined || raw === "" || raw === "mock") return "mock";
  throw new Error(
    `${FUNNEL_SUBMISSION_MODE_ENV} must be "mock" (or unset) during Phase 1; refusing to start the funnel engine`
  );
}

export function readFunnelEngineKey(env: Env = process.env): string | null {
  const key = env[FUNNEL_ENGINE_KEY_ENV]?.trim();
  return key && key.length >= FUNNEL_ENGINE_KEY_MIN_LENGTH ? key : null;
}
