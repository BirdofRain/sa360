import { isIP } from "node:net";

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { checkFunnelEngineKey, FUNNEL_KEY_HEADER } from "../lib/funnel-engine-auth.js";
import type { RawQuery } from "../services/funnel-engine/attribution/attribution-capture.js";
import { getSyntheticFunnelRegistry, type FunnelRegistry } from "../services/funnel-engine/config/funnel-registry.js";
import { InMemoryFunnelEventSink, type FunnelEventSink } from "../services/funnel-engine/events/funnel-event-sink.js";
import { isFunnelEngineEnabled, resolveFunnelSubmissionMode } from "../services/funnel-engine/funnel-engine-env.js";
import {
  FunnelEngineService,
  type FunnelCaller,
  type FunnelServiceResult,
} from "../services/funnel-engine/funnel-engine.service.js";
import { SyntheticGeoAvailabilityProvider } from "../services/funnel-engine/geo/synthetic-geo-availability.js";
import { InMemoryFunnelRateLimiter } from "../services/funnel-engine/rate-limit/in-memory-rate-limiter.js";
import { InMemoryFunnelSessionRepository } from "../services/funnel-engine/session/in-memory-funnel-session.repository.js";
import { MockFunnelSubmissionAdapter } from "../services/funnel-engine/submission/mock-funnel-submission-adapter.js";

export const FUNNEL_HOST_HEADER = "x-sa360-funnel-host";
export const FUNNEL_SESSION_HEADER = "x-sa360-funnel-session";

const BODY_LIMIT_BYTES = 16 * 1024;
const START_BODY_LIMIT_BYTES = 64 * 1024;
const MAX_QUERY_ENTRIES = 64;
const MAX_QUERY_VALUE = 1_024;
const MAX_USER_AGENT = 256;

type Env = Readonly<Record<string, string | undefined>>;

export type InternalFunnelRoutesOptions = {
  env?: Env;
  registry?: FunnelRegistry;
  service?: FunnelEngineService;
  events?: FunnelEventSink;
};

const funnelKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const stepKeySchema = z.string().min(1).max(64);
const revisionSchema = z.number().int().min(0).max(1_000_000);

const answerBodySchema = z.object({
  stepKey: stepKeySchema,
  revision: revisionSchema,
  value: z.unknown().optional(),
  contact: z.unknown().optional(),
});

const backBodySchema = z.object({ stepKey: stepKeySchema, revision: revisionSchema });

const submitBodySchema = z.object({
  stepKey: stepKeySchema,
  revision: revisionSchema,
  consent: z.object({
    accepted: z.unknown().optional(),
    disclosureVersionKey: z.unknown().optional(),
    disclosureTextHash: z.unknown().optional(),
  }),
  honeypot: z.unknown().optional(),
});

function clip(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

/**
 * The start body is tolerant on purpose. Tracking input from an ad platform can
 * be arbitrarily malformed, and a visitor must still get the same funnel. Bad
 * parts are dropped here and again by the attribution capture; nothing in it
 * can cause a 4xx.
 */
function coerceQuery(value: unknown): RawQuery {
  const out: RawQuery = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  let count = 0;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_QUERY_ENTRIES) break;
    count += 1;
    if (typeof raw === "string") out[key.slice(0, 128)] = raw.slice(0, MAX_QUERY_VALUE);
    else if (Array.isArray(raw)) {
      out[key.slice(0, 128)] = raw
        .filter((item): item is string => typeof item === "string")
        .slice(0, 8)
        .map((item) => item.slice(0, MAX_QUERY_VALUE));
    }
  }
  return out;
}

function parseStartBody(body: unknown): {
  funnelKey?: string;
  landingPath: string;
  query: RawQuery;
  cookies: { fbc?: string; fbp?: string };
  referrer?: string;
} | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  let funnelKey: string | undefined;
  if (record.funnelKey !== undefined) {
    const parsed = funnelKeySchema.safeParse(record.funnelKey);
    if (!parsed.success) return null;
    funnelKey = parsed.data;
  }
  const cookiesRaw = record.cookies && typeof record.cookies === "object" ? (record.cookies as Record<string, unknown>) : {};
  const fbc = clip(cookiesRaw.fbc, 256);
  const fbp = clip(cookiesRaw.fbp, 256);
  const referrer = clip(record.referrer, 2_048);
  return {
    ...(funnelKey ? { funnelKey } : {}),
    landingPath: clip(record.landingPath, 512) ?? "/",
    query: coerceQuery(record.query),
    cookies: { ...(fbc ? { fbc } : {}), ...(fbp ? { fbp } : {}) },
    ...(referrer ? { referrer } : {}),
  };
}

export function normalizeFunnelHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const host = raw.trim().toLowerCase().replace(/\.$/, "").replace(/:\d{1,5}$/, "");
  return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) ? host : null;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function forwardedIp(request: FastifyRequest): string | undefined {
  const first = firstHeader(request.headers["x-forwarded-for"])?.split(",")[0]?.trim();
  return first && isIP(first) !== 0 ? first : undefined;
}

function send(reply: FastifyReply, result: FunnelServiceResult) {
  if (result.retryAfterSeconds !== undefined) void reply.header("retry-after", String(result.retryAfterSeconds));
  return reply.code(result.status).send(result.body);
}

/**
 * Private funnel engine API (Phase 0 section 7). Every route is gated by the
 * exact-true feature flag (404 when off, before any other check) and a
 * constant-time shared-key check. There is no debug, config, or listing route.
 */
export async function internalFunnelRoutes(app: FastifyInstance, options: InternalFunnelRoutesOptions = {}) {
  const env: Env = options.env ?? process.env;
  const registry = options.registry ?? getSyntheticFunnelRegistry();

  if (isFunnelEngineEnabled(env)) {
    resolveFunnelSubmissionMode(env);
  }

  const service =
    options.service ??
    new FunnelEngineService({
      registry,
      sessions: new InMemoryFunnelSessionRepository(),
      geo: new SyntheticGeoAvailabilityProvider(),
      events: options.events ?? new InMemoryFunnelEventSink(),
      adapter: new MockFunnelSubmissionAdapter({ info: (summary, message) => app.log.info(summary, message) }),
      limiter: new InMemoryFunnelRateLimiter(),
    });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode = typeof error.statusCode === "number" && error.statusCode >= 400 ? error.statusCode : 500;
    if (statusCode >= 500) request.log.error({ errorName: error.name }, "funnel engine request failed");
    return reply
      .code(statusCode >= 500 ? 500 : statusCode === 413 ? 413 : 400)
      .send({ error: statusCode >= 500 ? "internal_error" : statusCode === 413 ? "payload_too_large" : "invalid_request" });
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "not_found" }));

  app.addHook("onRequest", async (request, reply) => {
    if (!isFunnelEngineEnabled(env)) {
      return reply.code(404).send({ error: "not_found" });
    }
    const keyCheck = checkFunnelEngineKey(request.headers[FUNNEL_KEY_HEADER], env);
    if (keyCheck === "unconfigured") return reply.code(503).send({ error: "unavailable" });
    if (keyCheck === "invalid") return reply.code(401).send({ error: "unauthorized" });
    const host = normalizeFunnelHost(firstHeader(request.headers[FUNNEL_HOST_HEADER]));
    if (!host || !registry.resolveHost(host)) return reply.code(404).send({ error: "not_found" });
    return undefined;
  });

  app.addHook("onSend", async (_request, reply, payload) => {
    void reply.header("cache-control", "no-store, private, max-age=0");
    void reply.header("pragma", "no-cache");
    void reply.header("x-content-type-options", "nosniff");
    return payload;
  });

  const callerOf = (request: FastifyRequest): FunnelCaller => {
    const host = normalizeFunnelHost(firstHeader(request.headers[FUNNEL_HOST_HEADER]))!;
    const token = firstHeader(request.headers[FUNNEL_SESSION_HEADER]);
    const ip = forwardedIp(request);
    const userAgent = firstHeader(request.headers["user-agent"])?.slice(0, MAX_USER_AGENT);
    return {
      host,
      ...(token ? { sessionToken: token } : {}),
      ...(ip ? { ip } : {}),
      ...(userAgent ? { userAgent } : {}),
    };
  };

  const invalid = (reply: FastifyReply) => reply.code(400).send({ error: "invalid_request" });
  const routeOptions = { bodyLimit: BODY_LIMIT_BYTES };
  const startRouteOptions = { bodyLimit: START_BODY_LIMIT_BYTES };

  app.post("/sessions", startRouteOptions, async (request, reply) => {
    const body = parseStartBody(request.body === undefined ? {} : request.body);
    if (!body) return invalid(reply);
    return send(reply, await service.start(callerOf(request), body));
  });

  app.get("/sessions/current", async (request, reply) => send(reply, await service.current(callerOf(request))));

  app.post("/sessions/current/answers", routeOptions, async (request, reply) => {
    const parsed = answerBodySchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply);
    return send(reply, await service.answer(callerOf(request), parsed.data));
  });

  app.post("/sessions/current/back", routeOptions, async (request, reply) => {
    const parsed = backBodySchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply);
    return send(reply, await service.back(callerOf(request), parsed.data));
  });

  app.post("/sessions/current/submit", routeOptions, async (request, reply) => {
    const parsed = submitBodySchema.safeParse(request.body);
    if (!parsed.success) return invalid(reply);
    return send(
      reply,
      await service.submit(callerOf(request), {
        stepKey: parsed.data.stepKey,
        revision: parsed.data.revision,
        consent: {
          accepted: parsed.data.consent.accepted,
          disclosureVersionKey: parsed.data.consent.disclosureVersionKey,
          disclosureTextHash: parsed.data.consent.disclosureTextHash,
        },
        honeypot: parsed.data.honeypot,
      })
    );
  });
}
