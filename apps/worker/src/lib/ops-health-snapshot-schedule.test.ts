import assert from "node:assert/strict";
import { after, test } from "node:test";

import { Queue } from "bullmq";
import { OPS_HEALTH_SNAPSHOT_JOB, OPS_HEALTH_SNAPSHOT_QUEUE } from "@sa360/shared";

import { opsHealthSnapshotEnabled } from "../processors/ops-health-snapshot.processor.js";
import { opsHealthSnapshotIntervalMs, syncOpsHealthSnapshotScheduleOnWorkerStart } from "./ops-health-snapshot-schedule.js";
import { redis } from "./redis.js";

after(async () => {
  await redis.quit().catch(() => undefined);
});

test("interval parsing is bounded and falls back to five minutes", () => {
  assert.equal(opsHealthSnapshotIntervalMs(undefined), 300_000);
  assert.equal(opsHealthSnapshotIntervalMs(""), 300_000);
  assert.equal(opsHealthSnapshotIntervalMs("abc"), 300_000);
  assert.equal(opsHealthSnapshotIntervalMs("59"), 300_000);
  assert.equal(opsHealthSnapshotIntervalMs("3601"), 300_000);
  assert.equal(opsHealthSnapshotIntervalMs("60"), 60_000);
  assert.equal(opsHealthSnapshotIntervalMs("900"), 900_000);
});

test("only the exact string true enables collection", () => {
  assert.equal(opsHealthSnapshotEnabled({ SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "true" }), true);
  for (const value of ["TRUE", "1", "yes", " true", ""]) {
    assert.equal(opsHealthSnapshotEnabled({ SA360_OPS_HEALTH_SNAPSHOT_ENABLED: value }), false);
  }
  assert.equal(opsHealthSnapshotEnabled({}), false);
});

test("scheduling stays one job across restart and is removed when the flag is off", async () => {
  const queue = new Queue(OPS_HEALTH_SNAPSHOT_QUEUE, { connection: redis });
  const jobs = async () => (await queue.getRepeatableJobs()).filter((job) => job.name === OPS_HEALTH_SNAPSHOT_JOB);
  try {
    const on = { SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "true", SA360_OPS_HEALTH_SNAPSHOT_INTERVAL_SECONDS: "60" };
    await syncOpsHealthSnapshotScheduleOnWorkerStart(on);
    await syncOpsHealthSnapshotScheduleOnWorkerStart(on);
    const first = await jobs();
    assert.equal(first.length, 1);
    assert.equal(Number(first[0]?.every), 60_000);
    await syncOpsHealthSnapshotScheduleOnWorkerStart({ ...on, SA360_OPS_HEALTH_SNAPSHOT_INTERVAL_SECONDS: "120" });
    const changed = await jobs();
    assert.equal(changed.length, 1);
    assert.equal(Number(changed[0]?.every), 120_000);
    await syncOpsHealthSnapshotScheduleOnWorkerStart({});
    assert.equal((await jobs()).length, 0);
  } finally {
    await syncOpsHealthSnapshotScheduleOnWorkerStart({});
    for (const job of await jobs()) await queue.removeRepeatableByKey(job.key);
    await queue.close();
  }
});
