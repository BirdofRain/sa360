import assert from "node:assert/strict";
import test from "node:test";

import {
  OPS_WORKER_INSTRUMENTATION_FLAG,
  classifyDrainLiveness,
  classifyWorkerHeartbeat,
  extractDrainCounters,
  opsDrainBucketKey,
  opsDrainBucketKeys,
  opsWorkerInstrumentationEnabled,
  parseDrainBucket,
  parseDrainState,
  parseWorkerHeartbeat,
  resolveBuildCommit,
  sumDrainBuckets,
  type DrainStateRecord,
} from "./ops-instrumentation.js";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW - offsetMs).toISOString();

function state(overrides: Record<string, string>): DrainStateRecord {
  const parsed = parseDrainState("ghl_association", {
    lastAttemptStartedAt: iso(61_000),
    lastAttemptCompletedAt: iso(60_000),
    lastOutcome: "ok",
    lastSuccessAt: iso(60_000),
    lastProcessed: "0",
    ...overrides,
  });
  assert.ok(parsed);
  return parsed;
}

const classify = (record: DrainStateRecord | null, extra: Partial<Parameters<typeof classifyDrainLiveness>[0]> = {}) =>
  classifyDrainLiveness({ state: record, nowMs: NOW, cadenceMs: 60_000, expectedEnabled: true, hangThresholdMs: 180_000, ...extra }).liveness;

test("the instrumentation flag is on only for the exact string true", () => {
  for (const value of [undefined, "", "TRUE", "True", "1", "yes", " true", "false"]) {
    assert.equal(opsWorkerInstrumentationEnabled({ [OPS_WORKER_INSTRUMENTATION_FLAG]: value }), false, String(value));
  }
  assert.equal(opsWorkerInstrumentationEnabled({ [OPS_WORKER_INSTRUMENTATION_FLAG]: "true" }), true);
});

test("an idle drain is healthy and a drain that stopped running is stalled", () => {
  assert.equal(classify(state({})), "healthy_idle");
  assert.equal(classify(state({ lastProcessed: "3", lastExecuted: "3" })), "healthy_active");
  const old = { lastAttemptStartedAt: iso(900_000), lastAttemptCompletedAt: iso(899_000) };
  assert.equal(classify(state(old)), "stalled");
  assert.notEqual(classify(state(old)), classify(state({})));
});

test("failing, skipped, stuck, missing, and disabled drains are never healthy", () => {
  assert.equal(classify(state({ lastOutcome: "timeout" })), "failing");
  assert.equal(classify(state({ lastOutcome: "http_error" })), "failing");
  assert.equal(classify(state({ lastOutcome: "skipped_disabled" })), "skipped");
  assert.equal(classify(state({ lastOutcome: "skipped_credential_missing" })), "skipped");
  assert.equal(classify(state({ inFlightSince: iso(600_000), lastAttemptCompletedAt: iso(700_000) })), "stuck_in_flight");
  assert.equal(classify(null), "never_observed");
  assert.equal(classify(parseDrainState("ghl_association", {})), "never_observed");
  assert.equal(classify(null, { expectedEnabled: false }), "not_applicable");
  assert.equal(classify(state({}), { expectedEnabled: false }), "not_applicable");
});

test("a running drain within its hang threshold is not reported stalled", () => {
  assert.equal(classify(state({ inFlightSince: iso(5_000), lastAttemptCompletedAt: iso(900_000) })), "healthy_idle");
});

test("drain state records carry the drain-only semantics marker", () => {
  assert.equal(state({}).semantics, "drain_execution_only");
});

test("heartbeat classification separates fresh, stale and missing", () => {
  const record = (offset: number) =>
    parseWorkerHeartbeat({
      instanceId: "abcdef12-3456-7890",
      commit: "ABCDEF1234567",
      startedAt: iso(3_600_000),
      lastBeatAt: iso(offset),
      intervalMs: "30000",
    });
  assert.equal(classifyWorkerHeartbeat(record(10_000), NOW).state, "fresh");
  assert.equal(classifyWorkerHeartbeat(record(89_000), NOW).state, "fresh");
  assert.equal(classifyWorkerHeartbeat(record(91_000), NOW).state, "stale");
  assert.equal(classifyWorkerHeartbeat(null, NOW).state, "missing");
  assert.equal(record(1)?.commit, "abcdef1234567");
});

test("malformed or hostile stored values are dropped, never passed through", () => {
  assert.equal(parseWorkerHeartbeat({ instanceId: "x", lastBeatAt: "nope" }), null);
  assert.equal(parseWorkerHeartbeat({ instanceId: "abcdef12-3456", startedAt: iso(1), lastBeatAt: iso(1), intervalMs: "0" }), null);
  const parsed = parseDrainState("company_sheets", {
    lastOutcome: "bearer sk-live-secret",
    lastStopReason: "https://example.test/?token=abc",
    lastProcessed: "-4",
    lastExecuted: "1.5",
    lastDeferred: "99999999999",
    lastAttemptCompletedAt: "not a date",
  });
  assert.ok(parsed);
  assert.equal(parsed.lastOutcome, null);
  assert.equal(parsed.lastStopReason, null);
  assert.equal(parsed.lastProcessed, null);
  assert.equal(parsed.lastExecuted, null);
  assert.equal(parsed.lastDeferred, null);
  assert.equal(parsed.lastAttemptCompletedAt, null);
  assert.equal(resolveBuildCommit({ COMMIT_HASH: "not-a-hash; rm -rf" }), null);
  assert.equal(resolveBuildCommit({ SOURCE_VERSION: "sha:ABCDEF1" }), "abcdef1");
});

test("drain response counters keep only numeric aggregates and a coded stop reason", () => {
  assert.deepEqual(
    extractDrainCounters(JSON.stringify({ ok: true, processed: 2, executed: 1, deferred: 1, stopReason: "time_budget", email: "a@b.test", durationMs: 40 })),
    { processed: 2, executed: 1, deferred: 1, delivered: null, settled: null, uncertain: null, stopReason: "time_budget" }
  );
  assert.equal(extractDrainCounters("not json"), null);
  assert.equal(extractDrainCounters(""), null);
  assert.equal(extractDrainCounters("[1,2]"), null);
});

test("hourly bucket keys cover the trailing window and sum without inventing zeros for missing hours", () => {
  const now = new Date("2026-12-08T12:30:00.000Z");
  assert.equal(opsDrainBucketKey("ghl_association", now), "sa360:ops:drain:ghl_association:hour:2026120812");
  const keys = opsDrainBucketKeys("company_sheets", now, 24);
  assert.equal(keys.length, 24);
  assert.equal(new Set(keys).size, 24);
  assert.equal(keys[23], "sa360:ops:drain:company_sheets:hour:2026120713");
  const a = parseDrainBucket({ attempts: "2", ok: "2", processed: "5" });
  const { record, bucketsPresent } = sumDrainBuckets([a, null, parseDrainBucket({ attempts: "1", failed: "1" })]);
  assert.equal(bucketsPresent, 2);
  assert.equal(record.attempts, 3);
  assert.equal(record.processed, 5);
  assert.equal(parseDrainBucket({}), null);
});
