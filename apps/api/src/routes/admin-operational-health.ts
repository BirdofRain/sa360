import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";

import { OPS_HEALTH_COLLECT_PATH, OPS_HEALTH_SNAPSHOT_PATH } from "@sa360/shared";

import { verifyAdminApiKey } from "../lib/admin-auth.js";
import {
  DIAGNOSTICS_SCOPED_MAX_CONCURRENT,
  DIAGNOSTICS_SCOPED_READ_LIMIT,
  authorizeDiagnosticsRequest,
} from "../lib/diagnostics-auth.js";
import { prisma } from "../lib/db.js";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";
import { bullQueueReader, type QueueReader } from "../services/delivery-diagnostics/infra-health.js";
import {
  DIAGNOSTICS_MAX_CONCURRENT,
  DIAGNOSTICS_RATE_LIMIT,
  createConcurrencyGate,
  createFixedWindowRateLimiter,
  type ConcurrencyGate,
  type RateLimiter,
} from "../services/delivery-diagnostics/limits.js";
import { buildOperationalHealthSnapshot } from "../services/ops-health/build-snapshot.js";
import { collectOperationalHealthSnapshot, opsHealthCollectionEnabled } from "../services/ops-health/collect.js";
import { readSnapshotEnvelope } from "../services/ops-health/serve.js";
import { createValkeyOpsHealthStore, type OpsHealthStore, type ValkeyScripting } from "../services/ops-health/store.js";

export type AdminOperationalHealthRouteOptions = {
  db?: PrismaClient;
  redis?: Pick<Redis, "ping" | "hgetall">;
  store?: OpsHealthStore;
  readQueue?: QueueReader;
  env?: NodeJS.ProcessEnv;
  limiter?: RateLimiter;
  gate?: ConcurrencyGate;
  scopedLimiter?: RateLimiter;
  scopedGate?: ConcurrencyGate;
  failedAttempts?: RateLimiter;
  build?: typeof buildOperationalHealthSnapshot;
  now?: () => Date;
};

/**
 * Operational health snapshot.
 *
 * GET serves only what a collection already cached. It never queries Postgres,
 * never builds, and is the only route here the scoped diagnostics credential
 * may call. POST collects, requires the administrator key, and does nothing
 * unless SA360_OPS_HEALTH_SNAPSHOT_ENABLED is exactly "true".
 */
export async function adminOperationalHealthRoutes(app: FastifyInstance, opts: AdminOperationalHealthRouteOptions = {}) {
  const db = opts.db ?? prisma;
  const redisClient = opts.redis ?? redis;
  const env = opts.env ?? process.env;
  const store = opts.store ?? createValkeyOpsHealthStore(redis as unknown as ValkeyScripting);
  const readQueue = opts.readQueue ?? bullQueueReader(redis);
  const limiter = opts.limiter ?? createFixedWindowRateLimiter(DIAGNOSTICS_RATE_LIMIT);
  const gate = opts.gate ?? createConcurrencyGate(DIAGNOSTICS_MAX_CONCURRENT);
  const scopedLimiter = opts.scopedLimiter ?? createFixedWindowRateLimiter(DIAGNOSTICS_SCOPED_READ_LIMIT);
  const scopedGate = opts.scopedGate ?? createConcurrencyGate(DIAGNOSTICS_SCOPED_MAX_CONCURRENT);
  const build = opts.build ?? buildOperationalHealthSnapshot;
  const now = opts.now ?? (() => new Date());
  const prefix = "/operational-health";

  app.get(`${prefix}/snapshot`, async (request, reply) => {
    const startedAt = Date.now();
    const principal = await authorizeDiagnosticsRequest(request, reply, "operational_health_snapshot", {
      env,
      failedAttempts: opts.failedAttempts,
    });
    if (!principal) {
      logger.warn("ops_health.auth_denied", { status: reply.statusCode, requestId: request.id, ip: request.ip });
      return;
    }
    const scoped = principal.kind === "diagnostics_read";
    const taken = scoped ? scopedLimiter.take("diagnostics_read") : limiter.take(request.ip);
    if (!taken.allowed) {
      return reply.code(429).header("retry-after", String(taken.retryAfterSeconds)).send({ ok: false, error: "rate_limited" });
    }
    const release = (scoped ? scopedGate : gate).tryEnter();
    if (!release) return reply.code(429).header("retry-after", "5").send({ ok: false, error: "diagnostics_busy" });
    try {
      const envelope = await readSnapshotEnvelope({ store, env, now: now() });
      logger.info("ops_health.snapshot_read", {
        principal: principal.kind,
        state: envelope.freshness.state,
        requestId: request.id,
        durationMs: Date.now() - startedAt,
      });
      return reply.header("cache-control", "no-store").send(envelope);
    } catch {
      return reply.code(500).send({ ok: false, error: "snapshot_read_failed" });
    } finally {
      release();
    }
  });

  app.post(`${prefix}/internal/collect`, async (request, reply) => {
    if (!(await verifyAdminApiKey(request, reply))) return;
    if (!opsHealthCollectionEnabled(env)) return reply.send({ ok: true, outcome: "disabled" });
    try {
      const result = await collectOperationalHealthSnapshot({
        store,
        env,
        now,
        build: ({ now: at, startedAtMs }) =>
          build({ db, redis: redisClient as never, readQueue, env, now: at, startedAtMs }),
      });
      logger.info("ops_health.collect", { ...result, requestId: request.id });
      return reply.send({ ok: true, ...result });
    } catch {
      logger.error("ops_health.collect_failed", { requestId: request.id });
      return reply.code(500).send({ ok: false, error: "collect_failed" });
    }
  });
}

export const OPS_HEALTH_ROUTE_PATHS = { snapshot: OPS_HEALTH_SNAPSHOT_PATH, collect: OPS_HEALTH_COLLECT_PATH } as const;
