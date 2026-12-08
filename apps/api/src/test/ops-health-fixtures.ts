import {
  OPS_HEALTH_SNAPSHOT_SCHEMA,
  OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION,
  component,
  computeOverall,
  type HealthComponent,
  type OperationalHealthSnapshot,
  type SnapshotCollectionAttempt,
} from "@sa360/shared";

import { emptyAttempt, type OpsHealthStore } from "../services/ops-health/store.js";

export function snapshotFixture(input: {
  generatedAt: string;
  validMinutes?: number;
  partial?: boolean;
  components?: HealthComponent[];
}): OperationalHealthSnapshot {
  const generated = Date.parse(input.generatedAt);
  const components = input.components ?? [
    component({
      id: "infra.postgres",
      label: "Postgres",
      required: true,
      status: "VERIFIED_HEALTHY",
      evidence: [{ source: "db:round_trip", observedAt: input.generatedAt, ageSeconds: 0, basis: "round_trip" }],
    }),
  ];
  return {
    schema: OPS_HEALTH_SNAPSHOT_SCHEMA,
    schemaVersion: OPS_HEALTH_SNAPSHOT_SCHEMA_VERSION,
    snapshotId: `hs_${input.generatedAt.replace(/[^0-9TZ]/g, "").slice(0, 13)}_development_abc1234`,
    generatedAt: input.generatedAt,
    validUntil: new Date(generated + (input.validMinutes ?? 15) * 60_000).toISOString(),
    partial: input.partial ?? false,
    components,
    overall: computeOverall(components),
    generator: { service: "sa360-api", commitSha: null, durationMs: 1, collectorsFailed: input.partial ? ["worker_evidence"] : [] },
    coverage: { statements: [], unverifiedComponents: [], staleComponents: [] },
  } as unknown as OperationalHealthSnapshot;
}

/** In-memory store with the same semantics as the Valkey store, for deterministic tests. */
export function createMemoryOpsHealthStore(): OpsHealthStore & {
  state: { latest: string | null; attempt: SnapshotCollectionAttempt; lockToken: string | null };
} {
  const state = { latest: null as string | null, attempt: emptyAttempt(), lockToken: null as string | null };
  let seq = 0;
  return {
    state,
    async acquireLock() {
      if (state.lockToken) return null;
      state.lockToken = `token-${(seq += 1)}`;
      return state.lockToken;
    },
    async releaseLock(token) {
      if (state.lockToken === token) state.lockToken = null;
    },
    async writeLatestIfNewer(snapshot) {
      if (state.latest) {
        const current = JSON.parse(state.latest) as { generatedAt: string };
        if (current.generatedAt >= snapshot.generatedAt) return false;
      }
      state.latest = JSON.stringify(snapshot);
      return true;
    },
    async readLatest() {
      return { raw: state.latest };
    },
    async recordAttempt(update) {
      const { incrementFailures, resetFailures, ...fields } = update;
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined && value !== null) (state.attempt as Record<string, unknown>)[key] = value;
      }
      if (resetFailures) state.attempt.consecutiveFailures = 0;
      if (incrementFailures) state.attempt.consecutiveFailures += 1;
    },
    async readAttempt() {
      return { ...state.attempt };
    },
  };
}
