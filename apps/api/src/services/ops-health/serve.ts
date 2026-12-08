/**
 * Read path for the cached snapshot. Never computes, never queries Postgres.
 * An expired snapshot is returned as history with every status demoted, and
 * the freshness block carries the last successful and last attempted
 * collection so a reader can tell a stalled collector from a quiet system.
 */

import {
  OPS_HEALTH_SNAPSHOT_SCHEMA,
  OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION,
  demoteExpiredSnapshot,
  freshnessOf,
  type OperationalHealthSnapshot,
  type SnapshotEnvelope,
} from "@sa360/shared";

import { opsHealthCollectionEnabled } from "./collect.js";
import { emptyAttempt, type OpsHealthStore } from "./store.js";

function parseSnapshot(raw: string | null): OperationalHealthSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OperationalHealthSnapshot>;
    if (
      parsed.schema !== OPS_HEALTH_SNAPSHOT_SCHEMA ||
      parsed.schemaVersion !== OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION ||
      typeof parsed.generatedAt !== "string" ||
      typeof parsed.validUntil !== "string" ||
      !Array.isArray(parsed.components)
    ) {
      return null;
    }
    return parsed as OperationalHealthSnapshot;
  } catch {
    return null;
  }
}

export async function readSnapshotEnvelope(input: {
  store: OpsHealthStore;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): Promise<SnapshotEnvelope> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const collectionEnabled = opsHealthCollectionEnabled(env);
  let raw: string | null = null;
  let readable = true;
  let attempt = emptyAttempt();
  try {
    raw = (await input.store.readLatest()).raw;
    attempt = await input.store.readAttempt();
  } catch {
    readable = false;
  }
  const parsed = parseSnapshot(raw);
  const base = {
    collectionEnabled,
    lastSuccessfulCollectionAt: attempt.lastSuccessAt,
    lastAttemptedCollectionAt: attempt.lastAttemptAt,
    lastAttemptOutcome: attempt.lastOutcome,
    lastFailureCode: attempt.lastFailureCode,
    consecutiveFailures: attempt.consecutiveFailures,
  };
  if (!readable) {
    return {
      ok: true,
      schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
      freshness: { ...base, state: "unreadable", ageSeconds: null, validUntil: null, servedAs: "none" },
      snapshot: null,
    };
  }
  const verdict = freshnessOf(parsed, now.getTime());
  if (!parsed || verdict.state === "missing") {
    return {
      ok: true,
      schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
      freshness: { ...base, state: raw && !parsed ? "unreadable" : "missing", ageSeconds: null, validUntil: null, servedAs: "none" },
      snapshot: null,
    };
  }
  if (verdict.state === "expired") {
    return {
      ok: true,
      schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
      freshness: { ...base, state: "expired", ageSeconds: verdict.ageSeconds, validUntil: parsed.validUntil, servedAs: "historical_expired" },
      snapshot: demoteExpiredSnapshot(parsed),
    };
  }
  return {
    ok: true,
    schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
    freshness: { ...base, state: "current", ageSeconds: verdict.ageSeconds, validUntil: parsed.validUntil, servedAs: "current" },
    snapshot: parsed,
  };
}
