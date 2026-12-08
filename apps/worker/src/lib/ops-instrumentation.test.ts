import assert from "node:assert/strict";
import test from "node:test";

import {
  OPS_WORKER_HEARTBEAT_KEY,
  OPS_WORKER_INSTRUMENTATION_FLAG,
  classifyDrainLiveness,
  classifyWorkerHeartbeat,
  opsDrainBucketKey,
  opsDrainStateKey,
  parseDrainBucket,
  parseDrainState,
  parseWorkerHeartbeat,
} from "@sa360/shared";

import { createOpsRecorder, getOpsRecorder, noopOpsRecorder, type OpsKeyValueStore } from "./ops-instrumentation.js";

class FakeStore implements OpsKeyValueStore {
  hashes = new Map<string, Record<string, string>>();
  ttl = new Map<string, number>();
  commands: string[] = [];
  failing = false;
  private hash(key: string) {
    let value = this.hashes.get(key);
    if (!value) this.hashes.set(key, (value = {}));
    return value;
  }
  async hset(key: string, values: Record<string, string | number>) {
    this.commands.push("hset");
    if (this.failing) throw new Error("valkey down");
    for (const [field, value] of Object.entries(values)) this.hash(key)[field] = String(value);
  }
  async hincrby(key: string, field: string, increment: number) {
    this.commands.push("hincrby");
    if (this.failing) throw new Error("valkey down");
    const hash = this.hash(key);
    hash[field] = String(Number(hash[field] ?? 0) + increment);
  }
  async hdel(key: string, ...fields: string[]) {
    this.commands.push("hdel");
    for (const field of fields) delete this.hash(key)[field];
  }
  async expire(key: string, seconds: number) {
    this.commands.push("expire");
    this.ttl.set(key, seconds);
  }
}

const ON = { [OPS_WORKER_INSTRUMENTATION_FLAG]: "true", COMMIT_HASH: "abcdef1234567890" };
let clock = Date.parse("2026-12-08T12:00:00.000Z");
const now = () => new Date(clock);

function recorder(store: FakeStore, env: NodeJS.ProcessEnv = ON) {
  return createOpsRecorder({ store, env, now, instanceId: "11111111-2222-3333-4444-555555555555" });
}

test("flag off issues no Valkey command at all", async () => {
  const store = new FakeStore();
  const ops = recorder(store, {});
  ops.drainStarted("ghl_association");
  ops.drainFinished("ghl_association", { outcome: "ok", durationMs: 5, httpStatus: 200 });
  ops.jobStalled("company_sheets");
  ops.startHeartbeat();
  await ops.flush();
  assert.equal(ops.enabled, false);
  assert.deepEqual(store.commands, []);
  assert.equal((await getOpsRecorder({})).enabled, false);
  assert.equal(noopOpsRecorder().enabled, false);
});

test("an idle completed drain is recorded as healthy idle and not as delivered work", async () => {
  const store = new FakeStore();
  const ops = recorder(store);
  clock = Date.parse("2026-12-08T12:00:00.000Z");
  ops.drainStarted("ghl_association");
  await ops.flush();
  const inFlight = parseDrainState("ghl_association", store.hashes.get(opsDrainStateKey("ghl_association")));
  assert.ok(inFlight?.inFlightSince);

  clock += 400;
  ops.drainFinished("ghl_association", {
    outcome: "ok",
    durationMs: 400,
    httpStatus: 200,
    counters: { processed: 0, executed: null, deferred: null, delivered: 0, settled: 0, uncertain: 0, stopReason: null },
  });
  await ops.flush();
  const finished = parseDrainState("ghl_association", store.hashes.get(opsDrainStateKey("ghl_association")));
  assert.ok(finished);
  assert.equal(finished.inFlightSince, null);
  assert.equal(finished.lastOutcome, "ok");
  assert.equal(finished.lastSuccessAt, new Date(clock).toISOString());
  assert.equal(finished.semantics, "drain_execution_only");
  const verdict = classifyDrainLiveness({ state: finished, nowMs: clock + 1000, cadenceMs: 60_000, expectedEnabled: true, hangThresholdMs: 180_000 });
  assert.equal(verdict.liveness, "healthy_idle");

  const bucket = parseDrainBucket(store.hashes.get(opsDrainBucketKey("ghl_association", now())));
  assert.equal(bucket?.attempts, 1);
  assert.equal(bucket?.ok, 1);
  assert.equal(bucket?.processed, 0);
  assert.equal(store.ttl.get(opsDrainBucketKey("ghl_association", now())), 48 * 3600);
});

test("a failed drain increments consecutive failures, keeps the last success, and clears stale counters", async () => {
  const store = new FakeStore();
  const ops = recorder(store);
  ops.drainStarted("company_sheets");
  ops.drainFinished("company_sheets", {
    outcome: "ok",
    durationMs: 10,
    httpStatus: 200,
    counters: { processed: 4, executed: 3, deferred: 1, delivered: null, settled: null, uncertain: null, stopReason: "time_budget" },
  });
  const okAt = new Date(clock).toISOString();
  clock += 60_000;
  ops.drainStarted("company_sheets");
  ops.drainFinished("company_sheets", { outcome: "timeout", durationMs: 25_000 });
  clock += 60_000;
  ops.drainStarted("company_sheets");
  ops.drainFinished("company_sheets", { outcome: "http_error", durationMs: 12, httpStatus: 502 });
  await ops.flush();
  const record = parseDrainState("company_sheets", store.hashes.get(opsDrainStateKey("company_sheets")));
  assert.ok(record);
  assert.equal(record.consecutiveFailures, 2);
  assert.equal(record.lastOutcome, "http_error");
  assert.equal(record.lastSuccessAt, okAt);
  assert.equal(record.lastProcessed, null);
  assert.equal(record.lastStopReason, null);
  assert.equal(record.lastHttpStatus, 502);
  assert.equal(
    classifyDrainLiveness({ state: record, nowMs: clock + 1000, cadenceMs: 60_000, expectedEnabled: true, hangThresholdMs: 180_000 }).liveness,
    "failing"
  );

  ops.drainStarted("company_sheets");
  ops.drainFinished("company_sheets", { outcome: "ok", durationMs: 9, httpStatus: 200, counters: null });
  await ops.flush();
  const recovered = parseDrainState("company_sheets", store.hashes.get(opsDrainStateKey("company_sheets")));
  assert.equal(recovered?.consecutiveFailures, 0);
  assert.equal(recovered?.lastProcessed, null);
});

test("a skipped drain is never recorded as a success", async () => {
  const store = new FakeStore();
  const ops = recorder(store);
  ops.drainStarted("ghl_association");
  ops.drainFinished("ghl_association", { outcome: "skipped_disabled", durationMs: null });
  await ops.flush();
  const record = parseDrainState("ghl_association", store.hashes.get(opsDrainStateKey("ghl_association")));
  assert.equal(record?.lastSuccessAt, null);
  assert.equal(record?.lastOutcome, "skipped_disabled");
  const bucket = parseDrainBucket(store.hashes.get(opsDrainBucketKey("ghl_association", now())));
  assert.equal(bucket?.skipped, 1);
  assert.equal(bucket?.ok, 0);
});

test("the heartbeat records identity and commit only and ages into stale", async () => {
  const store = new FakeStore();
  let tick: (() => void) | undefined;
  const ops = createOpsRecorder({
    store,
    env: { ...ON, ADMIN_API_KEY: "must-not-appear", REDIS_URL: "redis://secret-host", DATABASE_URL: "postgres://u:p@h/db" },
    now,
    instanceId: "11111111-2222-3333-4444-555555555555",
    setIntervalImpl: ((fn: () => void) => {
      tick = fn;
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval,
    clearIntervalImpl: (() => undefined) as unknown as typeof clearInterval,
  });
  clock = Date.parse("2026-12-08T12:00:00.000Z");
  ops.startHeartbeat();
  await ops.flush();
  const raw = store.hashes.get(OPS_WORKER_HEARTBEAT_KEY);
  assert.ok(raw);
  assert.deepEqual(Object.keys(raw).sort(), ["commit", "instanceId", "intervalMs", "lastBeatAt", "schemaVersion", "startedAt"]);
  assert.equal(JSON.stringify(raw).includes("must-not-appear"), false);
  assert.equal(JSON.stringify(raw).includes("secret-host"), false);
  assert.equal(raw.commit, "abcdef1234567890".slice(0, 0) + (ON.COMMIT_HASH as string));

  const first = parseWorkerHeartbeat(raw);
  assert.equal(classifyWorkerHeartbeat(first, clock + 10_000).state, "fresh");
  clock += 30_000;
  tick?.();
  await ops.flush();
  const second = parseWorkerHeartbeat(store.hashes.get(OPS_WORKER_HEARTBEAT_KEY));
  assert.equal(second?.lastBeatAt, new Date(clock).toISOString());
  assert.equal(second?.startedAt, first?.startedAt);
  assert.equal(classifyWorkerHeartbeat(second, clock + 200_000).state, "stale");
  ops.stopHeartbeat();
});

test("Valkey write failures never throw into the drain path", async () => {
  const store = new FakeStore();
  store.failing = true;
  const warnings: string[] = [];
  const ops = createOpsRecorder({ store, env: ON, now, logger: { warn: (message) => void warnings.push(message) } });
  assert.doesNotThrow(() => {
    ops.drainStarted("ghl_association");
    ops.drainFinished("ghl_association", { outcome: "ok", durationMs: 1, httpStatus: 200 });
    ops.jobStalled("ghl_association");
  });
  await ops.flush();
  assert.ok(warnings.includes("ops_instrumentation.write_failed"));
});

test("a synchronous store failure does not throw into the drain path", async () => {
  const store = new FakeStore();
  store.hset = (() => {
    throw new Error("sync failure");
  }) as unknown as FakeStore["hset"];
  const ops = recorder(store);
  assert.doesNotThrow(() => ops.drainStarted("ghl_association"));
  await ops.flush();
});

test("a stuck Valkey cannot grow the write queue without bound", async () => {
  const store = new FakeStore();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  store.hset = (async () => {
    await gate;
  }) as unknown as FakeStore["hset"];
  const ops = recorder(store);
  for (let i = 0; i < 1000; i += 1) ops.drainStarted("ghl_association");
  release();
  await ops.flush();
  assert.ok(store.commands.length <= 200, `accepted ${store.commands.length} writes`);
});
