# O01 production readiness checkpoint

Status: HOLD for production activation. Implementation is complete and reviewed in PRs; nothing is
deployed, no flag is set, no production credential was created or used beyond the read-only DigitalOcean
audit. Every step below needs Sam's explicit approval.

## What is ready

| PR | Content | Default |
| --- | --- | --- |
| PR1 | Scoped diagnostics credential (`x-sa360-diagnostics-key`), exact method and route allowlist, constant-time, fail closed, never an admin identity | Inert until `SA360_DIAGNOSTICS_READ_KEY` is set |
| PR2 | Worker heartbeat and drain instrumentation | Off (`SA360_OPS_WORKER_INSTRUMENTATION_ENABLED`) |
| PR3 | Snapshot collection, Valkey cache, scoped read | Off (`SA360_OPS_HEALTH_SNAPSHOT_ENABLED`) |
| PR4 | DO audit script, Better Stack contracts and publisher (unwired), report renderer, GHL investigation, this checkpoint | Off or unwired |

## Proposed variables and flags

| Name | Component | Type | Default |
| --- | --- | --- | --- |
| `SA360_DIAGNOSTICS_READ_KEY` | API | secret | unset (scoped lane closed) |
| `SA360_OPS_WORKER_INSTRUMENTATION_ENABLED` | worker | flag | off |
| `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` | API and worker | flag | off |
| `SA360_OPS_HEALTH_SNAPSHOT_INTERVAL_SECONDS` | worker | number | 300 |
| `SA360_ENVIRONMENT` | API | label | derived |
| `SA360_BETTERSTACK_HEARTBEATS_ENABLED` | worker, API | flag | off; publisher unwired |
| `BETTERSTACK_HEARTBEAT_URL_WORKER`, `_GHL_DRAIN`, `_SHEETS_DRAIN`, `_SNAPSHOT` | worker, API | secrets | unset |
| `DIGITALOCEAN_MONITORING_TOKEN` | operator machine only | secret | never in the app |

## Activation order (each step needs approval)

1. Merge PR1 to PR4 in order. Deploy with all flags off. Verify: no `ops-health-snapshot` repeatable
   job, `POST .../internal/collect` returns `disabled`, `GET .../snapshot` returns `missing`, the
   administrator key behaves exactly as before, the scoped header is refused on every other route.
2. Generate a new random `SA360_DIAGNOSTICS_READ_KEY` (at least the minimum length enforced by the
   policy, distinct from every other credential) and set it as a `SECRET` on the API component only.
   Verify a read of `/admin/v1/delivery-diagnostics/summary` with the scoped header succeeds and a
   read of any other route is refused.
3. Set `SA360_OPS_WORKER_INSTRUMENTATION_ENABLED=true` on the worker. Verify a heartbeat appears and a
   drain state appears after one drain tick. No behavior of the drains changes.
4. Set `SA360_OPS_HEALTH_SNAPSHOT_ENABLED=true` on the API, then on the worker. Verify the first
   snapshot with the scoped key, check `partial: false` and the `unverified` list is only the known
   gaps.
5. Read the seven GHL runs with the scoped key (see `o01-ghl-partial-success-investigation.md`).
6. Start the 14 day baseline (`o01-better-stack-heartbeats.md`). Paging is a later, separate decision.

## Rollback

Per step, unset the flag and redeploy or restart the component:

- Snapshot: unset `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` on the API (immediate no-op) and the worker
  (schedule removed on start). The cache expires in 30 minutes.
- Instrumentation: unset the worker flag. The recorder stops writing; keys expire within 7 days.
- Scoped credential: unset `SA360_DIAGNOSTICS_READ_KEY`. The scoped lane fails closed with 503.
  Rotation is the same action with a new value.
- No database change exists to reverse, and nothing in PR1 to PR4 writes to Postgres.

## Known limits

- Mapping completeness, allocation staleness, and the webhook, SMS and LF2 delivery lanes are
  `UNVERIFIED` by design.
- Per-source intake has no baseline and does not roll up until the 14 day baseline exists.
- The deployed snapshot's worker-to-API call uses the worker's existing internal administrator
  credential, as the other drains do. The scoped credential is never used for collection.
- Managed Postgres and Valkey metrics are not collected (credential not retrieved).

## Exact next steps required from Sam

1. Review and merge PR1 to PR4 in order (or tell me to adjust).
2. Approve a deploy with all flags off, then approve each activation step above separately.
3. Provide `SA360_DIAGNOSTICS_READ_KEY` through the DO dashboard (generate a new random value; do not
   reuse any existing key). Do not paste it in chat.
4. Decide whether to approve a separate, narrowly scoped read of managed database metrics.
5. Create the Better Stack heartbeat monitors (paging off) and store the four URLs as `SECRET`
   variables, when ready to start the baseline.
6. Decide on the PR #404 raw-payload exception if mapping completeness should be measured.
7. Review the plaintext credential-named environment variables and the October audit database noted in
   `o01-do-monitoring-findings.md`.
