# O01 unified operational health snapshot

Status: implemented, collection default off, not deployed.

One sanitized, versioned JSON document answers "is SA360 healthy right now, and how do we know".
The worker schedules collection, the API builds the snapshot from existing sanitized loaders, Valkey
caches the latest completed snapshot, and the API serves only that cached copy to the scoped
diagnostics credential.

## Contract

- Schema `sa360.ops.health-snapshot`, version `1.0.0`. Types and rules live in
  `packages/shared/src/ops-health-snapshot.ts`.
- Served at `GET /admin/v1/operational-health/snapshot` as an envelope:
  `{ ok, schema, freshness, snapshot }`. `Cache-Control: no-store`.
- Required sections: metadata, infrastructure, lead intake, delivery, data integrity, aged
  fulfillment, security and rollout. Windows are `24h` (primary) and `1h` (short) only.

### Status vocabulary

`VERIFIED_HEALTHY`, `WARNING`, `CRITICAL`, `NOT_APPLICABLE`, `UNVERIFIED`.

- Healthy requires fresh positive evidence. The `component()` builder demotes a healthy claim with no
  observed evidence to `UNVERIFIED`.
- `UNVERIFIED` always carries a reason: `stale`, `unavailable`, `collector_failed`, `truncated`,
  `no_traffic_in_window`, `access_denied`, `not_collected`.
- Roll-up precedence is `CRITICAL > WARNING > UNVERIFIED > VERIFIED_HEALTHY` over `required`
  components only. `NOT_APPLICABLE` is excluded.
- A component whose feature flag is off is `NOT_APPLICABLE`, not healthy.
- A collector that failed leaves the build `partial` and its components `UNVERIFIED`. A partial
  snapshot can never roll up healthy.

### Freshness

- `validUntil = generatedAt + 900s`. Past that, the read path returns the snapshot as
  `servedAs: "historical_expired"` with every non-N/A component demoted to `UNVERIFIED/stale`. It can
  never read as current.
- The cache key expires after 30 minutes. After that the envelope reads `missing`.
- `lastSuccessfulCollectionAt` (a full, non-partial success) and `lastAttemptedCollectionAt` are
  reported separately, with `lastAttemptOutcome`, `lastFailureCode` and `consecutiveFailures`. A
  stalled collector is therefore visible even while an older snapshot is still current.

### What is deliberately not measured

- Mapping completeness needs stored raw payloads. It is `UNVERIFIED` with reason
  `raw_payload_exception_not_approved` until the separately reviewed exception in PR #404 is approved.
- Allocation staleness has no status-leading index, so it is not collected
  (`allocationsNote: no_supporting_index_requires_migration`).
- Per-source intake has no baseline, so it never rolls up and reports `expected.basis: "none"`.
- Source posts and canonical leads are never summed. `intake.independentSourceTotals` is
  `unavailable`: no source reports its own totals into SA360.
- A completed drain is drain execution, not customer delivery (`semantics: drain_execution_only`).
- External webhook, SMS notice and LF2 lanes have no collector in v1 and read `UNVERIFIED` when enabled.

## Collection

1. The worker's repeatable job `collect-ops-health-snapshot` (queue `ops-health-snapshot`, singleton
   job id, `attempts: 1`) posts to `POST /admin/v1/operational-health/internal/collect` with the
   worker's existing internal admin credential, exactly as the other drains do.
2. The route is admin-only and returns `{ outcome: "disabled" }` without any work unless
   `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` is exactly `true` on the API.
3. Single flight: `SET NX PX` lock with token-checked release. A second overlapping collection
   returns `skipped_overlap`, records `lastOverlapSkippedAt`, and does not overwrite the attempt result.
4. The build has a 20 s budget. On timeout or failure the failure code is recorded and the previous
   snapshot is left in place.
5. The write is an atomic compare-and-set on `generatedAt` (Lua), so a slow or out-of-order collection
   cannot replace a newer snapshot.
6. The serialized snapshot is size-capped (256 KB) and scanned for contact data, credentials and
   connection strings before it is written. A hit fails the collection with `redaction_blocked`.

## Query behavior

All Postgres reads go through the existing `withReadOnlyDb` transaction (READ ONLY, 8 s statement
timeout). New queries are counts and single-row reads on existing indexes:

| Query | Index |
| --- | --- |
| Outbox pending, overdue, retryable, terminal, oldest pending | `FulfillmentOutbox (status, availableAt)` |
| Inventory reserved count and oldest | `LeadInventoryItem (status)` |
| Active orders | `LeadOrder (status, createdAt)` |
| Intake 1h and 24h | `SourceLeadEvent (receivedAt)` |

The 24h build now uses a 24h last-activity lookback instead of the 7 day lookback the HTTP route
keeps by default. Plans and timings at 1M rows are in the PR evidence
(`pr3-query-perf-explain.txt`): every new query is an index scan and runs in under 5 ms; the 24h
intake group-by is about 16 ms.

## Environment variables and flags

| Name | Component | Default | Meaning |
| --- | --- | --- | --- |
| `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` | API and worker | unset (off) | Exactly `true` enables scheduling and collection |
| `SA360_OPS_HEALTH_SNAPSHOT_INTERVAL_SECONDS` | worker | `300` | 60 to 3600; out of range falls back to 300 |
| `SA360_OPS_WORKER_INSTRUMENTATION_ENABLED` | worker | unset (off) | Heartbeat and drain evidence (PR2) |
| `SA360_DIAGNOSTICS_READ_KEY` | API | unset | Scoped read credential (PR1). Unset or unusable fails closed |
| `SA360_ENVIRONMENT` | API | derived from `NODE_ENV` | `production`, `staging` or `development` label in the snapshot |

## Activation (separate approval required)

1. Deploy PR1, PR2, PR3 with every flag off. Confirm nothing changed: no `ops-health-snapshot`
   repeatable job exists, `POST .../internal/collect` returns `disabled`, `GET .../snapshot` returns
   `missing`.
2. Set `SA360_DIAGNOSTICS_READ_KEY` on the API (distinct from every other credential).
3. Set `SA360_OPS_WORKER_INSTRUMENTATION_ENABLED=true` on the worker. Wait for a heartbeat.
4. Set `SA360_OPS_HEALTH_SNAPSHOT_ENABLED=true` on the API, then on the worker. Watch the first
   collections and read them with the scoped key.

## Rollback

Unset `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` on the worker (the schedule is removed on next worker
start) and on the API (collection becomes a no-op immediately). The cached snapshot expires within 30
minutes. No data migration exists to reverse and no table is written.
