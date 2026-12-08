import { randomUUID } from "node:crypto";

import {
  OPS_DRAIN_BUCKET_TTL_SECONDS,
  OPS_DRAIN_FAILURE_OUTCOMES,
  OPS_RECORD_TTL_SECONDS,
  OPS_SCHEMA_VERSION,
  OPS_WORKER_HEARTBEAT_INTERVAL_MS,
  OPS_WORKER_HEARTBEAT_KEY,
  opsDrainBucketKey,
  opsDrainStateKey,
  opsWorkerInstrumentationEnabled,
  resolveBuildCommit,
  type DrainResponseCounters,
  type OpsDrainId,
  type OpsDrainOutcome,
} from "@sa360/shared";

/** The few Valkey commands the recorder needs. ioredis satisfies this structurally. */
export interface OpsKeyValueStore {
  hset(key: string, values: Record<string, string | number>): Promise<unknown>;
  hincrby(key: string, field: string, increment: number): Promise<unknown>;
  hdel(key: string, ...fields: string[]): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export type OpsRecorderLogger = {
  warn(message: string, fields?: Record<string, unknown>): void;
};

export type DrainAttemptResult = {
  outcome: OpsDrainOutcome;
  durationMs: number | null;
  httpStatus?: number | null;
  counters?: DrainResponseCounters | null;
};

export interface OpsRecorder {
  readonly enabled: boolean;
  drainStarted(drain: OpsDrainId): void;
  drainFinished(drain: OpsDrainId, result: DrainAttemptResult): void;
  jobStalled(drain: OpsDrainId): void;
  startHeartbeat(): void;
  stopHeartbeat(): void;
  /** Resolves when every write issued so far has settled. For tests and shutdown. */
  flush(): Promise<void>;
}

export type OpsRecorderOptions = {
  store: OpsKeyValueStore;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  instanceId?: string;
  logger?: OpsRecorderLogger;
  heartbeatIntervalMs?: number;
  setIntervalImpl?: typeof setInterval;
  clearIntervalImpl?: typeof clearInterval;
};

const MAX_PENDING_WRITES = 200;

const NOOP_RECORDER: OpsRecorder = {
  enabled: false,
  drainStarted() {},
  drainFinished() {},
  jobStalled() {},
  startHeartbeat() {},
  stopHeartbeat() {},
  async flush() {},
};

export function noopOpsRecorder(): OpsRecorder {
  return NOOP_RECORDER;
}

/**
 * Evidence writer. Every write is fire-and-forget on the shared connection, so
 * the drain path is never delayed, never retried, and never throws because of
 * instrumentation. Writes run strictly in call order through one chain, so a
 * start is always recorded before its finish. Reads the flag at call time; off means no
 * command is ever issued.
 */
export function createOpsRecorder(options: OpsRecorderOptions): OpsRecorder {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const store = options.store;
  const instanceId = options.instanceId ?? randomUUID();
  const intervalMs = options.heartbeatIntervalMs ?? OPS_WORKER_HEARTBEAT_INTERVAL_MS;
  const startedAt = now().toISOString();
  const pending = new Set<Promise<unknown>>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let writeFailures = 0;

  const enabled = () => opsWorkerInstrumentationEnabled(env);

  let tail: Promise<unknown> = Promise.resolve();
  const track = (work: () => Promise<unknown>) => {
    if (pending.size >= MAX_PENDING_WRITES) {
      writeFailures += 1;
      return;
    }
    const next = tail.then(work).then(
      () => undefined,
      () => {
        writeFailures += 1;
        if (writeFailures === 1 || writeFailures % 20 === 0) {
          options.logger?.warn("ops_instrumentation.write_failed", { failures: writeFailures });
        }
      }
    );
    tail = next;
    pending.add(next);
    void next.finally(() => pending.delete(next));
  };

  const beat = () => {
    if (!enabled()) return;
    track(async () => {
      await store.hset(OPS_WORKER_HEARTBEAT_KEY, {
        schemaVersion: OPS_SCHEMA_VERSION,
        instanceId,
        commit: resolveBuildCommit(env) ?? "",
        startedAt,
        lastBeatAt: now().toISOString(),
        intervalMs,
      });
      await store.expire(OPS_WORKER_HEARTBEAT_KEY, OPS_RECORD_TTL_SECONDS);
    });
  };

  return {
    get enabled() {
      return enabled();
    },
    drainStarted(drain) {
      if (!enabled()) return;
      const key = opsDrainStateKey(drain);
      const at = now().toISOString();
      track(async () => {
        await store.hset(key, { schemaVersion: OPS_SCHEMA_VERSION, lastAttemptStartedAt: at, inFlightSince: at });
        await store.expire(key, OPS_RECORD_TTL_SECONDS);
      });
    },
    drainFinished(drain, result) {
      if (!enabled()) return;
      const key = opsDrainStateKey(drain);
      const at = now();
      const failed = OPS_DRAIN_FAILURE_OUTCOMES.includes(result.outcome);
      const skipped = result.outcome === "skipped_disabled" || result.outcome === "skipped_credential_missing";
      const counters = result.counters ?? null;
      const fields: Record<string, string | number> = {
        lastAttemptCompletedAt: at.toISOString(),
        lastOutcome: result.outcome,
      };
      if (result.outcome === "ok") fields.lastSuccessAt = at.toISOString();
      const attemptValues: Array<[string, number | string | null]> = [
        ["lastDurationMs", result.durationMs === null ? null : Math.max(0, Math.round(result.durationMs))],
        ["lastHttpStatus", typeof result.httpStatus === "number" ? result.httpStatus : null],
        ["lastProcessed", counters?.processed ?? null],
        ["lastExecuted", counters?.executed ?? null],
        ["lastDeferred", counters?.deferred ?? null],
        ["lastDelivered", counters?.delivered ?? null],
        ["lastSettled", counters?.settled ?? null],
        ["lastUncertain", counters?.uncertain ?? null],
        ["lastStopReason", counters?.stopReason ?? null],
      ];
      const stale: string[] = ["inFlightSince"];
      for (const [field, value] of attemptValues) {
        if (value === null) stale.push(field);
        else fields[field] = value;
      }
      const bucket = opsDrainBucketKey(drain, at);
      track(async () => {
        await store.hset(key, fields);
        await store.hdel(key, ...stale);
        if (failed) await store.hincrby(key, "consecutiveFailures", 1);
        else if (!skipped) await store.hset(key, { consecutiveFailures: 0 });
        await store.expire(key, OPS_RECORD_TTL_SECONDS);
        await store.hincrby(bucket, "attempts", 1);
        await store.hincrby(bucket, failed ? "failed" : skipped ? "skipped" : "ok", 1);
        if (result.durationMs !== null) await store.hincrby(bucket, "durationMsTotal", Math.max(0, Math.round(result.durationMs)));
        if (counters && result.outcome === "ok") {
          for (const [field, value] of [
            ["processed", counters.processed],
            ["executed", counters.executed],
            ["deferred", counters.deferred],
            ["delivered", counters.delivered],
            ["settled", counters.settled],
            ["uncertain", counters.uncertain],
          ] as const) {
            if (value !== null && value > 0) await store.hincrby(bucket, field, value);
          }
        }
        await store.expire(bucket, OPS_DRAIN_BUCKET_TTL_SECONDS);
      });
    },
    jobStalled(drain) {
      if (!enabled()) return;
      const key = opsDrainStateKey(drain);
      track(async () => {
        await store.hincrby(key, "stalledJobs", 1);
        await store.expire(key, OPS_RECORD_TTL_SECONDS);
      });
    },
    startHeartbeat() {
      if (!enabled() || timer) return;
      beat();
      const schedule = options.setIntervalImpl ?? setInterval;
      timer = schedule(beat, intervalMs);
      (timer as { unref?: () => void }).unref?.();
    },
    stopHeartbeat() {
      if (!timer) return;
      (options.clearIntervalImpl ?? clearInterval)(timer);
      timer = undefined;
    },
    async flush() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

let shared: OpsRecorder | undefined;

/**
 * Process-wide recorder. With the flag off it returns a no-op and never loads
 * the Valkey connection module, so unit tests and a default-off deploy touch
 * nothing.
 */
export async function getOpsRecorder(env: NodeJS.ProcessEnv = process.env): Promise<OpsRecorder> {
  if (!opsWorkerInstrumentationEnabled(env)) return NOOP_RECORDER;
  if (shared) return shared;
  const [{ redis }, { logger }] = await Promise.all([import("./redis.js"), import("./logger.js")]);
  shared = createOpsRecorder({ store: redis as unknown as OpsKeyValueStore, env, logger });
  return shared;
}

export function resetOpsRecorderForTests(): void {
  shared = undefined;
}
