/**
 * One snapshot collection: single-flight, bounded, and incapable of replacing
 * newer evidence with older evidence.
 *
 * Success writes the snapshot only if no newer one is stored. Failure records
 * the failure code and leaves the last good snapshot in place; the read path
 * demotes that snapshot to history once it passes `validUntil`. A second
 * overlapping collection is skipped, not queued.
 */

import { OPS_HEALTH_SNAPSHOT_FLAG, type OperationalHealthSnapshot } from "@sa360/shared";

import { withDeadline } from "../delivery-diagnostics/read-only.js";
import { OPS_HEALTH_BUILD_BUDGET_MS } from "./build-snapshot.js";
import { OPS_HEALTH_LATEST_TTL_SECONDS, OPS_HEALTH_LOCK_TTL_MS, type OpsHealthStore } from "./store.js";

export type CollectOutcome =
  | { outcome: "disabled" }
  | { outcome: "skipped_overlap" }
  | { outcome: "success"; snapshotId: string; partial: boolean; wrote: boolean; durationMs: number; collectorsFailed: string[] }
  | { outcome: "failed"; code: string; durationMs: number };

export type CollectDeps = {
  store: OpsHealthStore;
  build: (input: { now: Date; startedAtMs: number }) => Promise<OperationalHealthSnapshot>;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  budgetMs?: number;
};

export function opsHealthCollectionEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[OPS_HEALTH_SNAPSHOT_FLAG] === "true";
}

function failureCode(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message.endsWith("_timeout")) return "build_timeout";
  if (message.startsWith("snapshot_redaction_blocked")) return "redaction_blocked";
  if (message === "snapshot_too_large") return "snapshot_too_large";
  return "build_failed";
}

export async function collectOperationalHealthSnapshot(deps: CollectDeps): Promise<CollectOutcome> {
  const env = deps.env ?? process.env;
  if (!opsHealthCollectionEnabled(env)) return { outcome: "disabled" };
  const now = deps.now ?? (() => new Date());

  const token = await deps.store.acquireLock(OPS_HEALTH_LOCK_TTL_MS);
  if (!token) {
    await deps.store.recordAttempt({ lastOverlapSkippedAt: now().toISOString() }).catch(() => undefined);
    return { outcome: "skipped_overlap" };
  }
  const startedAtMs = Date.now();
  const attemptAt = now();
  try {
    let snapshot: OperationalHealthSnapshot;
    try {
      snapshot = await withDeadline(
        deps.build({ now: attemptAt, startedAtMs }),
        deps.budgetMs ?? OPS_HEALTH_BUILD_BUDGET_MS,
        "snapshot_build"
      );
    } catch (err) {
      const code = failureCode(err);
      const durationMs = Date.now() - startedAtMs;
      await deps.store.recordAttempt({
        lastAttemptAt: attemptAt.toISOString(),
        lastOutcome: "failed",
        lastFailureAt: now().toISOString(),
        lastFailureCode: code,
        lastDurationMs: durationMs,
        incrementFailures: true,
      });
      return { outcome: "failed", code, durationMs };
    }
    const durationMs = Date.now() - startedAtMs;
    const wrote = await deps.store.writeLatestIfNewer(snapshot, OPS_HEALTH_LATEST_TTL_SECONDS);
    await deps.store.recordAttempt({
      lastAttemptAt: attemptAt.toISOString(),
      lastOutcome: snapshot.partial ? "partial" : "success",
      ...(snapshot.partial ? {} : { lastSuccessAt: now().toISOString() }),
      lastDurationMs: durationMs,
      lastSnapshotId: snapshot.snapshotId,
      ...(snapshot.partial ? { incrementFailures: true } : { resetFailures: true }),
    });
    return {
      outcome: "success",
      snapshotId: snapshot.snapshotId,
      partial: snapshot.partial,
      wrote,
      durationMs,
      collectorsFailed: snapshot.generator.collectorsFailed,
    };
  } finally {
    await deps.store.releaseLock(token).catch(() => undefined);
  }
}
