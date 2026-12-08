/**
 * Builds snapshots against the local test Postgres and Redis only. Worker
 * evidence is injected so each drain/heartbeat state is deterministic. No
 * network, no provider, no write.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";
import { scanForSensitiveContent, type HealthComponent } from "@sa360/shared";

import { DIAGNOSTICS_KEY_ENV } from "../../lib/diagnostics-auth.js";
import { prisma } from "../../lib/db.js";
import { redis } from "../../lib/redis.js";
import { assertSafeTestDatabaseUrl } from "../../lib/safe-test-database-url.js";
import { bullQueueReader } from "../delivery-diagnostics/infra-health.js";
import { loadDeliveryDiagnosticsSummary } from "../delivery-diagnostics/summary.js";
import { buildOperationalHealthSnapshot, type BuildSnapshotDeps } from "./build-snapshot.js";
import type { WorkerEvidence } from "./worker-evidence.js";

const enabled = Boolean(process.env.SA360_TEST_DATABASE_URL?.trim());
const db = prisma as PrismaClient;
const NOW = new Date("2026-04-01T12:00:00.000Z");
const SYNTHETIC_ADMIN = "synthetic-admin-key-build-test-0001";
const SYNTHETIC_SCOPED = "synthetic-scoped-key-build-test-0002";
const savedScoped = process.env[DIAGNOSTICS_KEY_ENV];

before(async () => {
  if (!enabled) return;
  assertSafeTestDatabaseUrl(process.env.SA360_TEST_DATABASE_URL as string);
  await (redis as unknown as { connect(): Promise<void> }).connect().catch(() => undefined);
});

after(async () => {
  if (savedScoped === undefined) delete process.env[DIAGNOSTICS_KEY_ENV];
  else process.env[DIAGNOSTICS_KEY_ENV] = savedScoped;
});

const emptyBucket = { attempts: 0, ok: 0, failed: 0, skipped: 0, processed: 0, executed: 0, deferred: 0, delivered: 0, settled: 0, uncertain: 0, durationMsTotal: 0 };
const windowEvidence = (present: number, expected: number) => ({ record: emptyBucket, bucketsPresent: present, bucketsExpected: expected });

function drainState(drain: "ghl_association" | "company_sheets", over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    drain,
    semantics: "drain_execution_only",
    lastAttemptStartedAt: "2026-04-01T11:59:30.000Z",
    lastAttemptCompletedAt: "2026-04-01T11:59:40.000Z",
    lastOutcome: "ok",
    lastSuccessAt: "2026-04-01T11:59:40.000Z",
    lastDurationMs: 900,
    lastHttpStatus: 200,
    inFlightSince: null,
    consecutiveFailures: 0,
    stalledJobs: 0,
    lastProcessed: 0,
    lastExecuted: 0,
    lastDeferred: 0,
    lastDelivered: 0,
    lastSettled: 0,
    lastUncertain: 0,
    lastStopReason: null,
    ...over,
  };
}

function workerEvidence(over: { heartbeatAt?: string | null; ghl?: Record<string, unknown> | null; sheets?: Record<string, unknown> | null }): WorkerEvidence {
  const heartbeatAt = over.heartbeatAt === undefined ? "2026-04-01T11:59:50.000Z" : over.heartbeatAt;
  return {
    available: true,
    heartbeat: heartbeatAt
      ? { schemaVersion: 1, instanceId: "w1", commit: "abcdef1234567", startedAt: "2026-04-01T08:00:00.000Z", lastBeatAt: heartbeatAt, intervalMs: 30_000 }
      : null,
    drains: {
      ghl_association: { state: (over.ghl === undefined ? null : over.ghl === null ? null : drainState("ghl_association", over.ghl)) as never, window1h: windowEvidence(1, 1), window24h: windowEvidence(24, 24) },
      company_sheets: { state: (over.sheets === undefined ? null : over.sheets === null ? null : drainState("company_sheets", over.sheets)) as never, window1h: windowEvidence(1, 1), window24h: windowEvidence(24, 24) },
    },
  } as unknown as WorkerEvidence;
}

function deps(over: Partial<BuildSnapshotDeps> = {}): BuildSnapshotDeps {
  return {
    db,
    redis: redis as never,
    readQueue: bullQueueReader(redis),
    env: { SA360_ENVIRONMENT: "development", [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_SCOPED, ADMIN_API_KEY: SYNTHETIC_ADMIN },
    now: NOW,
    loadWorkerEvidence: async () => workerEvidence({}),
    ...over,
  };
}

const byId = (components: HealthComponent[], id: string) => {
  const found = components.find((item) => item.id === id);
  assert.ok(found, `component ${id}`);
  return found;
};

test("a build against the local database satisfies the contract and never serializes sensitive content", { skip: !enabled }, async () => {
  const snapshot = await buildOperationalHealthSnapshot(deps());
  assert.equal(snapshot.schema, "sa360.ops.health-snapshot");
  assert.equal(snapshot.schemaVersion, "1.0.0");
  assert.match(snapshot.snapshotId, /^hs_20260401T1200Z_development_/);
  assert.equal(snapshot.generatedAt, NOW.toISOString());
  assert.equal(Date.parse(snapshot.validUntil) - Date.parse(snapshot.generatedAt), snapshot.freshnessSeconds * 1000);
  assert.equal(snapshot.windows.primary.key, "24h");
  assert.equal(snapshot.windows.short.key, "1h");
  assert.equal(snapshot.intake.independentSourceTotals, "unavailable");
  assert.match(snapshot.intake.countingNote, /never summed/);
  assert.equal(snapshot.redaction.consumerFieldsIncluded, false);
  const serialized = JSON.stringify(snapshot);
  assert.ok(serialized.length < 256 * 1024);
  assert.deepEqual(scanForSensitiveContent(serialized), []);
  assert.equal(serialized.includes(SYNTHETIC_ADMIN), false);
  assert.equal(serialized.includes(SYNTHETIC_SCOPED), false);
});

test("mapping completeness is UNVERIFIED because the raw-payload exception is not approved, and no raw-payload metric exists", { skip: !enabled }, async () => {
  const snapshot = await buildOperationalHealthSnapshot(deps());
  const mapping = byId(snapshot.components, "integrity.mapping_completeness");
  assert.equal(mapping.status, "UNVERIFIED");
  assert.equal(mapping.reason, "raw_payload_exception_not_approved");
  assert.equal(snapshot.dataIntegrity.mappingCompleteness.status, "UNVERIFIED");
  assert.equal(mapping.required, false);
});

test("a collector failure makes the snapshot partial and its components UNVERIFIED, never healthy", { skip: !enabled }, async () => {
  const snapshot = await buildOperationalHealthSnapshot(
    deps({
      loadSummary: async () => {
        throw new Error("boom");
      },
      loadFulfillment: async () => {
        throw new Error("boom");
      },
    })
  );
  assert.equal(snapshot.partial, true);
  assert.ok(snapshot.generator.collectorsFailed.some((name) => name.startsWith("summary.")));
  assert.ok(snapshot.generator.collectorsFailed.includes("fulfillment"));
  assert.equal(byId(snapshot.components, "infra.postgres").status, "UNVERIFIED");
  assert.equal(byId(snapshot.components, "fulfillment.aged").status, "UNVERIFIED");
  assert.notEqual(snapshot.overall.status, "VERIFIED_HEALTHY");
  assert.equal(JSON.stringify(snapshot).includes("boom"), false);
});

test("an unreadable worker evidence source leaves worker components UNVERIFIED and the build partial", { skip: !enabled }, async () => {
  const snapshot = await buildOperationalHealthSnapshot(
    deps({ loadWorkerEvidence: async () => ({ available: false, error: "worker_evidence_unavailable" }) })
  );
  assert.equal(snapshot.partial, true);
  assert.ok(snapshot.generator.collectorsFailed.includes("worker_evidence"));
  assert.equal(snapshot.workers.heartbeat.state, "missing");
  assert.notEqual(snapshot.overall.status, "VERIFIED_HEALTHY");
});

test("heartbeat: fresh is healthy, stale is critical, missing is not healthy", { skip: !enabled }, async () => {
  const fresh = await buildOperationalHealthSnapshot(deps());
  assert.equal(byId(fresh.components, "worker.process").status, "VERIFIED_HEALTHY");
  assert.equal(fresh.workers.heartbeat.state, "fresh");
  const stale = await buildOperationalHealthSnapshot(deps({ loadWorkerEvidence: async () => workerEvidence({ heartbeatAt: "2026-04-01T11:50:00.000Z" }) }));
  assert.equal(byId(stale.components, "worker.process").status, "CRITICAL");
  assert.equal(stale.overall.status, "CRITICAL");
  const missing = await buildOperationalHealthSnapshot(deps({ loadWorkerEvidence: async () => workerEvidence({ heartbeatAt: null }) }));
  assert.notEqual(byId(missing.components, "worker.process").status, "VERIFIED_HEALTHY");
});

test("drains: not applicable when the flag is off; enabled drains need fresh instrumentation evidence", { skip: !enabled }, async () => {
  const off = await buildOperationalHealthSnapshot(deps());
  assert.equal(byId(off.components, "worker.drain.ghl").status, "NOT_APPLICABLE");
  assert.equal(byId(off.components, "worker.drain.sheets").status, "NOT_APPLICABLE");

  const env = { ...deps().env, SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED: "true", SA360_GHL_ONGOING_DELIVERY_ENABLED: "true" };
  const neverObserved = await buildOperationalHealthSnapshot(deps({ env }));
  assert.equal(byId(neverObserved.components, "worker.drain.sheets").status, "UNVERIFIED");
  assert.notEqual(neverObserved.overall.status, "VERIFIED_HEALTHY");

  const healthy = await buildOperationalHealthSnapshot(
    deps({ env, loadWorkerEvidence: async () => workerEvidence({ sheets: {}, ghl: {} }) })
  );
  assert.equal(byId(healthy.components, "worker.drain.sheets").status, "VERIFIED_HEALTHY");
  const sheetsDrain = healthy.workers.drains.find((drain) => drain.drain === "company_sheets");
  assert.equal(sheetsDrain?.semantics, "drain_execution_only");
  assert.equal(sheetsDrain?.evidenceBasis, "worker_instrumentation");

  const stalled = await buildOperationalHealthSnapshot(
    deps({ env, loadWorkerEvidence: async () => workerEvidence({ sheets: { lastAttemptCompletedAt: "2026-04-01T10:00:00.000Z" }, ghl: {} }) })
  );
  assert.notEqual(byId(stalled.components, "worker.drain.sheets").status, "VERIFIED_HEALTHY");

  const failing = await buildOperationalHealthSnapshot(
    deps({ env, loadWorkerEvidence: async () => workerEvidence({ sheets: { lastOutcome: "http_error", consecutiveFailures: 3 }, ghl: {} }) })
  );
  assert.equal(byId(failing.components, "worker.drain.sheets").status, "CRITICAL");
  const failingOnce = await buildOperationalHealthSnapshot(
    deps({ env, loadWorkerEvidence: async () => workerEvidence({ sheets: { lastOutcome: "http_error", consecutiveFailures: 1 }, ghl: {} }) })
  );
  assert.equal(byId(failingOnce.components, "worker.drain.sheets").status, "WARNING");
});

test("rollout flags report coerced allowlisted values only and never secret values", { skip: !enabled }, async () => {
  const snapshot = await buildOperationalHealthSnapshot(
    deps({ env: { ...deps().env, SA360_GHL_ONGOING_DELIVERY_ENABLED: "true", GHL_DELIVERY_ADAPTER_MODE: "https://leak.example/token", DATABASE_URL: "postgres://synthetic:pw@127.0.0.1/x" } })
  );
  const flags = Object.fromEntries(snapshot.security.rolloutFlags.map((flag) => [flag.key, flag.value]));
  assert.equal(flags.SA360_GHL_ONGOING_DELIVERY_ENABLED, "true");
  assert.equal(flags.GHL_DELIVERY_ADAPTER_MODE, "other");
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("leak.example"), false);
  assert.equal(serialized.includes("synthetic:pw"), false);
});

test("the diagnostics credential check reports configured and distinct without exposing anything", { skip: !enabled }, async () => {
  const configured = await buildOperationalHealthSnapshot(deps());
  assert.deepEqual(configured.security.diagnosticsCredential, { configured: true, usable: true });
  assert.equal(byId(configured.components, "security.diagnostics_credential").status, "VERIFIED_HEALTHY");
  const savedAdmin = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = SYNTHETIC_ADMIN;
  try {
    const collisions = await buildOperationalHealthSnapshot(deps({ env: { ...deps().env, [DIAGNOSTICS_KEY_ENV]: SYNTHETIC_ADMIN } }));
    assert.equal(collisions.security.diagnosticsCredential.usable, false);
    assert.notEqual(byId(collisions.components, "security.diagnostics_credential").status, "VERIFIED_HEALTHY");
  } finally {
    if (savedAdmin === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = savedAdmin;
  }
  const absent = await buildOperationalHealthSnapshot(deps({ env: { SA360_ENVIRONMENT: "development", ADMIN_API_KEY: SYNTHETIC_ADMIN } }));
  assert.equal(absent.security.diagnosticsCredential.configured, false);
});

test("a snapshot whose serialization would contain contact data is refused, not emitted", { skip: !enabled }, async () => {
  const leaking: NonNullable<BuildSnapshotDeps["loadSummary"]> = async (summaryDeps, query, options) => {
    const real = await loadDeliveryDiagnosticsSummary(summaryDeps, query, options);
    if (real.intake.available) {
      const row = real.intake.data.sources[0] ?? {
        sourceProvider: "synthetic",
        sourceSystem: "synthetic",
        received: 1,
        byStatus: {},
        lastReceivedAtInWindow: null,
      };
      real.intake.data.sources = [{ ...row, sourceSystem: "jane.doe@example.com" } as never];
    }
    return real;
  };
  await assert.rejects(() => buildOperationalHealthSnapshot(deps({ loadSummary: leaking })), /snapshot_redaction_blocked:email/);
});
