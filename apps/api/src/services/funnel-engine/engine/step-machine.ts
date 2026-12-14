import type { CampaignLeadTypeKey, FunnelViewError } from "@sa360/shared";

import {
  attributionFingerprint,
  deepFreezeAttribution,
  hasRetainedAttribution,
  type FunnelAttribution,
} from "../attribution/attribution-capture.js";
import { selectPresentationVariantKey } from "../attribution/presentation-match.js";
import type {
  FunnelBrandConfig,
  FunnelStepConfig,
  FunnelVersion,
} from "../config/funnel-config.schema.js";
import type { GeoAvailabilityProvider } from "../geo/geo-availability.types.js";
import type { FunnelEventDraft, FunnelSession } from "../types.js";
import {
  validateChoiceAnswer,
  validateContactAnswer,
  validateZipAnswer,
} from "./answer-validation.js";
import { resolveTarget } from "./branching.js";
import { renderDisclosure } from "./consent.js";
import { indexSteps, reachableFrom, walkPath } from "./path.js";

/**
 * The step machine: pure transitions over (version config, session, input).
 *
 * Nothing here reads attribution, IP, user agent, referrer, or host to decide
 * what happens next. Branching sees only prior answers and the geo result
 * (see `branching.ts`). Persistence, clocks, and the geo source are injected,
 * so the same code runs in memory now and against a database later.
 */

export type EngineContext = {
  version: FunnelVersion;
  brand: FunnelBrandConfig;
  leadTypeKey: CampaignLeadTypeKey;
  geo: GeoAvailabilityProvider;
  now: Date;
};

export type TransitionResult =
  | { kind: "ok"; session: FunnelSession; events: FunnelEventDraft[] }
  | { kind: "rejected"; session: FunnelSession; errors: FunnelViewError[]; events: FunnelEventDraft[] }
  | { kind: "stale"; session: FunnelSession };

export type AnswerInput = {
  stepKey: string;
  revision: number;
  /** zip and single_choice answers. */
  value?: unknown;
  /** contact answers. */
  contact?: unknown;
};

export type BackInput = { stepKey: string; revision: number };

export type ConsentSubmitInput = {
  stepKey: string;
  revision: number;
  consent: { accepted: unknown; disclosureVersionKey: unknown; disclosureTextHash: unknown };
  honeypot?: unknown;
};

/** A human needs at least this long on the consent step before submitting. */
export const MIN_CONSENT_DWELL_MS = 1500;

export type CreateSessionParams = {
  ctx: EngineContext;
  sessionId: string;
  tokenHash: string;
  host: string;
  attribution: FunnelAttribution;
};

function expiryFrom(ctx: EngineContext): string {
  return new Date(ctx.now.getTime() + ctx.version.config.sessionTtlHours * 3_600_000).toISOString();
}

function analyticsAttributionData(attribution: FunnelAttribution): Record<string, string> {
  const data: Record<string, string> = {};
  for (const key of ["campaign_id", "adset_id", "ad_id", "utm_campaign", "placement"] as const) {
    const value = attribution[key];
    if (value !== undefined) data[key] = value;
  }
  return data;
}

export function createSession(params: CreateSessionParams): { session: FunnelSession; events: FunnelEventDraft[] } {
  const { ctx, attribution } = params;
  const config = ctx.version.config;
  const variant = selectPresentationVariantKey(config, attribution);
  const nowIso = ctx.now.toISOString();
  const session: FunnelSession = {
    sessionId: params.sessionId,
    tokenHash: params.tokenHash,
    funnelKey: ctx.version.funnelKey,
    funnelVersion: ctx.version.version,
    brandKey: ctx.brand.brandKey,
    host: params.host,
    status: "active",
    currentStepKey: config.entryStepKey,
    history: [],
    answers: {},
    attribution: { firstTouch: deepFreezeAttribution(attribution), observedCount: 0 },
    presentationVariant: variant,
    revision: 0,
    startedAt: nowIso,
    lastActivityAt: nowIso,
    expiresAt: expiryFrom(ctx),
  };
  return {
    session,
    events: [
      {
        type: "session_started",
        data: { ...analyticsAttributionData(attribution), has_fbclid: attribution.fbclid !== undefined },
      },
      { type: "step_viewed", stepKey: config.entryStepKey },
    ],
  };
}

/** Sliding window: activity extends the resume window by the configured TTL. */
export function touchSession(ctx: EngineContext, session: FunnelSession): FunnelSession {
  return {
    ...session,
    lastActivityAt: ctx.now.toISOString(),
    expiresAt: expiryFrom(ctx),
  };
}

/**
 * Records a differing capture on a resumed session as `lastObserved`.
 * `firstTouch` is never touched here.
 */
export function observeAttribution(
  ctx: EngineContext,
  session: FunnelSession,
  attribution: FunnelAttribution
): { session: FunnelSession; events: FunnelEventDraft[] } {
  const resumed: FunnelEventDraft = { type: "session_resumed", stepKey: session.currentStepKey };
  if (!hasRetainedAttribution(attribution)) return { session, events: [resumed] };

  const reference = session.attribution.lastObserved ?? session.attribution.firstTouch;
  if (attributionFingerprint(reference) === attributionFingerprint(attribution)) {
    return { session, events: [resumed] };
  }
  return {
    session: {
      ...touchSession(ctx, session),
      revision: session.revision + 1,
      attribution: {
        firstTouch: session.attribution.firstTouch,
        lastObserved: deepFreezeAttribution(attribution),
        observedCount: session.attribution.observedCount + 1,
      },
    },
    events: [resumed, { type: "attribution_observed", data: analyticsAttributionData(attribution) }],
  };
}

function bump(ctx: EngineContext, session: FunnelSession, changes: Partial<FunnelSession>): FunnelSession {
  return touchSession(ctx, { ...session, ...changes, revision: session.revision + 1 });
}

function reject(
  ctx: EngineContext,
  session: FunnelSession,
  stepKey: string,
  errors: FunnelViewError[],
  reasonKey: string,
  values?: Record<string, string>
): TransitionResult {
  return {
    kind: "rejected",
    session: bump(ctx, session, {
      lastRejection: { stepKey, errors, ...(values ? { values } : {}) },
    }),
    errors,
    events: [{ type: "answer_rejected", stepKey, data: { reason: reasonKey } }],
  };
}

function isCurrent(session: FunnelSession, stepKey: string, revision: number): boolean {
  return session.currentStepKey === stepKey && session.revision === revision;
}

/**
 * Drops stored answers that are no longer on the path. An answer survives when
 * its step was answered on the new path, or can still be reached from the first
 * unanswered step (so editing one answer does not wipe unrelated later ones).
 */
export function pruneToPath(
  config: FunnelVersion["config"],
  session: Pick<FunnelSession, "answers" | "contact" | "geo">
): Pick<FunnelSession, "answers" | "contact" | "geo"> {
  const steps = indexSteps(config);
  const walk = walkPath(config, session);
  const keep = new Set<string>(walk.visited);
  if (walk.frontier) for (const key of reachableFrom(config, walk.frontier)) keep.add(key);

  const answers: Record<string, string> = {};
  for (const [key, value] of Object.entries(session.answers)) {
    if (keep.has(key)) answers[key] = value;
  }
  const keepsType = (type: FunnelStepConfig["type"]) =>
    [...keep].some((key) => steps.get(key)?.type === type);

  return {
    answers,
    contact: keepsType("contact") ? session.contact : undefined,
    geo: keepsType("zip") ? session.geo : undefined,
  };
}

function withoutUndefined(session: FunnelSession): FunnelSession {
  const copy: Partial<FunnelSession> = { ...session };
  for (const key of Object.keys(copy) as Array<keyof FunnelSession>) {
    if (copy[key] === undefined) delete copy[key];
  }
  return copy as FunnelSession;
}

export async function applyAnswer(
  ctx: EngineContext,
  session: FunnelSession,
  input: AnswerInput
): Promise<TransitionResult> {
  if (session.status !== "active" || !isCurrent(session, input.stepKey, input.revision)) {
    return { kind: "stale", session };
  }
  const config = ctx.version.config;
  const step = indexSteps(config).get(session.currentStepKey);
  if (!step || step.type === "consent") return { kind: "stale", session };

  const events: FunnelEventDraft[] = [];
  const draft: FunnelSession = {
    ...session,
    answers: { ...session.answers },
    lastRejection: undefined,
  };

  switch (step.type) {
    case "zip": {
      const zip = validateZipAnswer(input.value);
      const rawEcho = typeof input.value === "string" ? input.value.replace(/\p{C}/gu, "").slice(0, 16) : "";
      if (!zip.ok) {
        return reject(ctx, session, step.key, [{ field: step.key, message: zip.message }], "zip_format", {
          zip: rawEcho,
        });
      }
      const resolved = await ctx.geo.resolveZip(zip.zip5);
      if (!resolved) {
        return reject(
          ctx,
          session,
          step.key,
          [{ field: step.key, message: "We could not find that ZIP code. Check it and try again." }],
          "zip_unresolved",
          { zip: zip.zip5 }
        );
      }
      const availability = await ctx.geo.checkAvailability({
        leadTypeKey: ctx.leadTypeKey,
        zip5: resolved.zip5,
        state: resolved.state,
      });
      draft.answers[step.key] = resolved.zip5;
      draft.geo = {
        zip5: resolved.zip5,
        state: resolved.state,
        available: availability.available,
        source: availability.source,
      };
      events.push({ type: "geo_resolved", stepKey: step.key, data: { state: resolved.state, available: availability.available } });
      if (!availability.available) events.push({ type: "geo_unavailable", stepKey: step.key, data: { state: resolved.state } });
      break;
    }
    case "single_choice": {
      const choice = validateChoiceAnswer(step, input.value);
      if (!choice.ok) {
        return reject(ctx, session, step.key, [{ field: step.key, message: choice.message }], "choice_invalid");
      }
      draft.answers[step.key] = choice.value;
      break;
    }
    case "contact": {
      const contact = validateContactAnswer(step, input.contact);
      if (!contact.ok) {
        return reject(ctx, session, step.key, contact.errors, "contact_invalid", contact.values);
      }
      draft.contact = contact.contact;
      break;
    }
  }

  events.push({
    type: "answer_accepted",
    stepKey: step.key,
    data: step.type === "single_choice" ? { value: draft.answers[step.key] ?? "" } : { kind: step.type },
  });

  const pruned = pruneToPath(config, draft);
  draft.answers = pruned.answers;
  draft.contact = pruned.contact;
  draft.geo = pruned.geo;

  const target = resolveTarget(step, {
    answers: draft.answers,
    geo: draft.geo ? { state: draft.geo.state, available: draft.geo.available } : undefined,
  });

  if ("disqualify" in target) {
    events.push({ type: "disqualified", stepKey: step.key, data: { reason: target.disqualify } });
    return {
      kind: "ok",
      session: withoutUndefined(
        bump(ctx, session, {
          ...draft,
          status: "disqualified",
          disqualification: { key: target.disqualify, stepKey: step.key },
          consentViewedAt: undefined,
        })
      ),
      events,
    };
  }
  if (!("goto" in target)) return { kind: "stale", session };

  const nextStep = indexSteps(config).get(target.goto);
  events.push({ type: "step_viewed", stepKey: target.goto });
  if (nextStep?.type === "consent") events.push({ type: "consent_viewed", stepKey: target.goto });
  return {
    kind: "ok",
    session: withoutUndefined(
      bump(ctx, session, {
        ...draft,
        status: "active",
        history: [...session.history, session.currentStepKey],
        currentStepKey: target.goto,
        disqualification: undefined,
        consentViewedAt: nextStep?.type === "consent" ? ctx.now.toISOString() : undefined,
      })
    ),
    events,
  };
}

export function canGoBack(session: FunnelSession): boolean {
  if (session.status === "disqualified") return true;
  return session.status === "active" && session.history.length > 0;
}

export function applyBack(ctx: EngineContext, session: FunnelSession, input: BackInput): TransitionResult {
  if (!isCurrent(session, input.stepKey, input.revision)) return { kind: "stale", session };
  if (session.status === "disqualified") {
    return {
      kind: "ok",
      session: withoutUndefined(
        bump(ctx, session, {
          status: "active",
          disqualification: undefined,
          lastRejection: undefined,
        })
      ),
      events: [{ type: "step_back", stepKey: session.currentStepKey }, { type: "step_viewed", stepKey: session.currentStepKey }],
    };
  }
  if (session.status !== "active") return { kind: "stale", session };
  if (session.history.length === 0) return { kind: "ok", session, events: [] };

  const history = session.history.slice(0, -1);
  const previous = session.history[session.history.length - 1]!;
  return {
    kind: "ok",
    session: withoutUndefined(
      bump(ctx, session, {
        history,
        currentStepKey: previous,
        lastRejection: undefined,
        consentViewedAt: undefined,
      })
    ),
    events: [{ type: "step_back", stepKey: session.currentStepKey }, { type: "step_viewed", stepKey: previous }],
  };
}

export type SubmitReadiness =
  | { kind: "ready"; session: FunnelSession; events: FunnelEventDraft[] }
  | { kind: "rejected"; session: FunnelSession; errors: FunnelViewError[]; events: FunnelEventDraft[] }
  | { kind: "stale"; session: FunnelSession };

/**
 * Validates a consent submission without completing the session. Completion is
 * claimed separately, so the adapter runs for exactly one winner.
 */
export function prepareSubmission(
  ctx: EngineContext,
  session: FunnelSession,
  input: ConsentSubmitInput
): SubmitReadiness {
  if (session.status !== "active" || !isCurrent(session, input.stepKey, input.revision)) {
    return { kind: "stale", session };
  }
  const config = ctx.version.config;
  const step = indexSteps(config).get(session.currentStepKey);
  if (!step || step.type !== "consent") return { kind: "stale", session };

  // Defense in depth: the path from the entry step must reach this consent step
  // with every earlier step answered, whatever the cursor says.
  const walk = walkPath(config, session);
  if (walk.frontier !== step.key || walk.terminal !== undefined) return { kind: "stale", session };

  const fail = (message: string, reasonKey: string, field = "consent"): SubmitReadiness => {
    const outcome = reject(ctx, session, step.key, [{ field, message }], reasonKey);
    return outcome.kind === "rejected"
      ? { kind: "rejected", session: outcome.session, errors: outcome.errors, events: [{ type: "submission_failed", stepKey: step.key, data: { reason: reasonKey } }] }
      : { kind: "stale", session };
  };

  if (typeof input.honeypot === "string" && input.honeypot.length > 0) {
    return fail("We could not submit this form. Please try again.", "honeypot");
  }
  if (input.consent.accepted !== true) {
    return fail("Please check the box to continue.", "consent_not_accepted");
  }
  const disclosure = renderDisclosure(config, ctx.brand);
  if (
    input.consent.disclosureVersionKey !== disclosure.versionKey ||
    input.consent.disclosureTextHash !== disclosure.textHash
  ) {
    return fail("The disclosure changed. Please review it and try again.", "disclosure_mismatch");
  }
  const viewedAt = session.consentViewedAt ? Date.parse(session.consentViewedAt) : NaN;
  if (Number.isNaN(viewedAt) || ctx.now.getTime() - viewedAt < MIN_CONSENT_DWELL_MS) {
    return fail("Please review the disclosure and try again.", "too_fast");
  }
  if (!session.contact || !session.geo) return { kind: "stale", session };

  return {
    kind: "ready",
    session,
    events: [{ type: "consent_accepted", stepKey: step.key, data: { disclosure_version: disclosure.versionKey } }],
  };
}

/** Marks a session completed and drops the contact PII it no longer needs. */
export function completeSession(
  ctx: EngineContext,
  session: FunnelSession,
  submission: { adapter: string; reference: string }
): FunnelSession {
  const nowIso = ctx.now.toISOString();
  return withoutUndefined({
    ...bump(ctx, session, {
      status: "completed",
      completedAt: nowIso,
      submission: { ...submission, submittedAt: nowIso },
      lastRejection: undefined,
      contact: undefined,
    }),
  });
}
