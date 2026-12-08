/**
 * Builds the operational health snapshot from existing sanitized loaders.
 *
 * Nothing here writes, enqueues, retries, or calls a provider. Postgres reads
 * run through the existing `withReadOnlyDb` transactions (read-only, 8 s
 * statement timeout). Windows are 24h and 1h only. A collector that fails is
 * recorded in `generator.collectorsFailed` and its components read
 * UNVERIFIED, so a partial snapshot can never read healthy.
 */

import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";

import {
  COMPANY_SHEETS_DISPATCH_HTTP_TIMEOUT_MS,
  OPS_HEALTH_DEFAULT_FRESHNESS_SECONDS,
  OPS_HEALTH_MAX_SNAPSHOT_BYTES,
  OPS_HEALTH_SNAPSHOT_FLAG,
  OPS_HEALTH_SNAPSHOT_SCHEMA,
  OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION,
  classifyDrainLiveness,
  classifyWorkerHeartbeat,
  collectRolloutFlags,
  component,
  computeOverall,
  evidenceAge,
  scanForSensitiveContent,
  type Evidence,
  type HealthComponent,
  type HealthStatus,
  type OperationalHealthSnapshot,
  type SnapshotDelivery,
  type SnapshotDrain,
  type SnapshotIntakeSource,
  type UnverifiedReason,
} from "@sa360/shared";

import { getBuildVersionInfo } from "../../lib/build-version.js";
import {
  DIAGNOSTICS_KEY_ENV,
  DIAGNOSTICS_ROUTE_ALLOWLIST,
  evaluateDiagnosticsKeyPolicy,
} from "../../lib/diagnostics-auth.js";
import { isOngoingGhlServiceEnabled } from "../../lib/ghl-ongoing-delivery-scope.js";
import { withReadOnlyDb } from "../delivery-diagnostics/read-only.js";
import type { QueueReader } from "../delivery-diagnostics/infra-health.js";
import {
  COVERAGE_STATEMENTS,
  loadDeliveryDiagnosticsSummary,
  type DeliveryDiagnosticsSummary,
} from "../delivery-diagnostics/summary.js";
import { loadFulfillmentEvidence, type FulfillmentEvidence } from "./fulfillment-collector.js";
import { readWorkerEvidence, type EvidenceReader, type WorkerEvidence } from "./worker-evidence.js";

export const OPS_HEALTH_BUILD_BUDGET_MS = 20_000;
const MAX_INTAKE_SOURCES = 50;
const MAX_QUEUES = 20;
const FAILURES_BEFORE_CRITICAL = 3;
const STALE_PENDING_INTENT_SECONDS = 15 * 60;

export type BuildSnapshotDeps = {
  db: PrismaClient;
  redis: Pick<Redis, "ping"> & EvidenceReader;
  readQueue: QueueReader;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  startedAtMs?: number;
  loadSummary?: typeof loadDeliveryDiagnosticsSummary;
  loadWorkerEvidence?: typeof readWorkerEvidence;
  loadFulfillment?: (db: PrismaClient, now: Date) => Promise<FulfillmentEvidence>;
};

const exactTrue = (value: string | undefined): boolean => value?.trim().toLowerCase() === "true";

function intervalMs(raw: string | undefined, fallbackMs: number): number {
  if (raw == null || raw.trim() === "") return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallbackMs;
  const seconds = Math.trunc(parsed);
  return seconds < 15 || seconds > 3600 ? fallbackMs : seconds * 1000;
}

function environmentOf(env: NodeJS.ProcessEnv): OperationalHealthSnapshot["environment"] {
  const explicit = env.SA360_ENVIRONMENT?.trim().toLowerCase();
  if (explicit === "production" || explicit === "staging" || explicit === "development") return explicit;
  return env.NODE_ENV === "production" ? "production" : "development";
}

function stamp(now: Date): string {
  const iso = now.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}Z`;
}

function ev(source: string, observedAt: string | null, nowMs: number, basis: Evidence["basis"]): Evidence {
  return { source, observedAt, ageSeconds: evidenceAge(observedAt, nowMs), basis };
}

type Section<T> = { available: true; data: T } | { available: false; error: string };

function unverified(
  id: string,
  label: string,
  required: boolean,
  reason: UnverifiedReason,
  code: string,
  metrics: HealthComponent["metrics"] = {}
): HealthComponent {
  return component({ id, label, required, status: "UNVERIFIED", unverifiedReason: reason, reason: code, metrics });
}

function notApplicable(id: string, label: string, flag: string): HealthComponent {
  return component({ id, label, required: false, status: "NOT_APPLICABLE", reason: `flag_unset:${flag}` });
}

export async function buildOperationalHealthSnapshot(deps: BuildSnapshotDeps): Promise<OperationalHealthSnapshot> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const nowMs = now.getTime();
  const started = deps.startedAtMs ?? Date.now();
  const summaryLoader = deps.loadSummary ?? loadDeliveryDiagnosticsSummary;
  const workerLoader = deps.loadWorkerEvidence ?? readWorkerEvidence;
  const fulfillmentLoader =
    deps.loadFulfillment ?? ((db: PrismaClient, at: Date) => withReadOnlyDb(db, (tx) => loadFulfillmentEvidence(tx, at)));
  const collectorsFailed: string[] = [];
  const failed = (name: string) => {
    if (!collectorsFailed.includes(name)) collectorsFailed.push(name);
  };

  const summaryDeps = { db: deps.db, redis: deps.redis, readQueue: deps.readQueue, env, now };
  const [summary24, summary1h, workerEvidence, fulfillment] = await Promise.all([
    summaryLoader(summaryDeps, { window: "24h" }, { intakeActivityLookback: "window" }).catch(() => null),
    summaryLoader(summaryDeps, { window: "1h" }, { sections: ["intake"], intakeActivityLookback: "window" }).catch(() => null),
    workerLoader(deps.redis, now).catch((): WorkerEvidence => ({ available: false, error: "worker_evidence_unavailable" })),
    fulfillmentLoader(deps.db, now).then(
      (data): Section<FulfillmentEvidence> => ({ available: true, data }),
      (): Section<FulfillmentEvidence> => ({ available: false, error: "fulfillment_collector_failed" })
    ),
  ]);

  const section = <K extends "intake" | "sheets" | "ghl" | "infrastructure">(key: K, source: DeliveryDiagnosticsSummary | null) => {
    const value = source?.[key] as DeliveryDiagnosticsSummary[K] | undefined;
    if (!value || !value.available) {
      failed(`summary.${key}`);
      return { available: false as const, error: value && !value.available ? value.error : "summary_unavailable" };
    }
    return value;
  };
  const infraSection = section("infrastructure", summary24);
  const intakeSection = section("intake", summary24);
  const ghlSection = section("ghl", summary24);
  const sheetsSection = section("sheets", summary24);
  const intake1hSection = section("intake", summary1h);
  if (!workerEvidence.available) failed("worker_evidence");
  if (!fulfillment.available) failed("fulfillment");

  const ghlEnabled = isOngoingGhlServiceEnabled(env);
  const sheetsEnabled = exactTrue(env.SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED);
  const components: HealthComponent[] = [];

  // Infrastructure
  if (infraSection.available) {
    const infra = infraSection.data;
    components.push(
      component({
        id: "infra.postgres",
        label: "Postgres",
        required: true,
        status: infra.postgres.ok ? "VERIFIED_HEALTHY" : "CRITICAL",
        reason: infra.postgres.ok ? null : "postgres_unavailable",
        evidence: [ev("db:round_trip", infra.postgres.ok ? now.toISOString() : null, nowMs, "round_trip")],
        metrics: { latencyMs: infra.postgres.latencyMs },
      }),
      component({
        id: "infra.valkey",
        label: "Valkey",
        required: true,
        status: infra.valkey.ok ? "VERIFIED_HEALTHY" : "CRITICAL",
        reason: infra.valkey.ok ? null : "valkey_unavailable",
        evidence: [ev("valkey:ping", infra.valkey.ok ? now.toISOString() : null, nowMs, "round_trip")],
        metrics: { latencyMs: infra.valkey.latencyMs },
      })
    );
  } else {
    components.push(
      unverified("infra.postgres", "Postgres", true, "unavailable", infraSection.error),
      unverified("infra.valkey", "Valkey", true, "unavailable", infraSection.error)
    );
  }

  const infra = infraSection.available ? infraSection.data : null;
  const heartbeatRecord = workerEvidence.available ? workerEvidence.heartbeat : null;
  const heartbeat = classifyWorkerHeartbeat(heartbeatRecord, nowMs);

  // Worker process: instrumentation heartbeat first, BullMQ completion as the fallback evidence.
  if (heartbeat.state === "fresh") {
    components.push(
      component({
        id: "worker.process",
        label: "Worker process",
        required: true,
        status: "VERIFIED_HEALTHY",
        evidence: [ev("valkey:worker-heartbeat", heartbeat.lastBeatAt, nowMs, "heartbeat")],
        metrics: { heartbeatAgeSeconds: heartbeat.ageMs === null ? null : Math.round(heartbeat.ageMs / 1000) },
      })
    );
  } else if (heartbeat.state === "stale") {
    components.push(
      component({
        id: "worker.process",
        label: "Worker process",
        required: true,
        status: "CRITICAL",
        reason: "worker_heartbeat_stale",
        evidence: [ev("valkey:worker-heartbeat", heartbeat.lastBeatAt, nowMs, "heartbeat")],
        metrics: { heartbeatAgeSeconds: heartbeat.ageMs === null ? null : Math.round(heartbeat.ageMs / 1000) },
      })
    );
  } else if (infra) {
    const status = infra.worker.status;
    const lastDrain = infra.worker.drains
      .filter((drain) => drain.expectedByApiFlag && drain.lastCompletedAt)
      .map((drain) => drain.lastCompletedAt as string)
      .sort()
      .at(-1) ?? null;
    components.push(
      status === "ok"
        ? component({
            id: "worker.process",
            label: "Worker process",
            required: true,
            status: "VERIFIED_HEALTHY",
            reason: "inferred_from_completed_drain_job_no_heartbeat",
            evidence: [ev("bullmq:completed-drain", lastDrain, nowMs, "queue_state")],
          })
        : status === "stale"
          ? component({
              id: "worker.process",
              label: "Worker process",
              required: true,
              status: "CRITICAL",
              reason: "worker_drain_stale",
              evidence: [ev("bullmq:completed-drain", lastDrain, nowMs, "queue_state")],
            })
          : unverified("worker.process", "Worker process", true, status === "not_scheduled" ? "not_collected" : "unavailable", `no_heartbeat_${status}`)
    );
  } else {
    components.push(unverified("worker.process", "Worker process", true, "unavailable", "no_heartbeat_and_infrastructure_unreadable"));
  }

  // Drains
  const drainSpecs = [
    {
      drain: "ghl_association" as const,
      queue: "ghl-association-dispatch",
      id: "worker.drain.ghl",
      label: "GHL association drain",
      enabled: ghlEnabled,
      flag: "SA360_GHL_ONGOING_DELIVERY_ENABLED",
      cadenceMs: intervalMs(env.SA360_GHL_ASSOCIATION_DISPATCH_INTERVAL_SECONDS, 60_000),
    },
    {
      drain: "company_sheets" as const,
      queue: "company-sheets-dispatch",
      id: "worker.drain.sheets",
      label: "Company Sheets drain",
      enabled: sheetsEnabled,
      flag: "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED",
      cadenceMs: intervalMs(env.SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_INTERVAL_SECONDS, 60_000),
    },
  ];
  const snapshotDrains: SnapshotDrain[] = [];
  for (const spec of drainSpecs) {
    const evidence = workerEvidence.available ? workerEvidence.drains[spec.drain] : null;
    const state = evidence?.state ?? null;
    const verdict = classifyDrainLiveness({
      state,
      nowMs,
      cadenceMs: spec.cadenceMs,
      expectedEnabled: spec.enabled,
      hangThresholdMs: COMPANY_SHEETS_DISPATCH_HTTP_TIMEOUT_MS + 30_000,
    });
    const fallback = infra?.worker.drains.find((drain) => drain.queue === spec.queue) ?? null;
    const basis: SnapshotDrain["evidenceBasis"] =
      state && verdict.liveness !== "never_observed" ? "worker_instrumentation" : fallback?.lastCompletedAt ? "bullmq_completed_job" : "none";
    snapshotDrains.push({
      drain: spec.drain,
      expectedByApiFlag: spec.enabled,
      liveness: verdict.liveness,
      lastAttemptCompletedAt: state?.lastAttemptCompletedAt ?? null,
      lastAttemptAgeSeconds: verdict.lastCompletedAgeMs === null ? null : Math.round(verdict.lastCompletedAgeMs / 1000),
      lastSuccessAt: state?.lastSuccessAt ?? null,
      lastOutcome: state?.lastOutcome ?? null,
      consecutiveFailures: state?.consecutiveFailures ?? null,
      stalledJobs: state?.stalledJobs ?? null,
      evidenceBasis: basis,
      semantics: "drain_execution_only",
      window1h: evidence
        ? { ...pickDrainCounts(evidence.window1h.record), bucketsPresent: evidence.window1h.bucketsPresent, bucketsExpected: evidence.window1h.bucketsExpected }
        : null,
      window24h: evidence
        ? { ...pickDrainCounts(evidence.window24h.record), bucketsPresent: evidence.window24h.bucketsPresent, bucketsExpected: evidence.window24h.bucketsExpected }
        : null,
    });

    const metrics: HealthComponent["metrics"] = {
      expectedByApiFlag: spec.enabled,
      liveness: verdict.liveness,
      lastAttemptAgeSeconds: verdict.lastCompletedAgeMs === null ? null : Math.round(verdict.lastCompletedAgeMs / 1000),
      consecutiveFailures: state?.consecutiveFailures ?? null,
      stalledJobs: state?.stalledJobs ?? null,
    };
    if (!spec.enabled) {
      components.push(component({ id: spec.id, label: spec.label, required: false, status: "NOT_APPLICABLE", reason: `flag_unset:${spec.flag}`, metrics }));
      continue;
    }
    const instrumentationEvidence = [ev(`valkey:drain:${spec.drain}`, state?.lastAttemptCompletedAt ?? null, nowMs, "heartbeat")];
    switch (verdict.liveness) {
      case "healthy_active":
      case "healthy_idle":
        components.push(component({ id: spec.id, label: spec.label, required: true, status: "VERIFIED_HEALTHY", reason: `drain_${verdict.liveness}`, evidence: instrumentationEvidence, metrics }));
        continue;
      case "failing":
        components.push(
          component({
            id: spec.id,
            label: spec.label,
            required: true,
            status: (state?.consecutiveFailures ?? 0) >= FAILURES_BEFORE_CRITICAL ? "CRITICAL" : "WARNING",
            reason: `drain_failing:${state?.lastOutcome ?? "unknown"}`,
            evidence: instrumentationEvidence,
            metrics,
          })
        );
        continue;
      case "stalled":
      case "stuck_in_flight":
        components.push(component({ id: spec.id, label: spec.label, required: true, status: "CRITICAL", reason: `drain_${verdict.liveness}`, evidence: instrumentationEvidence, metrics }));
        continue;
      case "skipped":
        components.push(component({ id: spec.id, label: spec.label, required: true, status: "WARNING", reason: `drain_skipped:${state?.lastOutcome ?? "unknown"}`, evidence: instrumentationEvidence, metrics }));
        continue;
      default:
        break;
    }
    // never_observed: fall back to the BullMQ completed-drain evidence the API already reads.
    const fallbackEvidence = [ev(`bullmq:${spec.queue}`, fallback?.lastCompletedAt ?? null, nowMs, "queue_state")];
    if (fallback?.status === "ok") {
      components.push(component({ id: spec.id, label: spec.label, required: true, status: "VERIFIED_HEALTHY", reason: "completed_drain_job_no_instrumentation", evidence: fallbackEvidence, metrics }));
    } else if (fallback?.status === "stale") {
      components.push(component({ id: spec.id, label: spec.label, required: true, status: "CRITICAL", reason: "drain_job_stale", evidence: fallbackEvidence, metrics }));
    } else {
      components.push(unverified(spec.id, spec.label, true, workerEvidence.available ? "not_collected" : "unavailable", `drain_${fallback?.status ?? "unreadable"}`, metrics));
    }
  }

  // Queues
  const queues = infra
    ? infra.queues.slice(0, MAX_QUEUES).map((queue) => ({
        queue: queue.queue,
        available: queue.available,
        waiting: queue.waiting,
        active: queue.active,
        delayed: queue.delayed,
        failed: queue.failed,
        stalledCandidates: queue.stalledCandidates,
        oldestWaitingAgeSeconds: queue.oldestWaitingAgeSeconds,
      }))
    : [];
  if (!infra) {
    components.push(unverified("queues.health", "Queues", true, "unavailable", "infrastructure_unreadable"));
  } else if (!infra.valkey.ok || queues.length === 0) {
    components.push(unverified("queues.health", "Queues", true, "unavailable", "queues_unreadable"));
  } else if (queues.some((queue) => !queue.available)) {
    components.push(
      component({
        id: "queues.health",
        label: "Queues",
        required: true,
        status: "UNVERIFIED",
        unverifiedReason: "unavailable",
        reason: `queue_unreadable:${queues.filter((queue) => !queue.available).map((queue) => queue.queue).join(",")}`,
      })
    );
  } else {
    const stalled = queues.reduce((total, queue) => total + queue.stalledCandidates, 0);
    const failedJobs = queues.reduce((total, queue) => total + queue.failed, 0);
    components.push(
      component({
        id: "queues.health",
        label: "Queues",
        required: true,
        status: stalled > 0 || failedJobs > 0 ? "WARNING" : "VERIFIED_HEALTHY",
        reason: stalled > 0 ? "stalled_candidates_present" : failedJobs > 0 ? "failed_jobs_retained" : null,
        evidence: [ev("bullmq:counts", now.toISOString(), nowMs, "queue_state")],
        metrics: { stalledCandidates: stalled, failedJobsRetained: failedJobs },
      })
    );
  }

  // Intake
  const intake = buildIntake(intakeSection, intake1hSection, nowMs);
  for (const source of intake.bySource) {
    components.push(
      component({
        id: `intake.${source.provider}.${source.source}`.slice(0, 96),
        label: `Intake ${source.provider}/${source.source}`,
        required: false,
        status: source.status,
        unverifiedReason: source.unverifiedReason,
        reason: source.status === "WARNING" ? "intake_rejections_or_delivery_failures" : source.status === "UNVERIFIED" ? "no_receipt_in_last_hour_no_baseline" : null,
        evidence: [ev("db:SourceLeadEvent", source.lastReceivedAt, nowMs, "receipt")],
        metrics: { received24h: source.received24h, received1h: source.received1h, rejected24h: source.rejected24h },
      })
    );
  }
  if (!intakeSection.available) components.push(unverified("intake.sa360_received", "Lead intake", false, "unavailable", intakeSection.error));

  // Delivery
  const delivery: SnapshotDelivery[] = [];
  const ghlDelivery = buildGhlDelivery(ghlSection, ghlEnabled, nowMs);
  delivery.push(ghlDelivery.delivery);
  components.push(ghlDelivery.component);
  const sheetsDelivery = buildSheetsDelivery(sheetsSection, sheetsEnabled, nowMs);
  delivery.push(sheetsDelivery.delivery);
  components.push(sheetsDelivery.component);

  const webhookOn = exactTrue(env.SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED);
  const smsOn = exactTrue(env.SA360_GHL_LEAD_NOTICE_ENABLED);
  const laneNotCollected = (
    destination: SnapshotDelivery["destination"],
    enabled: boolean | null,
    id: string,
    label: string,
    flag: string | null
  ) => {
    const status: HealthStatus = flag && enabled === false ? "NOT_APPLICABLE" : "UNVERIFIED";
    delivery.push({
      destination,
      enabled,
      eligibleCohort: null,
      liveAttempts: null,
      canonicalSuccess: null,
      acceptedNotProven: null,
      failures: { retryable: null, terminal: null, uncertain: null, credential: null },
      pendingOverdue: null,
      oldestPendingAgeSeconds: null,
      nonLive: {},
      truncated: false,
      status,
      ...(status === "UNVERIFIED" ? { unverifiedReason: "not_collected" as const } : {}),
    });
    components.push(
      status === "NOT_APPLICABLE" && flag
        ? notApplicable(id, label, flag)
        : unverified(id, label, false, "not_collected", "collector_not_implemented_in_v1")
    );
  };
  laneNotCollected("external_webhook", webhookOn, "delivery.external_webhook", "External webhook delivery", "SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED");
  laneNotCollected("sms", smsOn, "delivery.sms", "SMS lead notices", "SA360_GHL_LEAD_NOTICE_ENABLED");
  laneNotCollected("lf2", null, "delivery.lf2", "LF2 fulfillment delivery", null);

  // Data integrity
  components.push(
    component({
      id: "integrity.mapping_completeness",
      label: "Mapping completeness",
      required: false,
      status: "UNVERIFIED",
      unverifiedReason: "not_collected",
      reason: "raw_payload_exception_not_approved",
    })
  );
  const sheetsReceipts = sheetsSection.available ? sheetsSection.data : null;
  if (!sheetsEnabled) {
    components.push(notApplicable("integrity.sheets_receipts", "Sheets receipt integrity", "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED"));
  } else if (!sheetsReceipts) {
    components.push(unverified("integrity.sheets_receipts", "Sheets receipt integrity", true, "unavailable", "sheets_section_unavailable"));
  } else {
    const receipts = sheetsReceipts.receipts;
    components.push(
      receipts.missingProof > 0
        ? component({
            id: "integrity.sheets_receipts",
            label: "Sheets receipt integrity",
            required: true,
            status: "CRITICAL",
            reason: "succeeded_job_missing_durable_rows",
            evidence: [ev("db:CompanySheetsDeliveryJob", now.toISOString(), nowMs, "receipt")],
            metrics: { evaluated: receipts.evaluated, missingProof: receipts.missingProof },
          })
        : receipts.evaluated === 0
          ? unverified("integrity.sheets_receipts", "Sheets receipt integrity", true, "no_traffic_in_window", "no_receipts_to_evaluate")
          : receipts.truncated
            ? unverified("integrity.sheets_receipts", "Sheets receipt integrity", true, "truncated", "receipt_evaluation_truncated", { evaluated: receipts.evaluated })
            : component({
                id: "integrity.sheets_receipts",
                label: "Sheets receipt integrity",
                required: true,
                status: "VERIFIED_HEALTHY",
                evidence: [ev("db:CompanySheetsDeliveryJob", sheetsReceipts.lastSuccessfulDeliveryAt, nowMs, "receipt")],
                metrics: { evaluated: receipts.evaluated, verifiedWithDurableRows: receipts.verifiedWithDurableRows },
              })
    );
  }

  // Aged fulfillment
  const fulfillmentBlock = buildFulfillment(fulfillment, nowMs);
  components.push(fulfillmentBlock.component);

  // Security and rollout
  const keyPolicy = evaluateDiagnosticsKeyPolicy(env);
  components.push(
    keyPolicy.usable
      ? component({
          id: "security.diagnostics_credential",
          label: "Scoped diagnostics credential",
          required: false,
          status: "VERIFIED_HEALTHY",
          reason: "credential_configured_and_distinct",
          evidence: [ev("config:api_env", now.toISOString(), nowMs, "config")],
        })
      : notApplicable("security.diagnostics_credential", "Scoped diagnostics credential", DIAGNOSTICS_KEY_ENV)
  );

  const generatedAt = now.toISOString();
  const freshnessSeconds = OPS_HEALTH_DEFAULT_FRESHNESS_SECONDS;
  const build = getBuildVersionInfo();
  const environment = environmentOf(env);
  const workerCommit = heartbeatRecord?.commit ?? null;
  const unverifiedIds = components.filter((item) => item.status === "UNVERIFIED").map((item) => item.id);
  const partial = collectorsFailed.length > 0;
  const snapshot: OperationalHealthSnapshot = {
    schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
    schemaVersion: OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: `hs_${stamp(now)}_${environment}_${build.commitShort?.slice(0, 7) ?? "unknown"}`,
    reportingWindowId: null,
    environment,
    generatedAt,
    validUntil: new Date(nowMs + freshnessSeconds * 1000).toISOString(),
    freshnessSeconds,
    partial,
    generator: { service: "sa360-api", commitSha: build.commitSha, durationMs: Date.now() - started, collectorsFailed },
    windows: {
      primary: { key: "24h", from: new Date(nowMs - 24 * 3_600_000).toISOString(), to: generatedAt },
      short: { key: "1h", from: new Date(nowMs - 3_600_000).toISOString(), to: generatedAt },
    },
    overall: computeOverall(components),
    deployments: {
      api: { commitSha: build.commitSha, buildSource: build.source, uptimeSeconds: Math.round(process.uptime()) },
      worker: {
        commitSha: workerCommit,
        startedAt: heartbeatRecord?.startedAt ?? null,
        basis: heartbeatRecord ? "heartbeat" : "unavailable",
      },
      skew:
        build.commitSha && workerCommit
          ? !(build.commitSha.toLowerCase().startsWith(workerCommit) || workerCommit.startsWith(build.commitSha.toLowerCase()))
          : null,
    },
    components,
    workers: {
      heartbeat: { lastSeenAt: heartbeat.lastBeatAt, ageSeconds: heartbeat.ageMs === null ? null : Math.round(heartbeat.ageMs / 1000), state: heartbeat.state },
      drains: snapshotDrains,
    },
    queues,
    intake,
    delivery,
    dataIntegrity: {
      mappingCompleteness: { status: "UNVERIFIED", unverifiedReason: "not_collected", reason: "raw_payload_exception_not_approved" },
      sheetsReceiptsMissingProof: sheetsReceipts ? sheetsReceipts.receipts.missingProof : null,
      ghlSettledWithoutRunUnexplained: ghlSection.available ? (ghlSection.data.windowFlow.byClass.settled_without_run_unexplained ?? 0) : null,
    },
    fulfillment: fulfillmentBlock.block,
    security: {
      rolloutFlags: collectRolloutFlags(env),
      diagnosticsCredential: { configured: Boolean(env[DIAGNOSTICS_KEY_ENV]?.trim()), usable: keyPolicy.usable },
      snapshotCollectionEnabled: exactTrue(env[OPS_HEALTH_SNAPSHOT_FLAG]),
      authContract: {
        header: "x-sa360-diagnostics-key",
        routes: DIAGNOSTICS_ROUTE_ALLOWLIST.map((grant) => `${grant.method} ${grant.pattern}`),
      },
    },
    coverage: {
      statements: [
        ...COVERAGE_STATEMENTS,
        "Windows are 24h and 1h only. The 1h window covers intake counts and worker drain buckets. Delivery classification, Sheets receipts, and fulfillment use the 24h window or current open work.",
        "Intake lists only sources with at least one receipt in the 24h window. A source that sent nothing is absent, and absence is not evidence of health. No expected-volume baseline exists yet, so per-source intake never rolls up into the overall status.",
        "A completed drain means the drain request ran. It does not show that any lead reached a customer.",
        "Mapping completeness needs stored raw payloads and is UNVERIFIED until a separate authorization exception is approved.",
        "Allocation staleness is not collected. LeadAllocation has no status-leading index, so the query would scan the table.",
        "External webhook, SMS notice, and LF2 delivery lanes are not collected in schema 1.0.0.",
      ],
      unverifiedComponents: unverifiedIds,
      staleComponents: [],
    },
    redaction: { consumerFieldsIncluded: false, credentialsIncluded: false, storedBodiesIncluded: false, freeTextSanitized: true },
  };

  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized) > OPS_HEALTH_MAX_SNAPSHOT_BYTES) throw new Error("snapshot_too_large");
  const hits = scanForSensitiveContent(serialized);
  if (hits.length > 0) throw new Error(`snapshot_redaction_blocked:${hits.join(",")}`);
  return snapshot;

  function pickDrainCounts(record: { attempts: number; ok: number; failed: number; skipped: number }) {
    return { attempts: record.attempts, ok: record.ok, failed: record.failed, skipped: record.skipped };
  }
}

function buildIntake(
  intake24: Section<import("../delivery-diagnostics/intake-health.js").IntakeHealth>,
  intake1h: Section<import("../delivery-diagnostics/intake-health.js").IntakeHealth>,
  nowMs: number
): OperationalHealthSnapshot["intake"] {
  const note =
    "Counts are what SA360 received. Source and canonical lead counts are never summed, and no independent source total exists.";
  if (!intake24.available) return { bySource: [], independentSourceTotals: "unavailable", countingNote: note };
  const hour = new Map<string, number>();
  if (intake1h.available) for (const row of intake1h.data.sources) hour.set(`${row.sourceProvider}|${row.sourceSystem}`, row.received);
  const lastBySource = new Map<string, string>();
  for (const row of intake24.data.lastActivityBySource) lastBySource.set(`${row.sourceProvider}|${row.sourceSystem}`, row.lastReceivedAt);
  const sources: SnapshotIntakeSource[] = intake24.data.sources.slice(0, MAX_INTAKE_SOURCES).map((row) => {
    const key = `${row.sourceProvider}|${row.sourceSystem}`;
    const received1h = intake1h.available ? (hour.get(key) ?? 0) : null;
    const rejected = row.byStatus.rejected ?? 0;
    const deliveryFailed = row.byStatus.delivery_failed ?? 0;
    const lastReceivedAt = lastBySource.get(key) ?? row.lastReceivedAtInWindow;
    const minutesSinceLast = lastReceivedAt ? Math.max(0, Math.round((nowMs - Date.parse(lastReceivedAt)) / 60_000)) : null;
    let status: HealthStatus;
    let unverifiedReason: UnverifiedReason | undefined;
    if (deliveryFailed > 0 || (row.received >= 10 && rejected / row.received >= 0.5)) status = "WARNING";
    else if (received1h !== null && received1h > 0) status = "VERIFIED_HEALTHY";
    else {
      status = "UNVERIFIED";
      unverifiedReason = received1h === null ? "unavailable" : "no_traffic_in_window";
    }
    return {
      provider: row.sourceProvider,
      source: row.sourceSystem,
      received24h: row.received,
      received1h,
      accepted24h: row.received - rejected,
      rejected24h: rejected,
      duplicate24h: row.byStatus.duplicate_blocked ?? 0,
      unmatched24h: row.byStatus.routing_unmatched ?? 0,
      needsReview24h: row.byStatus.needs_review ?? 0,
      deliveryFailed24h: deliveryFailed,
      lastReceivedAt,
      minutesSinceLast,
      expected: { basis: "none", low: null, high: null },
      status,
      ...(unverifiedReason ? { unverifiedReason } : {}),
    };
  });
  return { bySource: sources, independentSourceTotals: "unavailable", countingNote: note };
}

function buildGhlDelivery(
  section: Section<import("../delivery-diagnostics/ghl-health.js").GhlHealth>,
  enabled: boolean,
  nowMs: number
): { delivery: SnapshotDelivery; component: HealthComponent } {
  const id = "delivery.ghl";
  const label = "GHL association delivery";
  const base = {
    destination: "ghl" as const,
    enabled,
    failures: { retryable: null, terminal: null, uncertain: null, credential: null },
  };
  if (!enabled) {
    return {
      delivery: { ...base, eligibleCohort: null, liveAttempts: null, canonicalSuccess: null, acceptedNotProven: null, pendingOverdue: null, oldestPendingAgeSeconds: null, nonLive: {}, truncated: false, status: "NOT_APPLICABLE" },
      component: notApplicable(id, label, "SA360_GHL_ONGOING_DELIVERY_ENABLED"),
    };
  }
  if (!section.available) {
    return {
      delivery: { ...base, eligibleCohort: null, liveAttempts: null, canonicalSuccess: null, acceptedNotProven: null, pendingOverdue: null, oldestPendingAgeSeconds: null, nonLive: {}, truncated: false, status: "UNVERIFIED", unverifiedReason: "unavailable" },
      component: unverified(id, label, true, "unavailable", section.error),
    };
  }
  const flow = section.data.windowFlow;
  const by = flow.byClass;
  const n = (key: keyof typeof by) => by[key] ?? 0;
  const critical = n("terminal_required_step_failure") + n("contact_delivered_required_workflow_incomplete") + n("contact_not_verified") + n("held_uncertain");
  const warning = n("pending_overdue") + n("held_stale_executing") + n("retryable_failure") + n("settled_without_run_unexplained");
  const nonLiveTotal = Object.values(flow.intentionalNonDelivery).reduce((total, value) => total + value, 0) + n("intentional_non_delivery");
  const lastVerified = flow.lastVerifiedContactCompletedAt;
  const metrics: HealthComponent["metrics"] = {
    intendedDeliveries: flow.intendedDeliveries,
    evaluated: flow.evaluated,
    canonicalDeliveries: flow.canonicalDeliveries,
    contactVerified: flow.verifiedContactFulfillment,
    partialOrIncomplete: n("contact_delivered_required_workflow_incomplete"),
    workflowRequirementUnrecorded: n("contact_delivered_workflow_requirement_unrecorded"),
    optionalWarnings: n("delivered_optional_warnings"),
    oldestPendingAgeSeconds: section.data.openWork.oldestPendingAgeSeconds,
    classificationBasis: "canonicalGhlDelivery",
  };
  let status: HealthStatus;
  let reason: string | null = null;
  let unverifiedReason: UnverifiedReason | undefined;
  if (critical > 0) {
    status = "CRITICAL";
    reason = "required_delivery_failure_or_uncertain";
  } else if (warning > 0) {
    status = "WARNING";
    reason = "delivery_attention_items";
  } else if (flow.intendedDeliveries > 0 && nonLiveTotal >= flow.intendedDeliveries) {
    status = "NOT_APPLICABLE";
    reason = "all_deliveries_intentionally_non_live";
  } else if (flow.canonicalDeliveries > 0 && lastVerified) {
    if (flow.truncated) {
      status = "UNVERIFIED";
      unverifiedReason = "truncated";
      reason = "classification_truncated";
    } else {
      status = "VERIFIED_HEALTHY";
    }
  } else {
    status = "UNVERIFIED";
    unverifiedReason = "no_traffic_in_window";
    reason = "no_canonical_delivery_in_window";
  }
  const delivery: SnapshotDelivery = {
    ...base,
    eligibleCohort: flow.intendedDeliveries,
    liveAttempts: null,
    canonicalSuccess: flow.canonicalDeliveries,
    acceptedNotProven: null,
    failures: {
      retryable: n("retryable_failure"),
      terminal: n("terminal_required_step_failure") + n("contact_not_verified"),
      uncertain: n("held_uncertain") + n("held_stale_executing"),
      credential: null,
    },
    pendingOverdue: n("pending_overdue"),
    oldestPendingAgeSeconds: section.data.openWork.oldestPendingAgeSeconds,
    nonLive: { ...flow.intentionalNonDelivery, duplicateSkipped: n("duplicate_skipped") },
    requiredOperations: {
      workflowIncomplete: n("contact_delivered_required_workflow_incomplete"),
      workflowRequirementUnrecorded: n("contact_delivered_workflow_requirement_unrecorded"),
    },
    truncated: flow.truncated,
    status,
    ...(unverifiedReason ? { unverifiedReason } : {}),
  };
  return {
    delivery,
    component: component({
      id,
      label,
      required: true,
      status,
      unverifiedReason,
      reason,
      evidence: [ev("db:GhlLiveDeliveryRun", lastVerified, nowMs, "receipt")],
      metrics,
    }),
  };
}

function buildSheetsDelivery(
  section: Section<import("../delivery-diagnostics/sheets-health.js").SheetsHealth>,
  enabled: boolean,
  nowMs: number
): { delivery: SnapshotDelivery; component: HealthComponent } {
  const id = "delivery.google_sheets";
  const label = "Company Google Sheets delivery";
  const empty = {
    destination: "google_sheets" as const,
    enabled,
    eligibleCohort: null,
    liveAttempts: null,
    canonicalSuccess: null,
    acceptedNotProven: null,
    failures: { retryable: null, terminal: null, uncertain: null, credential: null },
    pendingOverdue: null,
    oldestPendingAgeSeconds: null,
    nonLive: {},
    truncated: false,
  };
  if (!enabled) {
    return { delivery: { ...empty, status: "NOT_APPLICABLE" }, component: notApplicable(id, label, "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED") };
  }
  if (!section.available) {
    return { delivery: { ...empty, status: "UNVERIFIED", unverifiedReason: "unavailable" }, component: unverified(id, label, true, "unavailable", section.error) };
  }
  const data = section.data;
  const open = data.openWork;
  const stalePending = open.oldestPendingIntentAgeSeconds !== null && open.oldestPendingIntentAgeSeconds > STALE_PENDING_INTENT_SECONDS;
  const critical = data.receipts.missingProof + open.uncertainJobs;
  const warning = open.retryableJobs + (stalePending ? open.pendingIntents : 0);
  let status: HealthStatus;
  let reason: string | null = null;
  let unverifiedReason: UnverifiedReason | undefined;
  if (critical > 0) {
    status = "CRITICAL";
    reason = data.receipts.missingProof > 0 ? "succeeded_job_missing_durable_rows" : "uncertain_job";
  } else if (warning > 0) {
    status = "WARNING";
    reason = "sheets_open_work_attention";
  } else if (data.receipts.verifiedWithDurableRows > 0 && data.lastSuccessfulDeliveryAt) {
    if (data.receipts.truncated) {
      status = "UNVERIFIED";
      unverifiedReason = "truncated";
      reason = "receipt_evaluation_truncated";
    } else {
      status = "VERIFIED_HEALTHY";
    }
  } else {
    status = "UNVERIFIED";
    unverifiedReason = "no_traffic_in_window";
    reason = "no_verified_sheets_delivery_in_window";
  }
  const delivery: SnapshotDelivery = {
    ...empty,
    eligibleCohort: data.windowFlow.intendedDeliveries,
    canonicalSuccess: data.receipts.verifiedWithDurableRows,
    failures: { retryable: open.retryableJobs, terminal: null, uncertain: open.uncertainJobs, credential: null },
    pendingOverdue: stalePending ? open.pendingIntents : 0,
    oldestPendingAgeSeconds: open.oldestPendingIntentAgeSeconds,
    nonLive: { expectedHolds: data.windowFlow.expectedHolds },
    truncated: data.receipts.truncated,
    status,
    ...(unverifiedReason ? { unverifiedReason } : {}),
  };
  return {
    delivery,
    component: component({
      id,
      label,
      required: true,
      status,
      unverifiedReason,
      reason,
      evidence: [ev("db:CompanySheetsDeliveryJob", data.lastSuccessfulDeliveryAt, nowMs, "receipt")],
      metrics: {
        intendedDeliveries: data.windowFlow.intendedDeliveries,
        verifiedWithDurableRows: data.receipts.verifiedWithDurableRows,
        missingProof: data.receipts.missingProof,
        uncertainJobs: open.uncertainJobs,
        retryableJobs: open.retryableJobs,
        classificationBasis: "canonicalCompanySheetsDelivery",
      },
    }),
  };
}

function buildFulfillment(
  section: Section<FulfillmentEvidence>,
  nowMs: number
): { block: OperationalHealthSnapshot["fulfillment"]; component: HealthComponent } {
  const id = "fulfillment.aged";
  const label = "Aged fulfillment";
  const empty: OperationalHealthSnapshot["fulfillment"] = {
    collected: false,
    outbox: { pending: null, overdue: null, retryableFailure: null, terminalFailure: null, oldestPendingAgeSeconds: null },
    inventory: { reserved: null, oldestReservedAgeSeconds: null },
    ordersActive: null,
    allocationsReservedStale: null,
    allocationsNote: "no_supporting_index_requires_migration",
    status: "UNVERIFIED",
    unverifiedReason: "unavailable",
  };
  if (!section.available) return { block: empty, component: unverified(id, label, true, "collector_failed", section.error) };
  const data = section.data;
  const oldestPendingAge = evidenceAge(data.outbox.oldestPendingAvailableAt, nowMs);
  const status: HealthStatus = data.outbox.terminalFailure > 0 || data.outbox.overdue > 0 ? "WARNING" : "VERIFIED_HEALTHY";
  const reason = data.outbox.terminalFailure > 0 ? "outbox_terminal_failures_open" : data.outbox.overdue > 0 ? "outbox_overdue_work" : null;
  return {
    block: {
      collected: true,
      outbox: {
        pending: data.outbox.pending,
        overdue: data.outbox.overdue,
        retryableFailure: data.outbox.retryableFailure,
        terminalFailure: data.outbox.terminalFailure,
        oldestPendingAgeSeconds: oldestPendingAge,
      },
      inventory: { reserved: data.inventory.reserved, oldestReservedAgeSeconds: evidenceAge(data.inventory.oldestReservedAt, nowMs) },
      ordersActive: data.ordersActive,
      allocationsReservedStale: null,
      allocationsNote: "no_supporting_index_requires_migration",
      status,
    },
    component: component({
      id,
      label,
      required: true,
      status,
      reason,
      evidence: [ev("db:FulfillmentOutbox", new Date(nowMs).toISOString(), nowMs, "queue_state")],
      metrics: {
        outboxPending: data.outbox.pending,
        outboxOverdue: data.outbox.overdue,
        outboxRetryableFailure: data.outbox.retryableFailure,
        outboxTerminalFailure: data.outbox.terminalFailure,
        inventoryReserved: data.inventory.reserved,
        ordersActive: data.ordersActive,
      },
    }),
  };
}
