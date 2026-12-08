# O01 DigitalOcean monitoring capability audit

Status: audit run once, read-only, on 8 Dec 2026 (18:08 UTC). Re-runnable by Sam with
`DIGITALOCEAN_MONITORING_TOKEN=... node scripts/do-monitoring-capability-audit.mjs`.

## Method and safety

- Credential: `DIGITALOCEAN_MONITORING_TOKEN` only. No fallback to any deployment or administrative
  token. The script rejects credentials passed as arguments and never prints or stores the token.
- Every request is an HTTP GET to `api.digitalocean.com` with redirects refused. A test pins that
  the script has no write verb and reads exactly one environment variable.
- App specs, deployments, cluster objects and log streams are read into memory and projected through
  explicit allowlists. Raw specs, raw logs, connection strings, database users, environment values
  and log-stream URLs are never printed or written. Runtime logs are reduced to aggregate counts.
- Managed database metrics credentials were deliberately not retrieved.
- The committed output is a sanitized projection (`o01-do-monitoring-capability-audit.sanitized.json`
  in the PR evidence, with unrelated apps and clusters removed).

## Capability matrix

| # | Capability | Endpoint family | Scope | Result |
| --- | --- | --- | --- | --- |
| 1 | App status | `GET /v2/apps` | `app:read` | Available |
| 2 | Active deployment id and commit SHA | `GET /v2/apps/{id}/deployments` | `app:read` | Available |
| 3 | Component state (api, worker, migration; admin and portal are a separate app) | spec projection | `app:read` | Available |
| 4 | CPU by component | `/v2/monitoring/metrics/apps/cpu_percentage` | `monitoring:read` | Available |
| 5 | Memory by component | `/v2/monitoring/metrics/apps/memory_percentage` | `monitoring:read` | Available |
| 6 | Restart counts | `/v2/monitoring/metrics/apps/restart_count` | `monitoring:read` | Available |
| 7 | Bandwidth | `/v2/apps/{id}/metrics/bandwidth_daily` | `app:read` | Available |
| 8 | Runtime logs (aggregate counts only) | component logs | `app:read` | Available, bounded buffer |
| 9 | Postgres cluster availability | `GET /v2/databases` | `database:read` | Availability yes. Cluster metrics not attempted |
| 10 | Valkey cluster availability | `GET /v2/databases` | `database:read` | Availability yes. Cluster metrics not attempted |
| 11a | Uptime checks | `GET /v2/uptime/checks` | `uptime:read` | Available. None configured |
| 11b | Monitoring alert policies | `GET /v2/monitoring/alerts` | `monitoring:read` | Available |
| 11c | App alert policies | `GET /v2/apps/{id}/alerts` | `app:read` | Available |
| 12 | DNS and networking (domain slice only) | spec projection | `domain:read` | Available. DO DNS not read |

## Sanitized findings (point in time, 8 Dec 2026 18:08 UTC)

- App `sa360` (API, worker, migration job) active, phase `active`. API, worker and migration job all
  run commit `6777f83` (no deploy skew). Latest deployment 8 Dec 17:27 UTC, 12 of 12 steps, no errors.
- Admin and portal run as the separate app `sa360-admin-coc`, domain `portal.lifeagentlaunch.com`.
- CPU (1 h): API about 3.5 percent latest (max 6.9); worker about 3.5 percent. Memory (1 h): API 20.6
  percent latest (max 42.6); worker 16.9 percent. Restarts (24 h): 0 for API, worker and migration job.
- Runtime logs (aggregate): API 1,211 lines in about 39 minutes, 0 error, 0 warn, 0 5xx; 467 of 555 2xx
  responses are health probes. Worker 24 h: 4,320 lines, 0 error, 0 warn, 1,440 Sheets drains, all ok.
  The worker logs nothing for GHL drain success, so GHL drain liveness is invisible in logs.
- Managed Postgres and Valkey clusters report `online`, single node, `db-s-1vcpu-1gb`. Single node means
  no failover.
- API health check: `/health`, 10 s period, failure threshold 3. The worker has no health check.
- No uptime checks exist. External availability of `api.lifeagentlaunch.com` is not monitored by DO.
- Alert policies: 21 managed-database CPU, memory and disk policies, all email only, none to Slack.
  App-level alerts are only `deployment_failed` and `domain_failed`. There is no app CPU, memory or
  restart alert.
- Credential hygiene (counts only, names not recorded): the API component has 29 plaintext
  (non-`SECRET`) environment variables whose names look credential-like; worker 28; migration job 27.
  They may be non-secret URLs or identifiers, but nothing verifies that. Worth a manual review.
- A third Postgres cluster named for an October audit exists alongside `sa360-postgres`. Whether it is
  still needed is a cost and exposure question for Sam.

## Remaining permission gaps

- Managed database and Valkey metrics (CPU, connections, memory, evictions, replication) need the
  per-cluster metrics credential. This audit is forbidden to retrieve it, so those metrics are
  `UNVERIFIED`. Options: approve a separate, narrowly scoped metrics read, or rely on DO alert policies.
- Per-queue and per-key Valkey state is read by the API through its own connection, not through DO.
- DO DNS was intentionally not read; public DNS is external.
