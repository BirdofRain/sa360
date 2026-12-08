import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { OPS_HEALTH_COLLECT_PATH, OPS_HEALTH_SNAPSHOT_JOB } from "@sa360/shared";

import { processOpsHealthSnapshotJob } from "./ops-health-snapshot.processor.js";

const job = () => ({ id: "ops_health_1", name: OPS_HEALTH_SNAPSHOT_JOB, data: {} }) as never;
const enabledEnv = {
  SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "true",
  ADMIN_API_KEY: "synthetic-worker-admin-key",
  SA360_API_INTERNAL_URL: "http://ops-health.test",
};

test("flag off makes no HTTP request", async () => {
  let calls = 0;
  for (const env of [{}, { SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "1" }, { SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "TRUE" }]) {
    const result = await processOpsHealthSnapshotJob(job(), {
      env,
      postImpl: async () => {
        calls += 1;
        return { status: 200, body: "{}" };
      },
    });
    assert.equal(result.skipped, "flag_off");
  }
  assert.equal(calls, 0);
});

test("a missing admin key fails the job instead of reporting a healthy skip", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      processOpsHealthSnapshotJob(job(), {
        env: { SA360_OPS_HEALTH_SNAPSHOT_ENABLED: "true" },
        postImpl: async () => {
          calls += 1;
          return { status: 200, body: "{}" };
        },
      }),
    /ops_health_snapshot_config_error:admin_key_missing/
  );
  assert.equal(calls, 0);
});

test("posts exactly one collection to the internal route", async () => {
  let calls = 0;
  const result = await processOpsHealthSnapshotJob(job(), {
    env: enabledEnv,
    postImpl: async (input) => {
      calls += 1;
      assert.equal(input.url, `http://ops-health.test${OPS_HEALTH_COLLECT_PATH}`);
      assert.equal(input.headers["x-sa360-admin-key"], "synthetic-worker-admin-key");
      return { status: 200, body: JSON.stringify({ ok: true, outcome: "success" }) };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.outcome, "success");
});

test("an overlap skip is not a failure; a failed collection and HTTP errors are", async () => {
  const overlap = await processOpsHealthSnapshotJob(job(), {
    env: enabledEnv,
    postImpl: async () => ({ status: 200, body: JSON.stringify({ ok: true, outcome: "skipped_overlap" }) }),
  });
  assert.equal(overlap.outcome, "skipped_overlap");
  await assert.rejects(
    () =>
      processOpsHealthSnapshotJob(job(), {
        env: enabledEnv,
        postImpl: async () => ({ status: 200, body: JSON.stringify({ ok: true, outcome: "failed" }) }),
      }),
    /ops_health_snapshot_collect_failed/
  );
  await assert.rejects(
    () => processOpsHealthSnapshotJob(job(), { env: enabledEnv, postImpl: async () => ({ status: 401, body: "{}" }) }),
    /ops_health_snapshot_http_error:401/
  );
});

test("a network error is not retried inside the processor", async () => {
  let calls = 0;
  await assert.rejects(() =>
    processOpsHealthSnapshotJob(job(), {
      env: enabledEnv,
      postImpl: async () => {
        calls += 1;
        throw new Error("socket_reset");
      },
    })
  );
  assert.equal(calls, 1);
});

test("the processor never logs or echoes the admin key and the schedule is single-attempt", () => {
  const source = readFileSync(new URL("./ops-health-snapshot.processor.ts", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../lib/ops-health-snapshot-schedule.ts", import.meta.url), "utf8");
  assert.equal(/logger\.[a-z]+\([^)]*adminKey/.test(source), false);
  assert.match(schedule, /attempts:\s*1/);
});
