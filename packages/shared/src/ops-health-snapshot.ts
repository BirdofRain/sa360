/**
 * Operational health snapshot contract, version 1 (O01).
 *
 * One versioned shape that the API builds, Valkey caches, and consumers read.
 * Status vocabulary and roll-up follow docs/operations/o01 (PR #404 section 5):
 * healthy needs fresh positive evidence; missing, stale, or failed evidence is
 * UNVERIFIED and is never healthy and never zero.
 */

export const OPS_HEALTH_SNAPSHOT_SCHEMA = "sa360.ops.health-snapshot" as const;
export const OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION = "1.0.0" as const;
export const OPS_HEALTH_SNAPSHOT_FLAG = "SA360_OPS_HEALTH_SNAPSHOT_ENABLED";
export const OPS_HEALTH_SNAPSHOT_INTERVAL_FLAG = "SA360_OPS_HEALTH_SNAPSHOT_INTERVAL_SECONDS";
export const OPS_HEALTH_DEFAULT_FRESHNESS_SECONDS = 900;
export const OPS_HEALTH_MAX_SNAPSHOT_BYTES = 256 * 1024;

export const OPS_HEALTH_SNAPSHOT_QUEUE = "ops-health-snapshot";
export const OPS_HEALTH_SNAPSHOT_JOB = "collect-ops-health-snapshot";
export const OPS_HEALTH_SNAPSHOT_JOB_ID = "ops-health-snapshot-singleton";
export const OPS_HEALTH_COLLECT_PATH = "/admin/v1/operational-health/internal/collect";
export const OPS_HEALTH_SNAPSHOT_PATH = "/admin/v1/operational-health/snapshot";

export type HealthStatus = "VERIFIED_HEALTHY" | "WARNING" | "CRITICAL" | "NOT_APPLICABLE" | "UNVERIFIED";

export type UnverifiedReason =
  | "stale"
  | "unavailable"
  | "collector_failed"
  | "truncated"
  | "no_traffic_in_window"
  | "access_denied"
  | "not_collected";

export type EvidenceBasis = "receipt" | "round_trip" | "heartbeat" | "queue_state" | "config" | "inferred";

export type Evidence = {
  source: string;
  observedAt: string | null;
  ageSeconds: number | null;
  basis: EvidenceBasis;
};

export type MetricValue = number | string | boolean | null;

export type HealthComponent = {
  id: string;
  label: string;
  required: boolean;
  status: HealthStatus;
  unverifiedReason?: UnverifiedReason;
  /** A machine code, never provider text. */
  reason: string | null;
  evidence: Evidence[];
  metrics: Record<string, MetricValue>;
};

export type DrainWindowCounts = { attempts: number; ok: number; failed: number; skipped: number; bucketsPresent: number; bucketsExpected: number };

export type SnapshotDrain = {
  drain: "ghl_association" | "company_sheets";
  expectedByApiFlag: boolean;
  liveness: string;
  lastAttemptCompletedAt: string | null;
  lastAttemptAgeSeconds: number | null;
  lastSuccessAt: string | null;
  lastOutcome: string | null;
  consecutiveFailures: number | null;
  stalledJobs: number | null;
  evidenceBasis: "worker_instrumentation" | "bullmq_completed_job" | "none";
  /** A completed drain is not customer delivery success. */
  semantics: "drain_execution_only";
  window1h: DrainWindowCounts | null;
  window24h: DrainWindowCounts | null;
};

export type SnapshotQueue = {
  queue: string;
  available: boolean;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  stalledCandidates: number;
  oldestWaitingAgeSeconds: number | null;
};

export type SnapshotIntakeSource = {
  provider: string;
  source: string;
  received24h: number;
  received1h: number | null;
  accepted24h: number;
  rejected24h: number;
  duplicate24h: number;
  unmatched24h: number;
  needsReview24h: number;
  deliveryFailed24h: number;
  lastReceivedAt: string | null;
  minutesSinceLast: number | null;
  expected: { basis: "none"; low: null; high: null };
  status: HealthStatus;
  unverifiedReason?: UnverifiedReason;
};

export type SnapshotDelivery = {
  destination: "ghl" | "google_sheets" | "external_webhook" | "sms" | "lf2";
  enabled: boolean | null;
  eligibleCohort: number | null;
  liveAttempts: number | null;
  canonicalSuccess: number | null;
  acceptedNotProven: number | null;
  failures: { retryable: number | null; terminal: number | null; uncertain: number | null; credential: number | null };
  pendingOverdue: number | null;
  oldestPendingAgeSeconds: number | null;
  nonLive: Record<string, number>;
  requiredOperations?: { workflowIncomplete: number; workflowRequirementUnrecorded: number };
  truncated: boolean;
  status: HealthStatus;
  unverifiedReason?: UnverifiedReason;
};

export type SnapshotRolloutFlag = {
  key: string;
  scope: "api";
  value: "true" | "false" | "unset" | "other" | "disabled" | "simulate" | "readonly_probe" | "live_blocked" | "live_canary";
};

export type OperationalHealthSnapshot = {
  schema: typeof OPS_HEALTH_SNAPSHOT_SCHEMA;
  schemaVersion: typeof OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION;
  snapshotId: string;
  reportingWindowId: string | null;
  environment: "production" | "staging" | "development";
  generatedAt: string;
  validUntil: string;
  freshnessSeconds: number;
  partial: boolean;
  generator: { service: "sa360-api"; commitSha: string | null; durationMs: number; collectorsFailed: string[] };
  windows: {
    primary: { key: "24h"; from: string; to: string };
    short: { key: "1h"; from: string; to: string };
  };
  overall: { status: HealthStatus; criticalCount: number; warningCount: number; unverifiedCount: number };
  deployments: {
    api: { commitSha: string | null; buildSource: string | null; uptimeSeconds: number };
    worker: { commitSha: string | null; startedAt: string | null; basis: "heartbeat" | "unavailable" };
    skew: boolean | null;
  };
  components: HealthComponent[];
  workers: {
    heartbeat: { lastSeenAt: string | null; ageSeconds: number | null; state: "fresh" | "stale" | "missing" };
    drains: SnapshotDrain[];
  };
  queues: SnapshotQueue[];
  intake: { bySource: SnapshotIntakeSource[]; independentSourceTotals: "unavailable"; countingNote: string };
  delivery: SnapshotDelivery[];
  dataIntegrity: {
    mappingCompleteness: { status: "UNVERIFIED"; unverifiedReason: "not_collected"; reason: "raw_payload_exception_not_approved" };
    sheetsReceiptsMissingProof: number | null;
    ghlSettledWithoutRunUnexplained: number | null;
  };
  fulfillment: {
    collected: boolean;
    outbox: { pending: number | null; overdue: number | null; retryableFailure: number | null; terminalFailure: number | null; oldestPendingAgeSeconds: number | null };
    inventory: { reserved: number | null; oldestReservedAgeSeconds: number | null };
    ordersActive: number | null;
    allocationsReservedStale: null;
    allocationsNote: "no_supporting_index_requires_migration";
    status: HealthStatus;
    unverifiedReason?: UnverifiedReason;
  };
  security: {
    rolloutFlags: SnapshotRolloutFlag[];
    diagnosticsCredential: { configured: boolean; usable: boolean };
    snapshotCollectionEnabled: boolean;
    authContract: { header: "x-sa360-diagnostics-key"; routes: string[] };
  };
  coverage: { statements: string[]; unverifiedComponents: string[]; staleComponents: string[] };
  redaction: { consumerFieldsIncluded: false; credentialsIncluded: false; storedBodiesIncluded: false; freeTextSanitized: true };
};

export type SnapshotFreshnessState = "current" | "expired" | "missing" | "unreadable";

export type SnapshotCollectionAttempt = {
  lastAttemptAt: string | null;
  lastOutcome: "success" | "failed" | "partial" | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureCode: string | null;
  consecutiveFailures: number;
  lastDurationMs: number | null;
  lastSnapshotId: string | null;
  lastOverlapSkippedAt: string | null;
};

export type SnapshotEnvelope = {
  ok: true;
  schema: typeof OPS_HEALTH_SNAPSHOT_SCHEMA;
  freshness: {
    state: SnapshotFreshnessState;
    ageSeconds: number | null;
    validUntil: string | null;
    collectionEnabled: boolean;
    lastSuccessfulCollectionAt: string | null;
    lastAttemptedCollectionAt: string | null;
    lastAttemptOutcome: SnapshotCollectionAttempt["lastOutcome"];
    lastFailureCode: string | null;
    consecutiveFailures: number;
    servedAs: "current" | "historical_expired" | "none";
  };
  snapshot: OperationalHealthSnapshot | null;
};

export function computeOverall(components: HealthComponent[]): OperationalHealthSnapshot["overall"] {
  const required = components.filter((component) => component.required && component.status !== "NOT_APPLICABLE");
  const count = (status: HealthStatus) => required.filter((component) => component.status === status).length;
  const criticalCount = count("CRITICAL");
  const warningCount = count("WARNING");
  const unverifiedCount = count("UNVERIFIED");
  const status: HealthStatus =
    criticalCount > 0
      ? "CRITICAL"
      : warningCount > 0
        ? "WARNING"
        : unverifiedCount > 0 || required.length === 0
          ? "UNVERIFIED"
          : "VERIFIED_HEALTHY";
  return { status, criticalCount, warningCount, unverifiedCount };
}

/** Component builders enforce the contract rules at construction time. */
export function evidenceAge(observedAt: string | null, nowMs: number): number | null {
  if (!observedAt) return null;
  const parsed = Date.parse(observedAt);
  return Number.isFinite(parsed) ? Math.max(0, Math.round((nowMs - parsed) / 1000)) : null;
}

export function component(input: Omit<HealthComponent, "evidence" | "metrics" | "reason"> & Partial<Pick<HealthComponent, "evidence" | "metrics" | "reason">>): HealthComponent {
  const built: HealthComponent = {
    ...input,
    reason: input.reason ?? null,
    evidence: input.evidence ?? [],
    metrics: input.metrics ?? {},
  };
  if (built.status === "UNVERIFIED" && !built.unverifiedReason) built.unverifiedReason = "not_collected";
  if (built.status !== "UNVERIFIED") delete built.unverifiedReason;
  if (built.status === "NOT_APPLICABLE" && !built.reason) built.reason = "not_applicable";
  if (built.status === "VERIFIED_HEALTHY" && built.evidence.every((item) => item.observedAt === null)) {
    return { ...built, status: "UNVERIFIED", unverifiedReason: "not_collected", reason: "healthy_requires_positive_evidence" };
  }
  return built;
}

/** The recency window within which positive evidence supports VERIFIED_HEALTHY. */
export function evidenceIsFresh(item: Evidence, freshnessSeconds: number): boolean {
  return item.observedAt !== null && item.ageSeconds !== null && item.ageSeconds <= freshnessSeconds;
}

export function freshnessOf(
  snapshot: Pick<OperationalHealthSnapshot, "generatedAt" | "validUntil"> | null,
  nowMs: number
): { state: "current" | "expired" | "missing"; ageSeconds: number | null } {
  if (!snapshot) return { state: "missing", ageSeconds: null };
  const generated = Date.parse(snapshot.generatedAt);
  const validUntil = Date.parse(snapshot.validUntil);
  if (!Number.isFinite(generated) || !Number.isFinite(validUntil)) return { state: "missing", ageSeconds: null };
  return { state: nowMs <= validUntil ? "current" : "expired", ageSeconds: Math.max(0, Math.round((nowMs - generated) / 1000)) };
}

/**
 * A cached snapshot past `validUntil` is history. Every non-N/A component and
 * the roll-up read UNVERIFIED/stale so it cannot pass for the current state.
 */
export function demoteExpiredSnapshot(snapshot: OperationalHealthSnapshot): OperationalHealthSnapshot {
  const components = snapshot.components.map((item): HealthComponent => {
    if (item.status === "NOT_APPLICABLE") return item;
    return {
      ...item,
      status: "UNVERIFIED",
      unverifiedReason: "stale",
      reason: `expired_snapshot_was_${item.status.toLowerCase()}`,
      metrics: { ...item.metrics },
    };
  });
  const required = components.filter((item) => item.required && item.status !== "NOT_APPLICABLE");
  return {
    ...snapshot,
    components,
    overall: { status: "UNVERIFIED", criticalCount: 0, warningCount: 0, unverifiedCount: required.length },
    coverage: {
      ...snapshot.coverage,
      staleComponents: components.filter((item) => item.status !== "NOT_APPLICABLE").map((item) => item.id),
    },
  };
}

const ALLOWED_FLAG_KEYS = [
  "SA360_GHL_ONGOING_DELIVERY_ENABLED",
  "SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED",
  "SA360_DELIVERY_HEALTH_MONITOR_ENABLED",
  "SA360_DELIVERY_HEALTH_NOTIFY_ENABLED",
  "SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED",
  "SA360_EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED",
  "SA360_GHL_LEAD_NOTICE_ENABLED",
  "SA360_OPS_WORKER_INSTRUMENTATION_ENABLED",
  "SA360_OPS_HEALTH_SNAPSHOT_ENABLED",
  "GHL_DELIVERY_ADAPTER_MODE",
  "GHL_DELIVERY_ADAPTER_MAX_MODE",
] as const;

export const ROLLOUT_FLAG_ALLOWLIST: readonly string[] = ALLOWED_FLAG_KEYS;
const SECRET_NAME = /SECRET|TOKEN|KEY|PASSWORD|URL|DSN/i;
const MODE_VALUES = new Set(["disabled", "simulate", "readonly_probe", "live_blocked", "live_canary"]);

/**
 * Allowlisted, non-secret rollout flags with coerced values. Boolean flags are
 * true, false, or unset. Mode flags are one of a fixed set or "other". A name
 * that looks like a secret is never emitted, even if it was allowlisted.
 */
export function collectRolloutFlags(env: NodeJS.ProcessEnv, allowlist: readonly string[] = ROLLOUT_FLAG_ALLOWLIST): SnapshotRolloutFlag[] {
  const flags: SnapshotRolloutFlag[] = [];
  for (const key of allowlist) {
    if (SECRET_NAME.test(key)) continue;
    const raw = env[key];
    const trimmed = raw?.trim().toLowerCase();
    let value: SnapshotRolloutFlag["value"];
    if (key.endsWith("_MODE")) value = !trimmed ? "unset" : MODE_VALUES.has(trimmed) ? (trimmed as SnapshotRolloutFlag["value"]) : "other";
    else value = !trimmed ? "unset" : trimmed === "true" ? "true" : trimmed === "false" ? "false" : "other";
    flags.push({ key, scope: "api", value });
  }
  return flags;
}

const SENSITIVE_PATTERNS: Array<[string, RegExp]> = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ["phone", /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/],
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i],
  ["connection_string", /\b(?:postgres(?:ql)?|redis|rediss|mysql|mongodb):\/\//i],
  ["url_with_credentials", /https?:\/\/[^/\s:@]+:[^/\s@]+@/i],
  ["private_key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["api_key_like", /\b(?:sk|pk|rk|xox[abp]|ghp|gho|pat)[-_][A-Za-z0-9_-]{16,}\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
];

/** Returns the names of sensitive patterns found in the serialized snapshot. */
export function scanForSensitiveContent(serialized: string): string[] {
  const hits: string[] = [];
  for (const [name, pattern] of SENSITIVE_PATTERNS) if (pattern.test(serialized)) hits.push(name);
  return hits;
}
