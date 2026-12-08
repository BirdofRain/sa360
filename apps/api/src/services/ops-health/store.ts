/**
 * Valkey persistence for the operational health snapshot.
 *
 * Three keys: the latest completed snapshot, the collection attempt record, and
 * a single-flight lock. The latest snapshot is only ever replaced by a newer
 * one (compare on `generatedAt` inside one atomic script), so a slow or
 * out-of-order collection can never overwrite newer evidence. A failed
 * collection records the failure and leaves the last good snapshot in place.
 */

import { randomUUID } from "node:crypto";

import type { OperationalHealthSnapshot, SnapshotCollectionAttempt } from "@sa360/shared";

export const OPS_HEALTH_KEY_PREFIX = "sa360:ops-health";
export const OPS_HEALTH_LATEST_TTL_SECONDS = 30 * 60;
export const OPS_HEALTH_ATTEMPT_TTL_SECONDS = 7 * 24 * 60 * 60;
export const OPS_HEALTH_LOCK_TTL_MS = 60_000;

export interface OpsHealthStore {
  /** Returns a release token, or null when another collection holds the lock. */
  acquireLock(ttlMs: number): Promise<string | null>;
  releaseLock(token: string): Promise<void>;
  /** Writes only if no newer snapshot is stored. Returns whether it wrote. */
  writeLatestIfNewer(snapshot: OperationalHealthSnapshot, ttlSeconds: number): Promise<boolean>;
  readLatest(): Promise<{ raw: string | null }>;
  recordAttempt(update: Partial<SnapshotCollectionAttempt> & { incrementFailures?: boolean; resetFailures?: boolean }): Promise<void>;
  readAttempt(): Promise<SnapshotCollectionAttempt>;
}

export type ValkeyScripting = {
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  get(key: string): Promise<string | null>;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  hgetall(key: string): Promise<Record<string, string>>;
  hset(key: string, values: Record<string, string | number>): Promise<unknown>;
  hincrby(key: string, field: string, increment: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
};

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end
`;

const WRITE_IF_NEWER_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current then
  local ok, parsed = pcall(cjson.decode, current)
  if ok and type(parsed) == 'table' and type(parsed.generatedAt) == 'string' and parsed.generatedAt >= ARGV[2] then
    return 0
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[3]))
return 1
`;

function toInt(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function text(value: string | undefined): string | null {
  return value !== undefined && value !== "" ? value : null;
}

export function emptyAttempt(): SnapshotCollectionAttempt {
  return {
    lastAttemptAt: null,
    lastOutcome: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailureCode: null,
    consecutiveFailures: 0,
    lastDurationMs: null,
    lastSnapshotId: null,
    lastOverlapSkippedAt: null,
  };
}

export function parseAttempt(raw: Record<string, string> | null | undefined): SnapshotCollectionAttempt {
  if (!raw) return emptyAttempt();
  const outcome = raw.lastOutcome;
  return {
    lastAttemptAt: text(raw.lastAttemptAt),
    lastOutcome: outcome === "success" || outcome === "failed" || outcome === "partial" ? outcome : null,
    lastSuccessAt: text(raw.lastSuccessAt),
    lastFailureAt: text(raw.lastFailureAt),
    lastFailureCode: /^[a-z][a-z0-9_]{0,63}$/.test(raw.lastFailureCode ?? "") ? (raw.lastFailureCode as string) : null,
    consecutiveFailures: toInt(raw.consecutiveFailures) ?? 0,
    lastDurationMs: toInt(raw.lastDurationMs),
    lastSnapshotId: /^hs_[A-Za-z0-9_]{1,80}$/.test(raw.lastSnapshotId ?? "") ? (raw.lastSnapshotId as string) : null,
    lastOverlapSkippedAt: text(raw.lastOverlapSkippedAt),
  };
}

export function createValkeyOpsHealthStore(client: ValkeyScripting, keyPrefix: string = OPS_HEALTH_KEY_PREFIX): OpsHealthStore {
  const latestKey = `${keyPrefix}:latest`;
  const attemptKey = `${keyPrefix}:attempt`;
  const lockKey = `${keyPrefix}:lock`;
  return {
    async acquireLock(ttlMs) {
      const token = randomUUID();
      const result = await client.set(lockKey, token, "PX", ttlMs, "NX");
      return result === "OK" ? token : null;
    },
    async releaseLock(token) {
      await client.eval(RELEASE_SCRIPT, 1, lockKey, token);
    },
    async writeLatestIfNewer(snapshot, ttlSeconds) {
      const result = await client.eval(
        WRITE_IF_NEWER_SCRIPT,
        1,
        latestKey,
        JSON.stringify(snapshot),
        snapshot.generatedAt,
        ttlSeconds
      );
      return result === 1;
    },
    async readLatest() {
      return { raw: await client.get(latestKey) };
    },
    async recordAttempt(update) {
      const { incrementFailures, resetFailures, ...fields } = update;
      const values: Record<string, string | number> = {};
      for (const [field, value] of Object.entries(fields)) {
        if (value !== null && value !== undefined) values[field] = value as string | number;
      }
      if (Object.keys(values).length > 0) await client.hset(attemptKey, values);
      if (resetFailures) await client.hset(attemptKey, { consecutiveFailures: 0 });
      if (incrementFailures) await client.hincrby(attemptKey, "consecutiveFailures", 1);
      await client.expire(attemptKey, OPS_HEALTH_ATTEMPT_TTL_SECONDS);
    },
    async readAttempt() {
      return parseAttempt(await client.hgetall(attemptKey));
    },
  };
}
