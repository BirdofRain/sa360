import { Queue } from "bullmq";
import {
  OPS_HEALTH_SNAPSHOT_INTERVAL_FLAG,
  OPS_HEALTH_SNAPSHOT_JOB,
  OPS_HEALTH_SNAPSHOT_JOB_ID,
  OPS_HEALTH_SNAPSHOT_QUEUE,
} from "@sa360/shared";

import { opsHealthSnapshotEnabled } from "../processors/ops-health-snapshot.processor.js";
import { logger } from "./logger.js";
import { redis } from "./redis.js";

export const OPS_HEALTH_DEFAULT_INTERVAL_SECONDS = 300;

export function opsHealthSnapshotIntervalMs(raw: string | undefined): number {
  const fallback = OPS_HEALTH_DEFAULT_INTERVAL_SECONDS * 1000;
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  const seconds = Math.trunc(parsed);
  if (seconds < 60 || seconds > 3600) return fallback;
  return seconds * 1000;
}

/**
 * One repeatable collection trigger. Flag off removes it and calls nothing.
 * Restarting a worker updates the same job id rather than adding another.
 */
export async function syncOpsHealthSnapshotScheduleOnWorkerStart(
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const enabled = opsHealthSnapshotEnabled(env);
  const every = opsHealthSnapshotIntervalMs(env[OPS_HEALTH_SNAPSHOT_INTERVAL_FLAG]);
  const queue = new Queue(OPS_HEALTH_SNAPSHOT_QUEUE, { connection: redis });
  try {
    const discover = () =>
      queue.getRepeatableJobs().then((jobs) => jobs.filter((job) => job.name === OPS_HEALTH_SNAPSHOT_JOB));
    const existing = await discover();
    if (!enabled) {
      for (const job of existing) await queue.removeRepeatableByKey(job.key);
      logger.info("ops_health_snapshot.schedule", { enabled: false, action: existing.length > 0 ? "removed" : "noop" });
      return;
    }
    for (const job of existing) {
      const currentEvery = job.every == null ? null : Number(job.every);
      if (currentEvery !== every || job.id !== OPS_HEALTH_SNAPSHOT_JOB_ID) {
        await queue.removeRepeatableByKey(job.key);
      }
    }
    const remaining = await discover();
    if (remaining.length === 0) {
      await queue.add(
        OPS_HEALTH_SNAPSHOT_JOB,
        {},
        {
          repeat: { every },
          jobId: OPS_HEALTH_SNAPSHOT_JOB_ID,
          removeOnComplete: 20,
          removeOnFail: 40,
          attempts: 1,
        }
      );
    } else {
      for (const extra of remaining.slice(1)) await queue.removeRepeatableByKey(extra.key);
    }
    logger.info("ops_health_snapshot.schedule", { enabled: true, action: "upserted", every });
  } finally {
    await queue.close();
  }
}
