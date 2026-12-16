import { createHash } from "node:crypto";

import type { CampaignLeadTypeKey } from "@sa360/shared";
import type { FunnelStepView } from "@sa360/shared";

import { captureFunnelAttribution, type RawQuery } from "./attribution/attribution-capture.js";
import type { FunnelRegistry } from "./config/funnel-registry.js";
import type { FunnelBrandConfig, FunnelVersion } from "./config/funnel-config.schema.js";
import { renderDisclosure } from "./engine/consent.js";
import {
  applyAnswer,
  applyBack,
  completeSession,
  createSession,
  observeAttribution,
  prepareSubmission,
  type AnswerInput,
  type BackInput,
  type ConsentSubmitInput,
  type EngineContext,
} from "./engine/step-machine.js";
import { buildFunnelStepView } from "./engine/view-model.js";
import type { FunnelEventSink } from "./events/funnel-event-sink.js";
import type { GeoAvailabilityProvider } from "./geo/geo-availability.types.js";
import type { FunnelRateLimiter } from "./rate-limit/in-memory-rate-limiter.js";
import { isWellFormedSessionToken, hashSessionToken, mintSession } from "./session/session-token.js";
import type { FunnelSessionRepository } from "./session/funnel-session.repository.js";
import { buildFunnelSubmissionPayload } from "./submission/build-funnel-lifecycle-payload.js";
import type { ConsentEvidence, FunnelSubmissionAdapter } from "./submission/funnel-submission-adapter.js";
import type { FunnelEventDraft, FunnelSession } from "./types.js";

export type FunnelCaller = {
  /** Normalized, registry-checked host. */
  host: string;
  sessionToken?: string;
  /** Forwarded client IP, unverified. Used for rate limiting and consent evidence only. */
  ip?: string;
  userAgent?: string;
};

export type FunnelServiceResult = {
  status: number;
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
};

export type StartInput = {
  funnelKey?: string;
  landingPath: string;
  query: RawQuery;
  cookies: { fbc?: string; fbp?: string };
  referrer?: string;
};

export type FunnelEngineServiceDeps = {
  registry: FunnelRegistry;
  sessions: FunnelSessionRepository;
  geo: GeoAvailabilityProvider;
  events: FunnelEventSink;
  adapter: FunnelSubmissionAdapter;
  limiter: FunnelRateLimiter;
  now?: () => Date;
  mint?: typeof mintSession;
  leadTypeKey?: CampaignLeadTypeKey;
};

export const RATE_LIMITS = {
  startPerIp: { limit: 30, windowMs: 60_000 },
  mutatePerSession: { limit: 90, windowMs: 60_000 },
  submitPerSession: { limit: 10, windowMs: 60_000 },
} as const;

const MAX_USER_AGENT_LENGTH = 256;

function hashKey(prefix: string, value: string | undefined): string {
  return `${prefix}:${createHash("sha256").update(value ?? "unknown", "utf8").digest("hex").slice(0, 24)}`;
}

const NOT_FOUND: FunnelServiceResult = { status: 404, body: { error: "not_found" } };
const SESSION_GONE: FunnelServiceResult = { status: 410, body: { error: "session_expired" } };

type Loaded = { session: FunnelSession; version: FunnelVersion; brand: FunnelBrandConfig; ctx: EngineContext };

/**
 * Orchestrates the pure engine over the session store (Phase 0 section 7).
 * Framework-free: no HTTP types, no process environment, and no import of any
 * database, queue, or delivery module.
 */
export class FunnelEngineService {
  private readonly now: () => Date;
  private readonly mint: typeof mintSession;
  private readonly leadTypeKey: CampaignLeadTypeKey;
  /** Sessions with a submission in progress. Other mutations answer 409 until it settles. */
  private readonly submitting = new Set<string>();

  constructor(private readonly deps: FunnelEngineServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.mint = deps.mint ?? mintSession;
    this.leadTypeKey = deps.leadTypeKey ?? "final_expense_web_form";
  }

  async start(caller: FunnelCaller, input: StartInput): Promise<FunnelServiceResult> {
    const resolved = this.resolveStartTarget(caller.host, input.funnelKey);
    if (!resolved) return NOT_FOUND;

    const now = this.now();
    const limited = this.deps.limiter.consume(
      hashKey("start", caller.ip),
      RATE_LIMITS.startPerIp.limit,
      RATE_LIMITS.startPerIp.windowMs,
      now
    );
    if (!limited.allowed) return this.rateLimited(limited.retryAfterSeconds);

    const attribution = captureFunnelAttribution({
      query: input.query,
      landingPath: input.landingPath,
      referrer: input.referrer,
      cookies: input.cookies,
      now,
    });

    const existing = await this.load(caller);
    if (existing && existing.session.funnelKey === resolved.version.funnelKey) {
      if (this.submitting.has(existing.session.sessionId)) return this.busy(existing);
      const observed = observeAttribution(existing.ctx, existing.session, attribution);
      let session = existing.session;
      if (observed.session !== existing.session) {
        const stored = await this.persist(existing.session, observed.session);
        if (!stored) {
          const fresh = await this.load(caller);
          return fresh ? this.ok(200, fresh, { resumed: true }) : SESSION_GONE;
        }
        session = observed.session;
      }
      this.deps.events.emit(session, observed.events, now);
      return this.ok(200, { ...existing, session }, { resumed: true });
    }

    const ctx = this.contextFor(resolved.version, resolved.brand, now);
    const minted = this.mint();
    const created = createSession({
      ctx,
      sessionId: minted.sessionId,
      tokenHash: minted.tokenHash,
      host: caller.host,
      attribution,
    });
    const stored = await this.deps.sessions.create(created.session);
    if (stored === "capacity") return { status: 503, body: { error: "unavailable" } };
    if (stored === "exists") return { status: 503, body: { error: "unavailable" } };
    this.deps.events.emit(created.session, created.events, now);
    return {
      status: 201,
      body: {
        sessionToken: minted.token,
        expiresAt: created.session.expiresAt,
        view: this.view({ session: created.session, version: resolved.version, brand: resolved.brand, ctx }),
      },
    };
  }

  async current(caller: FunnelCaller): Promise<FunnelServiceResult> {
    const loaded = await this.load(caller);
    if (!loaded) return SESSION_GONE;
    return this.ok(200, loaded);
  }

  async answer(caller: FunnelCaller, input: AnswerInput): Promise<FunnelServiceResult> {
    const loaded = await this.load(caller);
    if (!loaded) return SESSION_GONE;
    const limited = this.limitMutation(loaded.session);
    if (limited) return limited;
    if (this.submitting.has(loaded.session.sessionId)) return this.busy(loaded);

    const result = await applyAnswer(loaded.ctx, loaded.session, input);
    if (result.kind === "stale") return this.conflict(loaded);
    if (!(await this.persist(loaded.session, result.session))) return this.conflictFresh(caller);
    this.deps.events.emit(result.session, result.events, loaded.ctx.now);
    const next = { ...loaded, session: result.session };
    if (result.kind === "rejected") {
      return { status: 422, body: { view: this.view(next), errors: result.errors } };
    }
    return this.ok(200, next);
  }

  async back(caller: FunnelCaller, input: BackInput): Promise<FunnelServiceResult> {
    const loaded = await this.load(caller);
    if (!loaded) return SESSION_GONE;
    const limited = this.limitMutation(loaded.session);
    if (limited) return limited;
    if (this.submitting.has(loaded.session.sessionId)) return this.busy(loaded);

    const result = applyBack(loaded.ctx, loaded.session, input);
    if (result.kind === "stale") return this.conflict(loaded);
    if (result.session !== loaded.session) {
      if (!(await this.persist(loaded.session, result.session))) return this.conflictFresh(caller);
      this.deps.events.emit(result.session, result.events, loaded.ctx.now);
    }
    return this.ok(200, { ...loaded, session: result.session });
  }

  async submit(caller: FunnelCaller, input: ConsentSubmitInput): Promise<FunnelServiceResult> {
    const loaded = await this.load(caller);
    if (!loaded) return SESSION_GONE;

    if (loaded.session.status === "completed") return this.ok(200, loaded);

    const limited = this.deps.limiter.consume(
      hashKey("submit", loaded.session.sessionId),
      RATE_LIMITS.submitPerSession.limit,
      RATE_LIMITS.submitPerSession.windowMs,
      loaded.ctx.now
    );
    if (!limited.allowed) return this.rateLimited(limited.retryAfterSeconds);
    if (this.submitting.has(loaded.session.sessionId)) return this.busy(loaded);

    const prepared = prepareSubmission(loaded.ctx, loaded.session, input);
    if (prepared.kind === "stale") return this.conflict(loaded);
    if (prepared.kind === "rejected") {
      if (!(await this.persist(loaded.session, prepared.session))) return this.conflictFresh(caller);
      this.deps.events.emit(prepared.session, prepared.events, loaded.ctx.now);
      return {
        status: 422,
        body: { view: this.view({ ...loaded, session: prepared.session }), errors: prepared.errors },
      };
    }

    const sessionId = loaded.session.sessionId;
    this.submitting.add(sessionId);
    try {
      const evidence = this.consentEvidence(caller, loaded);
      const payload = buildFunnelSubmissionPayload({
        session: loaded.session,
        version: loaded.version,
        brand: loaded.brand,
        leadTypeKey: this.leadTypeKey,
        consent: evidence,
        now: loaded.ctx.now,
      });
      let reference: string;
      try {
        const submitted = await this.deps.adapter.submit({ payload, idempotencyKey: sessionId });
        if (submitted.status === "rejected") throw new Error("adapter_rejected");
        reference = submitted.reference;
      } catch {
        this.deps.events.emit(
          loaded.session,
          [{ type: "submission_failed", stepKey: loaded.session.currentStepKey, data: { reason: "adapter_error" } }],
          loaded.ctx.now
        );
        return { status: 502, body: { error: "submission_unavailable", view: this.view(loaded) } };
      }

      const completed = completeSession(loaded.ctx, loaded.session, { adapter: this.deps.adapter.name, reference });
      if (!(await this.persist(loaded.session, completed))) return this.conflictFresh(caller);
      const events: FunnelEventDraft[] = [
        ...prepared.events,
        { type: "submission_accepted", data: { adapter: this.deps.adapter.name } },
      ];
      this.deps.events.emit(completed, events, loaded.ctx.now);
      return this.ok(200, { ...loaded, session: completed });
    } finally {
      this.submitting.delete(sessionId);
    }
  }

  private resolveStartTarget(
    host: string,
    requestedFunnelKey: string | undefined
  ): { version: FunnelVersion; brand: FunnelBrandConfig } | null {
    const hostMatch = this.deps.registry.resolveHost(host);
    if (!hostMatch) return null;
    const funnelKey = requestedFunnelKey ?? hostMatch.defaultFunnelKey;
    const funnel = this.deps.registry.getFunnel(funnelKey);
    if (!funnel || funnel.definition.brandKey !== hostMatch.brand.brandKey) return null;
    const version = this.deps.registry.latestPublished(funnelKey);
    return version ? { version, brand: funnel.brand } : null;
  }

  private contextFor(version: FunnelVersion, brand: FunnelBrandConfig, now: Date): EngineContext {
    return { version, brand, leadTypeKey: this.leadTypeKey, geo: this.deps.geo, now };
  }

  /** Loads the caller's live session, or null for any missing, malformed, unknown, foreign-host, or expired token. */
  private async load(caller: FunnelCaller): Promise<Loaded | null> {
    if (!isWellFormedSessionToken(caller.sessionToken)) return null;
    const now = this.now();
    const session = await this.deps.sessions.getByTokenHash(hashSessionToken(caller.sessionToken));
    if (!session || session.host !== caller.host) return null;
    if (Date.parse(session.expiresAt) <= now.getTime()) {
      await this.deps.sessions.delete(session.tokenHash);
      this.deps.events.emit(session, [{ type: "session_expired" }], now);
      return null;
    }
    const funnel = this.deps.registry.getFunnel(session.funnelKey);
    const version = this.deps.registry.getVersion(session.funnelKey, session.funnelVersion);
    if (!funnel || !version) return null;
    return { session, version, brand: funnel.brand, ctx: this.contextFor(version, funnel.brand, now) };
  }

  private async persist(previous: FunnelSession, next: FunnelSession): Promise<boolean> {
    return this.deps.sessions.compareAndSet(previous.tokenHash, previous.revision, next);
  }

  private view(loaded: Loaded): FunnelStepView {
    return buildFunnelStepView({ version: loaded.version, brand: loaded.brand, session: loaded.session });
  }

  private ok(status: number, loaded: Loaded, extra: Record<string, unknown> = {}): FunnelServiceResult {
    return { status, body: { ...extra, expiresAt: loaded.session.expiresAt, view: this.view(loaded) } };
  }

  private conflict(loaded: Loaded): FunnelServiceResult {
    return { status: 409, body: { view: this.view(loaded) } };
  }

  private busy(loaded: Loaded): FunnelServiceResult {
    return this.conflict(loaded);
  }

  private async conflictFresh(caller: FunnelCaller): Promise<FunnelServiceResult> {
    const fresh = await this.load(caller);
    return fresh ? this.conflict(fresh) : SESSION_GONE;
  }

  private limitMutation(session: FunnelSession): FunnelServiceResult | null {
    const decision = this.deps.limiter.consume(
      hashKey("mutate", session.sessionId),
      RATE_LIMITS.mutatePerSession.limit,
      RATE_LIMITS.mutatePerSession.windowMs,
      this.now()
    );
    return decision.allowed ? null : this.rateLimited(decision.retryAfterSeconds);
  }

  private rateLimited(retryAfterSeconds: number): FunnelServiceResult {
    return { status: 429, body: { error: "rate_limited" }, retryAfterSeconds };
  }

  private consentEvidence(caller: FunnelCaller, loaded: Loaded): ConsentEvidence {
    const disclosure = renderDisclosure(loaded.version.config, loaded.brand);
    return {
      disclosureVersionKey: disclosure.versionKey,
      disclosureTextHash: disclosure.textHash,
      disclosureText: disclosure.text,
      sellerNames: [...loaded.version.config.consent.sellerNames],
      checkboxState: true,
      submitButtonLabel: disclosure.submitButtonLabel,
      consentedAt: loaded.ctx.now.toISOString(),
      ...(caller.ip ? { ipAddress: caller.ip } : {}),
      ipTrust: "unverified",
      ...(caller.userAgent ? { userAgent: caller.userAgent.slice(0, MAX_USER_AGENT_LENGTH) } : {}),
      pageUrl: `https://${loaded.session.host}/funnel/${loaded.session.funnelKey}`,
      privacyPolicyUrl: loaded.brand.privacyPolicyUrl,
      termsUrl: loaded.brand.termsUrl,
    };
  }
}
