/**
 * Reads the worker instrumentation evidence from Valkey (written by the worker
 * when SA360_OPS_WORKER_INSTRUMENTATION_ENABLED is on). Read-only, deadline
 * bounded, and parsed through the shared contract: a malformed or missing
 * record reads as absent, never as healthy or zero.
 */

import {
  OPS_DRAIN_IDS,
  OPS_WORKER_HEARTBEAT_KEY,
  opsDrainBucketKeys,
  opsDrainStateKey,
  parseDrainBucket,
  parseDrainState,
  parseWorkerHeartbeat,
  sumDrainBuckets,
  type DrainBucketRecord,
  type DrainStateRecord,
  type OpsDrainId,
  type WorkerHeartbeatRecord,
} from "@sa360/shared";

import { withDeadline } from "../delivery-diagnostics/read-only.js";

export const WORKER_EVIDENCE_DEADLINE_MS = 2_500;

export type EvidenceReader = {
  hgetall(key: string): Promise<Record<string, string>>;
};

export type DrainWindowEvidence = {
  record: DrainBucketRecord;
  bucketsPresent: number;
  bucketsExpected: number;
};

export type WorkerEvidence =
  | { available: false; error: string }
  | {
      available: true;
      heartbeat: WorkerHeartbeatRecord | null;
      drains: Record<OpsDrainId, { state: DrainStateRecord | null; window1h: DrainWindowEvidence; window24h: DrainWindowEvidence }>;
    };

function windowOf(buckets: Array<DrainBucketRecord | null>): DrainWindowEvidence {
  const { record, bucketsPresent } = sumDrainBuckets(buckets);
  return { record, bucketsPresent, bucketsExpected: buckets.length };
}

export async function readWorkerEvidence(client: EvidenceReader, now: Date): Promise<WorkerEvidence> {
  try {
    const read = <T>(key: string, map: (raw: Record<string, string>) => T) =>
      withDeadline(client.hgetall(key), WORKER_EVIDENCE_DEADLINE_MS, "worker_evidence").then(map);
    const heartbeat = await read(OPS_WORKER_HEARTBEAT_KEY, (raw) => parseWorkerHeartbeat(raw));
    const drains = {} as Extract<WorkerEvidence, { available: true }>["drains"];
    for (const drain of OPS_DRAIN_IDS) {
      const state = await read(opsDrainStateKey(drain), (raw) => parseDrainState(drain, raw));
      const bucketKeys = opsDrainBucketKeys(drain, now, 24);
      const buckets = await Promise.all(bucketKeys.map((key) => read(key, (raw) => parseDrainBucket(raw))));
      drains[drain] = { state, window1h: windowOf(buckets.slice(0, 1)), window24h: windowOf(buckets) };
    }
    return { available: true, heartbeat, drains };
  } catch {
    return { available: false, error: "worker_evidence_unavailable" };
  }
}
