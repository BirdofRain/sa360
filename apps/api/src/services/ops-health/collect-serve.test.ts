import assert from "node:assert/strict";
import test from "node:test";

import { OPS_HEALTH_SNAPSHOT_FLAG } from "@sa360/shared";

import { createMemoryOpsHealthStore, snapshotFixture } from "../../test/ops-health-fixtures.js";
import { collectOperationalHealthSnapshot } from "./collect.js";
import { readSnapshotEnvelope } from "./serve.js";

const ON = { [OPS_HEALTH_SNAPSHOT_FLAG]: "true" } as NodeJS.ProcessEnv;
const T0 = "2026-02-01T12:00:00.000Z";
const at = (iso: string) => () => new Date(iso);

test("collection is a no-op with the flag unset or not exactly true", async () => {
  for (const env of [{}, { [OPS_HEALTH_SNAPSHOT_FLAG]: "1" }, { [OPS_HEALTH_SNAPSHOT_FLAG]: "TRUE" }, { [OPS_HEALTH_SNAPSHOT_FLAG]: "false" }]) {
    const store = createMemoryOpsHealthStore();
    let builds = 0;
    const result = await collectOperationalHealthSnapshot({
      store,
      env: env as NodeJS.ProcessEnv,
      build: async () => {
        builds += 1;
        return snapshotFixture({ generatedAt: T0 });
      },
    });
    assert.deepEqual(result, { outcome: "disabled" });
    assert.equal(builds, 0);
    assert.equal(store.state.latest, null);
    assert.equal(store.state.lockToken, null);
  }
});

test("a successful collection stores the snapshot, records the success and releases the lock", async () => {
  const store = createMemoryOpsHealthStore();
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at(T0),
    build: async () => snapshotFixture({ generatedAt: T0 }),
  });
  assert.equal(result.outcome, "success");
  assert.equal(store.state.lockToken, null);
  assert.equal(store.state.attempt.lastOutcome, "success");
  assert.equal(store.state.attempt.lastSuccessAt, T0);
  assert.equal(store.state.attempt.consecutiveFailures, 0);
  assert.ok(store.state.latest);
});

test("a partial snapshot is stored but is not recorded as a full success", async () => {
  const store = createMemoryOpsHealthStore();
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at(T0),
    build: async () => snapshotFixture({ generatedAt: T0, partial: true }),
  });
  assert.equal(result.outcome, "success");
  assert.equal(result.outcome === "success" && result.partial, true);
  assert.equal(store.state.attempt.lastOutcome, "partial");
  assert.equal(store.state.attempt.lastSuccessAt, null);
  assert.equal(store.state.attempt.consecutiveFailures, 1);
});

test("an overlapping collection is skipped without building or touching the attempt result", async () => {
  const store = createMemoryOpsHealthStore();
  await store.recordAttempt({ lastAttemptAt: T0, lastOutcome: "success", lastSuccessAt: T0 });
  store.state.lockToken = "held-by-another-collector";
  let builds = 0;
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at("2026-02-01T12:05:00.000Z"),
    build: async () => {
      builds += 1;
      return snapshotFixture({ generatedAt: "2026-02-01T12:05:00.000Z" });
    },
  });
  assert.deepEqual(result, { outcome: "skipped_overlap" });
  assert.equal(builds, 0);
  assert.equal(store.state.lockToken, "held-by-another-collector");
  assert.equal(store.state.attempt.lastOutcome, "success");
  assert.equal(store.state.attempt.lastSuccessAt, T0);
  assert.equal(store.state.attempt.lastOverlapSkippedAt, "2026-02-01T12:05:00.000Z");
});

test("a failed build keeps the previous snapshot, records the failure code and releases the lock", async () => {
  const store = createMemoryOpsHealthStore();
  await collectOperationalHealthSnapshot({ store, env: ON, now: at(T0), build: async () => snapshotFixture({ generatedAt: T0 }) });
  const before = store.state.latest;
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at("2026-02-01T12:05:00.000Z"),
    build: async () => {
      throw new Error("snapshot_redaction_blocked:email");
    },
  });
  assert.equal(result.outcome, "failed");
  assert.equal(result.outcome === "failed" && result.code, "redaction_blocked");
  assert.equal(store.state.latest, before);
  assert.equal(store.state.lockToken, null);
  assert.equal(store.state.attempt.lastOutcome, "failed");
  assert.equal(store.state.attempt.lastSuccessAt, T0);
  assert.equal(store.state.attempt.lastFailureCode, "redaction_blocked");
  assert.equal(store.state.attempt.consecutiveFailures, 1);
  assert.equal(JSON.stringify(store.state.attempt).includes("email"), false);
});

test("a build that exceeds its budget fails with a timeout code", async () => {
  const store = createMemoryOpsHealthStore();
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    budgetMs: 20,
    build: () => new Promise((resolve) => setTimeout(() => resolve(snapshotFixture({ generatedAt: T0 })), 150)),
  });
  assert.equal(result.outcome === "failed" && result.code, "build_timeout");
  assert.equal(store.state.lockToken, null);
});

test("a slower, older collection can never overwrite a newer snapshot", async () => {
  const store = createMemoryOpsHealthStore();
  await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at("2026-02-01T12:10:00.000Z"),
    build: async () => snapshotFixture({ generatedAt: "2026-02-01T12:10:00.000Z" }),
  });
  const newer = store.state.latest;
  const result = await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at(T0),
    build: async () => snapshotFixture({ generatedAt: T0 }),
  });
  assert.equal(result.outcome === "success" && result.wrote, false);
  assert.equal(store.state.latest, newer);
});

test("serving: no snapshot, current snapshot, expired snapshot and unreadable store are distinguishable", async () => {
  const store = createMemoryOpsHealthStore();
  const missing = await readSnapshotEnvelope({ store, env: ON, now: new Date(T0) });
  assert.equal(missing.freshness.state, "missing");
  assert.equal(missing.freshness.servedAs, "none");
  assert.equal(missing.snapshot, null);

  await collectOperationalHealthSnapshot({ store, env: ON, now: at(T0), build: async () => snapshotFixture({ generatedAt: T0 }) });
  const current = await readSnapshotEnvelope({ store, env: ON, now: new Date("2026-02-01T12:10:00.000Z") });
  assert.equal(current.freshness.state, "current");
  assert.equal(current.freshness.servedAs, "current");
  assert.equal(current.freshness.ageSeconds, 600);
  assert.equal(current.snapshot?.overall.status, "VERIFIED_HEALTHY");
  assert.equal(current.freshness.lastSuccessfulCollectionAt, T0);

  const expired = await readSnapshotEnvelope({ store, env: ON, now: new Date("2026-02-01T12:16:00.000Z") });
  assert.equal(expired.freshness.state, "expired");
  assert.equal(expired.freshness.servedAs, "historical_expired");
  assert.equal(expired.snapshot?.overall.status, "UNVERIFIED");
  assert.equal(expired.snapshot?.components[0]?.unverifiedReason, "stale");
  assert.equal(expired.freshness.lastSuccessfulCollectionAt, T0);

  const broken = {
    ...store,
    readLatest: async () => {
      throw new Error("valkey_down");
    },
  };
  const unreadable = await readSnapshotEnvelope({ store: broken, env: ON, now: new Date(T0) });
  assert.equal(unreadable.freshness.state, "unreadable");
  assert.equal(unreadable.snapshot, null);
});

test("serving rejects a cached value with the wrong schema version instead of passing it through", async () => {
  const store = createMemoryOpsHealthStore();
  store.state.latest = JSON.stringify({ ...snapshotFixture({ generatedAt: T0 }), schemaVersion: "0.0.1" });
  const envelope = await readSnapshotEnvelope({ store, env: ON, now: new Date(T0) });
  assert.equal(envelope.freshness.state, "unreadable");
  assert.equal(envelope.snapshot, null);
  store.state.latest = "{not json";
  assert.equal((await readSnapshotEnvelope({ store, env: ON, now: new Date(T0) })).freshness.state, "unreadable");
});

test("a collector that is stalled shows as a stale last success even when a snapshot is still current", async () => {
  const store = createMemoryOpsHealthStore();
  await collectOperationalHealthSnapshot({ store, env: ON, now: at(T0), build: async () => snapshotFixture({ generatedAt: T0 }) });
  await collectOperationalHealthSnapshot({
    store,
    env: ON,
    now: at("2026-02-01T12:05:00.000Z"),
    build: async () => {
      throw new Error("boom");
    },
  });
  const envelope = await readSnapshotEnvelope({ store, env: ON, now: new Date("2026-02-01T12:06:00.000Z") });
  assert.equal(envelope.freshness.lastSuccessfulCollectionAt, T0);
  assert.equal(envelope.freshness.lastAttemptedCollectionAt, "2026-02-01T12:05:00.000Z");
  assert.equal(envelope.freshness.lastAttemptOutcome, "failed");
  assert.equal(envelope.freshness.consecutiveFailures, 1);
});
