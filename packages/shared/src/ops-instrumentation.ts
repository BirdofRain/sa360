/**
 * Worker and drain instrumentation contract (O01).
 *
 * The worker writes small, sanitized evidence records to Valkey. The API-side
 * snapshot collector reads them. Records carry timestamps, enumerated outcomes
 * and aggregate counters only: never lead data, provider text, URLs, headers,
 * credentials, or error bodies.
 *
 * A completed drain means the drain request ran. It is not proof that any lead
 * reached a customer. Every record states that explicitly.
 */

export const OPS_WORKER_INSTRUMENTATION_FLAG = "SA360_OPS_WORKER_INSTRUMENTATION_ENABLED";

export const OPS_SCHEMA_VERSION = 1 as const;

export const OPS_WORKER_HEARTBEAT_KEY = "sa360:ops:worker:heartbeat";
export const OPS_WORKER_HEARTBEAT_INTERVAL_MS = 30_000;
/** A heartbeat older than this many intervals is stale. */
export const OPS_WORKER_HEARTBEAT_STALE_INTERVALS = 3;
export const OPS_RECORD_TTL_SECONDS = 7 * 24 * 60 * 60;
export const OPS_DRAIN_BUCKET_TTL_SECONDS = 48 * 60 * 60;

export const OPS_DRAIN_IDS = ["ghl_association", "company_sheets"] as const;
export type OpsDrainId = (typeof OPS_DRAIN_IDS)[number];

export const OPS_DRAIN_OUTCOMES = [
  "ok",
  "skipped_disabled",
  "skipped_credential_missing",
  "http_error",
  "timeout",
  "network_error",
  "malformed_response",
] as const;
export type OpsDrainOutcome = (typeof OPS_DRAIN_OUTCOMES)[number];

export const OPS_DRAIN_SUCCESS_OUTCOMES: readonly OpsDrainOutcome[] = ["ok"];
export const OPS_DRAIN_FAILURE_OUTCOMES: readonly OpsDrainOutcome[] = [
  "http_error",
  "timeout",
  "network_error",
  "malformed_response",
];

export function opsDrainStateKey(drain: OpsDrainId): string {
  return `sa360:ops:drain:${drain}:state`;
}

export function opsDrainBucketKey(drain: OpsDrainId, at: Date): string {
  const iso = at.toISOString();
  return `sa360:ops:drain:${drain}:hour:${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}`;
}

/** Hourly bucket keys for the trailing window, newest first, the current partial hour included. */
export function opsDrainBucketKeys(drain: OpsDrainId, now: Date, hours: number): string[] {
  const keys: string[] = [];
  for (let offset = 0; offset < hours; offset += 1) {
    keys.push(opsDrainBucketKey(drain, new Date(now.getTime() - offset * 3_600_000)));
  }
  return keys;
}

/** The exact string "true" only. Unset, empty, "1", "yes" and "TRUE" leave instrumentation off. */
export function opsWorkerInstrumentationEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[OPS_WORKER_INSTRUMENTATION_FLAG] === "true";
}

export const BUILD_COMMIT_ENV_KEYS = [
  "SA360_BUILD_COMMIT_SHA",
  "COMMIT_HASH",
  "COMMIT_SHA",
  "GIT_COMMIT",
  "SOURCE_VERSION",
  "DO_APP_COMMIT_HASH",
] as const;

const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/i;

/** A commit identifier or null. Anything that is not a plain hex digest is dropped. */
export function resolveBuildCommit(env: NodeJS.ProcessEnv): string | null {
  for (const key of BUILD_COMMIT_ENV_KEYS) {
    const raw = env[key]?.trim().replace(/^sha:/i, "");
    if (raw && COMMIT_PATTERN.test(raw)) return raw.toLowerCase();
  }
  return null;
}

export type WorkerHeartbeatRecord = {
  schemaVersion: typeof OPS_SCHEMA_VERSION;
  instanceId: string;
  commit: string | null;
  startedAt: string;
  lastBeatAt: string;
  intervalMs: number;
};

export type DrainStateRecord = {
  schemaVersion: typeof OPS_SCHEMA_VERSION;
  drain: OpsDrainId;
  /** Always "drain_execution_only": a drain is not customer delivery success. */
  semantics: "drain_execution_only";
  lastAttemptStartedAt: string | null;
  lastAttemptCompletedAt: string | null;
  lastOutcome: OpsDrainOutcome | null;
  lastSuccessAt: string | null;
  lastDurationMs: number | null;
  lastHttpStatus: number | null;
  inFlightSince: string | null;
  consecutiveFailures: number;
  stalledJobs: number;
  lastProcessed: number | null;
  lastExecuted: number | null;
  lastDeferred: number | null;
  lastDelivered: number | null;
  lastSettled: number | null;
  lastUncertain: number | null;
  lastStopReason: string | null;
};

export type DrainBucketRecord = {
  attempts: number;
  ok: number;
  failed: number;
  skipped: number;
  processed: number;
  executed: number;
  deferred: number;
  delivered: number;
  settled: number;
  uncertain: number;
  durationMsTotal: number;
};

export const OPS_DRAIN_BUCKET_FIELDS = [
  "attempts",
  "ok",
  "failed",
  "skipped",
  "processed",
  "executed",
  "deferred",
  "delivered",
  "settled",
  "uncertain",
  "durationMsTotal",
] as const satisfies readonly (keyof DrainBucketRecord)[];

const MAX_COUNTER = 1_000_000_000;

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function counterOrNull(value: unknown): number | null {
  const raw = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= MAX_COUNTER ? raw : null;
}

function wordOrNull(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null;
}

/** Parse a heartbeat hash from Valkey. Anything malformed is treated as missing. */
export function parseWorkerHeartbeat(raw: Record<string, string> | null | undefined): WorkerHeartbeatRecord | null {
  if (!raw) return null;
  const lastBeatAt = isoOrNull(raw.lastBeatAt);
  const startedAt = isoOrNull(raw.startedAt);
  const intervalMs = counterOrNull(raw.intervalMs);
  const instanceId = typeof raw.instanceId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw.instanceId) ? raw.instanceId : null;
  if (!lastBeatAt || !startedAt || !intervalMs || !instanceId) return null;
  const commit = typeof raw.commit === "string" && COMMIT_PATTERN.test(raw.commit) ? raw.commit.toLowerCase() : null;
  return { schemaVersion: OPS_SCHEMA_VERSION, instanceId, commit, startedAt, lastBeatAt, intervalMs };
}

/** Parse a drain state hash from Valkey. Only enumerated or numeric values survive. */
export function parseDrainState(drain: OpsDrainId, raw: Record<string, string> | null | undefined): DrainStateRecord | null {
  if (!raw || Object.keys(raw).length === 0) return null;
  const outcome = wordOrNull(raw.lastOutcome);
  return {
    schemaVersion: OPS_SCHEMA_VERSION,
    drain,
    semantics: "drain_execution_only",
    lastAttemptStartedAt: isoOrNull(raw.lastAttemptStartedAt),
    lastAttemptCompletedAt: isoOrNull(raw.lastAttemptCompletedAt),
    lastOutcome: outcome && (OPS_DRAIN_OUTCOMES as readonly string[]).includes(outcome) ? (outcome as OpsDrainOutcome) : null,
    lastSuccessAt: isoOrNull(raw.lastSuccessAt),
    lastDurationMs: counterOrNull(raw.lastDurationMs),
    lastHttpStatus: counterOrNull(raw.lastHttpStatus),
    inFlightSince: isoOrNull(raw.inFlightSince),
    consecutiveFailures: counterOrNull(raw.consecutiveFailures) ?? 0,
    stalledJobs: counterOrNull(raw.stalledJobs) ?? 0,
    lastProcessed: counterOrNull(raw.lastProcessed),
    lastExecuted: counterOrNull(raw.lastExecuted),
    lastDeferred: counterOrNull(raw.lastDeferred),
    lastDelivered: counterOrNull(raw.lastDelivered),
    lastSettled: counterOrNull(raw.lastSettled),
    lastUncertain: counterOrNull(raw.lastUncertain),
    lastStopReason: wordOrNull(raw.lastStopReason),
  };
}

export function parseDrainBucket(raw: Record<string, string> | null | undefined): DrainBucketRecord | null {
  if (!raw || Object.keys(raw).length === 0) return null;
  const out = {} as DrainBucketRecord;
  for (const field of OPS_DRAIN_BUCKET_FIELDS) out[field] = counterOrNull(raw[field]) ?? 0;
  return out;
}

export function sumDrainBuckets(buckets: Array<DrainBucketRecord | null>): { record: DrainBucketRecord; bucketsPresent: number } {
  const record = {} as DrainBucketRecord;
  for (const field of OPS_DRAIN_BUCKET_FIELDS) record[field] = 0;
  let bucketsPresent = 0;
  for (const bucket of buckets) {
    if (!bucket) continue;
    bucketsPresent += 1;
    for (const field of OPS_DRAIN_BUCKET_FIELDS) record[field] += bucket[field];
  }
  return { record, bucketsPresent };
}

export type HeartbeatEvidence = {
  state: "fresh" | "stale" | "missing";
  ageMs: number | null;
  lastBeatAt: string | null;
};

export function classifyWorkerHeartbeat(record: WorkerHeartbeatRecord | null, nowMs: number): HeartbeatEvidence {
  if (!record) return { state: "missing", ageMs: null, lastBeatAt: null };
  const ageMs = Math.max(0, nowMs - Date.parse(record.lastBeatAt));
  const limit = record.intervalMs * OPS_WORKER_HEARTBEAT_STALE_INTERVALS;
  return { state: ageMs <= limit ? "fresh" : "stale", ageMs, lastBeatAt: record.lastBeatAt };
}

/**
 * Liveness of one drain. Idle and stalled are different: a drain that ran and
 * found nothing is healthy and idle; a drain that has not run for several
 * cadences is stalled. Neither says anything about customer delivery.
 */
export type DrainLiveness =
  | "not_applicable"
  | "never_observed"
  | "healthy_active"
  | "healthy_idle"
  | "skipped"
  | "failing"
  | "stalled"
  | "stuck_in_flight";

export const OPS_DRAIN_STALL_CADENCES = 3;

export function classifyDrainLiveness(input: {
  state: DrainStateRecord | null;
  nowMs: number;
  cadenceMs: number;
  expectedEnabled: boolean | null;
  hangThresholdMs: number;
}): { liveness: DrainLiveness; lastCompletedAgeMs: number | null; inFlightAgeMs: number | null } {
  const { state, nowMs, cadenceMs, expectedEnabled, hangThresholdMs } = input;
  const completedAge = state?.lastAttemptCompletedAt ? Math.max(0, nowMs - Date.parse(state.lastAttemptCompletedAt)) : null;
  const inFlightAge = state?.inFlightSince ? Math.max(0, nowMs - Date.parse(state.inFlightSince)) : null;
  const done = (liveness: DrainLiveness) => ({ liveness, lastCompletedAgeMs: completedAge, inFlightAgeMs: inFlightAge });

  if (expectedEnabled === false) return done("not_applicable");
  if (!state || (!state.lastAttemptCompletedAt && !state.inFlightSince)) return done("never_observed");
  if (inFlightAge !== null && inFlightAge > hangThresholdMs) return done("stuck_in_flight");
  const stalled = completedAge === null || completedAge > cadenceMs * OPS_DRAIN_STALL_CADENCES;
  if (stalled && inFlightAge === null) return done("stalled");
  if (state.lastOutcome && OPS_DRAIN_FAILURE_OUTCOMES.includes(state.lastOutcome)) return done("failing");
  if (state.lastOutcome === "skipped_disabled" || state.lastOutcome === "skipped_credential_missing") return done("skipped");
  if (state.lastOutcome === "ok") {
    const worked = (state.lastProcessed ?? 0) > 0 || (state.lastExecuted ?? 0) > 0 || (state.lastDelivered ?? 0) > 0;
    return done(worked ? "healthy_active" : "healthy_idle");
  }
  return done("never_observed");
}

/** Aggregate counters read from a drain response body. Unknown or malformed fields are dropped. */
export type DrainResponseCounters = {
  processed: number | null;
  executed: number | null;
  deferred: number | null;
  delivered: number | null;
  settled: number | null;
  uncertain: number | null;
  stopReason: string | null;
};

export function extractDrainCounters(body: string): DrainResponseCounters | null {
  if (!body) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  return {
    processed: counterOrNull(source.processed),
    executed: counterOrNull(source.executed),
    deferred: counterOrNull(source.deferred),
    delivered: counterOrNull(source.delivered),
    settled: counterOrNull(source.settled),
    uncertain: counterOrNull(source.uncertain),
    stopReason: wordOrNull(source.stopReason),
  };
}
