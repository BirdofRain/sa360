import { captureFunnelAttribution, type RawQuery } from "../attribution/attribution-capture.js";
import { getSyntheticFunnelRegistry } from "../config/funnel-registry.js";
import {
  SYNTHETIC_DEMO_ZIPS,
  SYNTHETIC_FUNNEL_KEY,
} from "../config/fixtures/fex-poc.v1.js";
import {
  applyAnswer,
  createSession,
  MIN_CONSENT_DWELL_MS,
  type EngineContext,
} from "../engine/step-machine.js";
import { SyntheticGeoAvailabilityProvider } from "../geo/synthetic-geo-availability.js";
import type { FunnelEventDraft, FunnelSession } from "../types.js";

/** Test-only helpers. Production code must not import this file. */

export const FIXED_NOW = new Date("2026-12-14T15:00:00.000Z");

export function syntheticFunnel() {
  const registry = getSyntheticFunnelRegistry();
  const funnel = registry.getFunnel(SYNTHETIC_FUNNEL_KEY)!;
  const version = registry.latestPublished(SYNTHETIC_FUNNEL_KEY)!;
  return { registry, funnel, version, brand: funnel.brand };
}

export function makeContext(now: Date = FIXED_NOW, overrides: Partial<EngineContext> = {}): EngineContext {
  const { funnel, version, brand } = syntheticFunnel();
  return {
    version,
    brand,
    leadTypeKey: funnel.definition.leadTypeKey,
    geo: new SyntheticGeoAvailabilityProvider({ now: () => now }),
    now,
    ...overrides,
  };
}

export function startSession(
  query: RawQuery = {},
  options: { now?: Date; referrer?: string; sessionId?: string; ctx?: EngineContext } = {}
): { session: FunnelSession; ctx: EngineContext; events: FunnelEventDraft[] } {
  const now = options.now ?? FIXED_NOW;
  const ctx = options.ctx ?? makeContext(now);
  const attribution = captureFunnelAttribution({
    query,
    landingPath: "/funnel/fex-poc",
    referrer: options.referrer,
    now,
  });
  const created = createSession({
    ctx,
    sessionId: options.sessionId ?? "sess_test_0001",
    tokenHash: "hash_test_0001",
    host: "fex-demo.localhost",
    attribution,
  });
  return { session: created.session, ctx, events: created.events };
}

export const GOOD_CONTACT = {
  firstName: "Pat",
  lastName: "Example",
  email: "Pat.Example@Example.test",
  phone: "(404) 555-0123",
};

export type Answered = { session: FunnelSession; stepKeys: string[]; events: FunnelEventDraft[] };

/** Drives answers through the machine and records the step key shown before each one. */
export async function answerSequence(
  ctx: EngineContext,
  start: FunnelSession,
  answers: Array<{ stepKey: string; value?: unknown; contact?: unknown }>
): Promise<Answered> {
  let session = start;
  const stepKeys: string[] = [session.currentStepKey];
  const events: FunnelEventDraft[] = [];
  for (const answer of answers) {
    const result = await applyAnswer(ctx, session, { ...answer, revision: session.revision });
    if (result.kind === "stale") throw new Error(`stale at ${answer.stepKey}`);
    if (result.kind === "rejected") throw new Error(`rejected at ${answer.stepKey}: ${JSON.stringify(result.errors)}`);
    session = result.session;
    events.push(...result.events);
    stepKeys.push(session.status === "active" ? session.currentStepKey : `(${session.status})`);
  }
  return { session, stepKeys, events };
}

export const HAPPY_ANSWERS = [
  { stepKey: "zip", value: SYNTHETIC_DEMO_ZIPS.availableGeorgia },
  { stepKey: "age_range", value: "70-79" },
  { stepKey: "coverage_objective", value: "burial_funeral" },
  { stepKey: "coverage_amount", value: "10k_15k" },
  { stepKey: "contact", contact: GOOD_CONTACT },
];

export function ctxAfterDwell(ctx: EngineContext, session: FunnelSession): EngineContext {
  const viewed = session.consentViewedAt ? Date.parse(session.consentViewedAt) : ctx.now.getTime();
  return { ...ctx, now: new Date(viewed + MIN_CONSENT_DWELL_MS + 1) };
}
