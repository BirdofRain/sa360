# O01 — SA360 production observability and system health: discovery and architecture

**Status:** discovery and design only. Nothing in this document has been built, enabled, or deployed.
**Code read:** `origin/master` at `6777f834` ("Search clients from the staff header and directory", #403).
**Production observed:** 8 Dec 2026, about 10:30–10:40 AM ET.
**Scope:** Smart Agent 360 (API, worker, Admin C.O.C. / portal) and the Life Agent Launch web apps on the same DigitalOcean account.

## What was done, and what was not

Read-only evidence only:

- Read the repository, PR #379 (read-only delivery diagnostics, squash-merged as `7d7dcc8e`), and PR #382 and #378 (production delivery health audit).
- Made unauthenticated `GET` requests to the public health endpoints.
- Made DigitalOcean API `GET` requests with the token available to this agent:
  - apps, deployments, and database cluster metadata
  - app alert policies
  - environment variable names and types; values only for non-secret rollout flags
  - the run log of the active deployment, aggregated in memory to counts and then deleted
- Made no write of any kind:
  - no production change, flag change, replay, or retry
  - no external resource created
  - no credential decrypted
  - no database or Valkey connection
  - no GHL, Google, Meta, Twilio, LeadCapture, or Better Stack API call

No consumer data is in this document. Internal client ids appear only where earlier audits already published them.

Evidence labels used below:

- **Verified:** observed in production on 8 Dec 2026.
- **Code:** true of `6777f834` by reading the source.
- **Unverified:** plausible, not demonstrated.
- **Unavailable:** this agent has no access.

---

## 1. Existing monitoring coverage matrix

Columns:

- **Collected today:** what exists in code or production now.
- **Who sees it:** where a human or alert would notice.
- **Gap:** what keeps the lane from being *verified healthy* by a scheduled reader.

| Lane | Collected today | Who sees it | Gap |
| --- | --- | --- | --- |
| DigitalOcean deployment state | App alerts `DEPLOYMENT_FAILED`, `DOMAIN_FAILED` (1 email each) on all four apps. **Verified.** API `/health` reports the exact commit (`6777f83` = `origin/master`). **Verified** | Deploy-failure email | No runtime alert of any kind. Admin C.O.C. `/api/health` has no commit SHA. Worker SHA visible only in the DO API |
| API process | Liveness and readiness probe `/health` every 10 s. `runtime.sample` log line every 60 s (RSS, event-loop p99, uptime). **Verified** | App Platform restarts on probe failure | `/health` does not touch Postgres or Valkey. No 5xx or error-rate alert |
| Worker process | `runtime.sample` every 60 s. Sheets drain log every 60 s. **Verified.** No HTTP endpoint and no liveness probe. **Verified** (`liveness=none` in spec) | Nobody | No heartbeat. A hung worker is invisible. The GHL drain logs only on error (`ghl-association-dispatch.processor.ts`), so a silent success and a dead drain look the same in logs |
| Admin C.O.C. / portal | `/api/health` returns `{ok, service}`. **Verified** 200 | Nobody: the app spec has **no health check** | No probe, no SHA, no uptime monitor |
| PostgreSQL | Public `/health/db` (`SELECT 1`). **Verified** 200. Diagnostics `infrastructure.postgres` latency (admin key). **Code** | Nobody routinely. `/health/db` is not probed by the platform | No connection, lock, slow-query, disk, or backup alerting. DO monitoring alert API returns 403 for this token, so DO-side alerts are **Unavailable** |
| Valkey | Public `/health/queue` (`PING`). **Verified** 200. Diagnostics `infrastructure.valkey`. **Code** | Nobody routinely | Memory and eviction not monitored |
| BullMQ queues | Diagnostics `infrastructure.queues[]`: waiting, active, delayed, failed, stalled candidates, oldest waiting age, last completed, connected workers, drain status. **Code** | Admin key holder via CLI | Not scheduled. No alert. Never run in production (no admin key available to agents) |
| Worker heartbeat | None. Inferred from last completed repeat job. **Code** | — | Needs a real heartbeat |
| LeadCapture intake | `SourceLeadEvent`, `WebhookRequestLog`, `RoutingDryRunDecision`. Diagnostics `intake` section. Log `source_intake.leadcapture_nextgen.captured` with `matched` and `duplicate`. **Verified** | Admin C.O.C. source leads page | No expected-volume model, no silence alert, no independent source totals. The legacy route logs no per-event outcome |
| Meta / Facebook | Intake and Graph fetch on, routing off (**Verified** flags). `GET /admin/v1/meta-capture/health` (flags, grants, review counts, no Graph call). `MetaGraphCredential.status` and `lastDiagnostic`. Zapier Facebook capture is a separate route. **Code** | Admin key holder | Graph retrieval failures and token expiry are stored, never alerted |
| GHL delivery | Outbox, run, and step receipts. Canonical predicates `canonicalGhlDelivery`, `ghlContactReceived`, `deliveryRetryDisposition`. Diagnostics `ghl` section and run detail. `GhlLocationConnection.connectionStatus` and `lastError`. **Code** | Admin key holder; Admin C.O.C. run pages | GHL rules are designed in the delivery-diagnostics plan, section 7, but not built. The monitor is off. `partial_success` is the only recorded status in this window (7 of 7), and the status model does not separate contact from automation (audit #378, section 1a) |
| Google Sheets append | Canonical `canonicalCompanySheetsDelivery`. Delivery-health monitor engine with 8 failure classes, incidents, heartbeat, and Resend notices. **Code** | Nobody: `SA360_DELIVERY_HEALTH_MONITOR_ENABLED` is unset and the worker logs `delivery_health.schedule enabled:false`. **Verified** | Monitor built and tested, never enabled. Reconciliation is receipt-based. Spreadsheet rows are never re-read |
| External webhook delivery | `ExternalWebhookDeliveryAttempt` state and outcome (`http_accepted`, `retryable`, `failed`, `uncertain`). **Code** | — | Flag unset in production (**Verified**), so the lane is **not applicable** today. No summary endpoint for attempts |
| Aged inventory, orders, reservations, CSV release | Status enums on items, allocations, orders, outbox, and export packages. `lead-inventory/summary`. Repair CLI and LO-1043 verify script. **Code** | Admin C.O.C. fulfillment ops | No scheduled integrity check. Diagnostics do not cover PPL or aged lanes |
| DOB, age, lead type, mapping completeness | Derived only: `projectCampaignDobAge`, `campaign_lead_type_*` diagnostics (log only; 5 in this window, **Verified**). Recovery CLIs. **Code** | Logs | No counter, no table, no report |
| OAuth and credential errors | `GhlLocationConnection` (`connectionStatus`, `lastError`, `tokenExpiresAt`), `CompanyGoogleConnection` and `GoogleAccountConnection` (`reconnect_required`, `reconnectRequiredAt`), `MetaGraphCredential` (`status`, `expiresAt`, `lastDiagnostic`). Sheets monitor classes `google_authorization` and `google_permission`. **Code** | Admin C.O.C. connection pages | No cross-provider rollup, no alert |
| Effective feature flags | `GET /admin/v1/delivery-runtime-mode` (effective GHL mode); diagnostics `infrastructure.runtime`; Meta capture health flags. **Code** | Admin key holder | No single effective-flag view. The Admin C.O.C. `/flags` page is a **hard-coded static list** of four keys, not live values |
| Better Stack logging | `@logtail/node` from the custom logger only. Fastify request logs (pino) go to stdout and not to Better Stack. **Code.** Source token stored as `SECRET`. **Verified** | Better Stack UI (not accessible here) | Retention, plan quota, and ingest volume are **Unavailable**. No uptime or heartbeat monitors in code or docs |
| Twilio | Notice rows with `provider_accepted` and `sent` (callback `delivered` or `read`). STOP callbacks. **Code.** `SA360_SMS_NOTIFICATIONS_ENABLED` unset; inbound opt-out on. **Verified** | — | Outbound SMS is **not applicable** today. Inbound callback route availability is not monitored |
| "Vercel portal" | No `vercel.json` and no `VERCEL_*` use in the repo. Portal, API, and `lifeagentlaunch.com` resolve through Cloudflare to DigitalOcean App Platform. **Verified** (DNS and `server: cloudflare`, no `x-vercel-id`) | — | No Vercel deployment found. The Vercel connector in this agent needs sign-in. Treated as **not applicable** until the administrator names a Vercel project |
| Life Agent Launch web apps | `goldfish-app` (`lifeagentlaunch.com`, no health check) and `lal-web-staging` (`/api/health/`) on DO. **Verified** | Deploy-failure email | No uptime monitor |

### Production baselines observed (counts only)

These come from the run log of active deployment `631999d0` (deployed 4 Dec 2026, 1:21 PM ET, commit `6777f834`).

The platform retained only about 19 hours of API log:

- 7 Dec 2026, 3:42 PM ET through 8 Dec 2026, 10:37 AM ET
- 8 MB
- no restart in that window; uptime continues from the deploy

The worker log covers the whole 3.9 days since the deploy.

| Signal | Observed | Note |
| --- | --- | --- |
| API requests | 16,360: 16,347 × 200, 10 × 404, 2 × 201, 1 × 401, **0 × 5xx**. 1 warn line, 0 error lines | |
| Share of API request log that is `/health` probes | 13,633 of 16,360 (**83 %**) | Drives platform log retention down to about 19 h |
| LeadCapture NextGen posts | 146 (128 matched, 18 unmatched = 12 %, 0 duplicates), all `normalize_route_proof` | Hourly range 2–16. No zero hour in the window. 25 Nov audit: 97 in 14.1 h, 4 % unmatched |
| LeadCapture legacy posts | 55 | No per-event outcome logged |
| Zapier Facebook posts | 18 | |
| GHL lifecycle webhooks | 6 | |
| GHL association runs recorded | 7, **all `partial_success`** | Canonical classification needs the diagnostics summary |
| Sheets drains (API side) | 1,135 (one per minute); 16 processed one intent and executed; 0 deferred | Duration p50 60 ms, p95 353 ms, max 3.4 s |
| Sheets drains (worker, 3.9 days) | 5,596, all `ok` / HTTP 200 | About 1 per minute without a gap. 0 warn or error lines; 0 restarts |
| GHL drain calls (API side) | 1,135 | The worker logs nothing on success |
| Lead-type diagnostics | 5 `company_sheets.lead_type_diagnostic` | |
| Worker schedules at boot | Sheets dispatch and GHL association dispatch **on**. Delivery-health monitor, external webhook delivery and notice, GHL lead notice, facets rebuild, and birthday sweep **off** | |

About 19 hours of logs cannot set thresholds. Section 6.4 uses them only as starting points, to be replaced by a 14-day dry-run baseline.

---

## 2. Current production access gaps

| Gap | Effect | Status vs 25 Nov audit |
| --- | --- | --- |
| No production admin key is available to agents or scheduled readers | `delivery-diagnostics/summary`, `ghl-runs`, `delivery-runtime-mode`, and `meta-capture/health` cannot be read. 24 h and 7 d totals, queue depth, and the Jason Newman run detail are still **Unavailable** | Unchanged |
| Postgres and Valkey firewalls admit only the apps and two fixed IPs; there is no read-role credential | No direct SQL. That is intentional and should stay so: collection belongs inside the app | Unchanged |
| The DigitalOcean token in this agent can read app specs (including plaintext `GENERAL` values) and run logs, but monitoring alerts and uptime checks return **403** | DO-side database and droplet alerts are **Unavailable**. The token's write scope is unknown, so it may be broader than read-only | New finding |
| Plaintext credentials remain on the app specs | `sa360`: `GHL_PRIVATE_INTEGRATION_TOKEN`, `GHL_OAUTH_CLIENT_SECRET`, `WEBHOOK_SECRET`, `SA360_LEADCAPTURE_WEBHOOK_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, and **`REDIS_URL`**. `sa360-admin-coc`: `RESEND_API_KEY`, `ADMIN_COC_PASSWORD`, `ADMIN_COC_SESSION_SECRET`, `ADMIN_COC_OBSERVER_PASSWORD`, `CLIENT_PORTAL_API_KEY`, `CLIENT_PORTAL_SESSION_SECRET`, `SA360_AGENT_WORKSPACE_API_KEY`, `SA360_META_REVIEWER_PASSWORD`, `SA360_META_REVIEWER_SESSION_SECRET`, `WEBHOOK_SECRET`. Names and types only; no value was printed | Unchanged, and `REDIS_URL` is newly noted |
| `ENABLE_DEBUG_ROUTES=true` on `sa360-admin-coc` | Review item | Unchanged |
| No Better Stack query access | Log retention, ingest volume, plan limits, and the 26 hours lost at the 25 Nov deploy are **Unavailable** | Unchanged |
| Platform log buffer covers about 19 h of API logs | Any log-derived audit loses history at about 8 MB. 83 % of it is health-probe noise | New measurement |
| No independent source totals (LeadCapture, Zapier, Meta) | Expected-vs-actual intake can only be modeled from SA360's own history | Unchanged. The LeadCapture Data API client used for trust sync could supply totals later |
| No live GHL, Google, or Twilio reads | Destination state is receipt-based only | By design for routine monitoring |
| Vercel connector unauthenticated; Datadog connector failing | Neither is used by SA360. No evidence either is needed | New |

---

## 3. Reusable code and endpoints

Build on these. None of them should be duplicated (root rule 10).

| Need | Reuse | Location |
| --- | --- | --- |
| Read-only DB access with timeouts | `withReadOnlyDb`, `withDeadline` (`READ ONLY`, `statement_timeout` 8 s, `lock_timeout` 1 s) | `apps/api/src/services/delivery-diagnostics/read-only.ts` |
| Intake, Sheets, GHL, and infra sections | `loadIntakeHealth`, `loadSheetsHealth`, `loadGhlHealth` and `classifyGhlDelivery`, `loadInfrastructureHealth`, `bullQueueReader` (`skipMetasUpdate`) | `services/delivery-diagnostics/*` |
| Attention and coverage language | `buildAttention`, `COVERAGE_STATEMENTS`, `Section<T>` (`available: false` on failure) | `services/delivery-diagnostics/summary.ts` |
| Sanitizing errors and codes | `sanitizeErrorText`, `sanitizeCode`, `scrubDeliveryHealthText` | `delivery-diagnostics/sanitize.ts`, `delivery-health/evidence.ts` |
| Canonical success | `canonicalGhlDelivery`, `ghlContactReceived`, `canonicalCompanySheetsDelivery`, `separateDeliveryResults`, `deliveryRetryDisposition` | `services/delivery-success/canonical-delivery.ts` |
| Incident engine | `runDeliveryHealthMonitor`, `persistScan` (one open incident per client and class, escalation, cooldown, recovery), notify plan, heartbeat row | `services/delivery-health/*`, worker `delivery-health-monitor` |
| Effective GHL mode | `getDeliveryRuntimeModeStatus`, `resolveDeliveryRuntimeMode` | `services/delivery-runtime-mode.service.ts` |
| Meta capture state | `loadMetaCaptureHealth` | `services/source-intake/meta-capture-inventory.service.ts` |
| Build identity | `getBuildVersionPayload()` (`SA360_BUILD_COMMIT_SHA` and fallbacks) | `apps/api/src/lib/build-version.ts`; Admin C.O.C. `lib/build-version.ts` (`NEXT_PUBLIC_SA360_BUILD_COMMIT_*`) |
| Rate limit and concurrency | `createFixedWindowRateLimiter`, `createConcurrencyGate` | `delivery-diagnostics/limits.ts` |
| Worker-to-API pattern | Repeat job, then `POST ${SA360_API_INTERNAL_URL}/admin/v1/.../internal/...` with `ADMIN_API_KEY`; body checked, not just HTTP 200 | `apps/worker/src/processors/delivery-health-monitor.processor.ts` |
| Outbound mail | `sendTransactionalEmail` (Resend, idempotency keys) | `apps/api/src/lib/transactional-email.ts` |
| Operator CLI | `delivery-diagnostics.readonly.mjs` (GET-only, HTTPS, key from env), `verify-production-readonly.mjs` | `scripts/` |
| Public probes | `/health`, `/health/db`, `/health/queue`; portal `/api/health` | `apps/api/src/routes/health.ts`, `apps/admin-coc/src/app/api/health/route.ts` |

Not reusable as-is:

- The Admin C.O.C. `/flags` page (static list).
- The client-portal `system-health-card` (customer-facing lifecycle feed, a different audience).
- Admin run detail in `admin-ghl-live-delivery.ts`, which returns stored bodies that still hold consumer fields.

---

## 4. Required new credentials or permissions (least privilege)

No new credential is needed for internal collection. The collectors run inside the API process and use its existing database role, Valkey connection, and stored receipts. No collector calls GHL, Google, Meta, Twilio, or LeadCapture.

| # | Credential | Holder | Exact scope | Storage |
| --- | --- | --- | --- | --- |
| C1 | **Google service account** `sa360-ops-reporter` in a dedicated or existing Google Cloud project. Enable the Drive API only. **No project IAM roles** | Worker only | Member of one Shared Drive folder, *LAL / SA360 Operations › Health Reports*, as **Contributor** (create and edit, no delete, no sharing). OAuth scope `https://www.googleapis.com/auth/drive.file`; fall back to `drive` only if acceptance test P4-3 shows `drive.file` cannot write into the shared folder. For a service account, `drive` is still bounded to what is shared with it | DO `SECRET` `SA360_OPS_DRIVE_SA_KEY_JSON` on `sa360-worker` only. `SA360_OPS_DRIVE_FOLDER_ID` as `GENERAL`. If org policy blocks key creation, the administrator must grant a project-level exception for this one account |
| C2 | **Better Stack heartbeat URLs**, one per signal in section 6.4 | Worker only | Each URL can only record a ping for its own monitor | DO `SECRET` `SA360_BETTERSTACK_HEARTBEAT_<SIGNAL>_URL` |
| C3 | **Better Stack Uptime monitors** for public probes | Better Stack account (no app credential) | HTTP GET on public health URLs only | — |
| C4 | **Better Stack Telemetry read access** (optional; for baselines and log-capacity review) | Administrator or audit agent, not the app | Read-only query token for the SA360 sources | Cursor Cloud Agent secret, if an agent should use it |
| C5 | **Production admin key for scheduled human or agent reads** (stop-gap until C1 exists) | Cursor secret `SA360_ADMIN_KEY` | Global admin key. Too broad for ChatGPT; **never** give it to ChatGPT | Cursor secret only |
| C6 | **Replace this agent's DigitalOcean token** with a custom-scoped read-only token | Audit agents | `app:read`, `database:read`, `monitoring:read`, `uptime:read`. No `*:create`, `*:update`, or `*:delete` | Cursor secret `DIGITALOCEAN_ACCESS_TOKEN` |
| C7 | **ChatGPT Google Drive connection** | The ChatGPT workspace user | That user must be able to read the Health Reports folder; Viewer on the folder only, not the whole Shared Drive | Google sharing |

Explicitly **not** requested:

- database credentials for agents
- a firewall opening
- GHL, Google Sheets, Meta, or Twilio API keys for monitoring
- any write credential for ChatGPT

---

## 5. Unified operational health snapshot contract (v1)

One builder, one shape, three consumers:

- the Drive publisher
- the Admin C.O.C. System Health page
- Better Stack heartbeats

The type lives in `packages/shared` so the API, worker, and Admin C.O.C. compile against the same definition.

### 5.1 Status vocabulary

| Status | Meaning | Rule |
| --- | --- | --- |
| `VERIFIED_HEALTHY` | Fresh evidence inside the window proves the component works | Requires `evidence.observedAt` within `freshnessSeconds` and a positive signal (a canonical receipt, a successful round trip, a heartbeat). Absence of errors alone is never healthy |
| `WARNING` | Degraded, or a threshold crossed at warning level | |
| `CRITICAL` | Outage, failed required operation, credential failure, or stalled worker | |
| `NOT_APPLICABLE` | Intentionally off: flag unset, no live destination, lane not deployed | Must name the flag or configuration in `reason` |
| `UNVERIFIED` | Cannot be proven either way | Must carry `unverifiedReason`: `stale`, `unavailable`, `collector_failed`, `truncated`, `no_traffic_in_window`, `access_denied`, or `not_collected` |

Roll-up, applied over components with `required: true`:

1. `CRITICAL` if any component is critical.
2. Otherwise `WARNING` if any component is warning.
3. Otherwise `UNVERIFIED` if any component is unverified.
4. Otherwise `VERIFIED_HEALTHY`.

`NOT_APPLICABLE` components are excluded from the roll-up. A snapshot that is all `NOT_APPLICABLE` and `UNVERIFIED` can never read healthy.

### 5.2 Counting rules

- A **live attempt** is one where the external call left SA360:
  - GHL: outbox `settled` with `externalCallExecuted=true`, or a stored run with a step HTTP status
  - Sheets: a job that reached `running`
  - External webhook: `state=attempted`
  - SMS: `provider_accepted` or later
  - LF2: `DeliveryAttempt.executionMode=live`
- A **canonical success** comes only from the canonical predicates in `canonical-delivery.ts` or each lane's documented receipt. HTTP 200 from a drain, provider acceptance, or `http_accepted` counts as `accepted`, never as success beyond what that receipt proves.
- **Never success and never a live attempt:**
  - simulations (`simulate`, `simulation`)
  - shadow (`shadow` allocation, shadow destination, `normalize_route_proof` dry runs)
  - skipped and duplicate-skipped
  - paused clients or destinations
  - planned or `recorded` rows that never left
  - expected holds
  - test kinds (`canary`, `campaign_test`, `onboarding_captured_test`)

  Each has its own bucket under `nonLive`.
- An `uncertain` outcome is reported as uncertain. It is not success and not failure.

### 5.3 Shape

```ts
type HealthStatus = "VERIFIED_HEALTHY" | "WARNING" | "CRITICAL" | "NOT_APPLICABLE" | "UNVERIFIED";
type UnverifiedReason =
  | "stale" | "unavailable" | "collector_failed" | "truncated"
  | "no_traffic_in_window" | "access_denied" | "not_collected";

type Evidence = {
  source: string;            // e.g. "db:GhlLiveDeliveryRun", "valkey:worker-heartbeat", "bullmq:company-sheets-dispatch"
  observedAt: string | null; // ISO; time of the newest evidence used
  ageSeconds: number | null;
  basis: "receipt" | "round_trip" | "heartbeat" | "queue_state" | "config" | "inferred";
};

type Component = {
  id: string;                // stable, e.g. "postgres", "worker", "intake.leadcapture_nextgen", "delivery.ghl"
  label: string;
  required: boolean;
  status: HealthStatus;
  unverifiedReason?: UnverifiedReason;
  reason: string | null;     // machine code + short sanitized phrase; never free provider text
  evidence: Evidence[];
  metrics: Record<string, number | string | boolean | null>;
};

type OperationalHealthSnapshot = {
  schema: "sa360.ops.health-snapshot";
  schemaVersion: "1.0.0";
  snapshotId: string;                 // "hs_<UTC yyyymmddThhmmZ>_<env>_<api sha7>"
  reportingWindowId: string | null;   // "SA360-OPS-2026-12-08-AM" on published reports, else null
  environment: "production" | "staging" | "development";
  generatedAt: string;
  validUntil: string;                 // generatedAt + freshnessSeconds
  freshnessSeconds: number;           // default 900
  generator: { service: "sa360-api"; commitSha: string | null; durationMs: number; collectorsFailed: string[] };
  windows: {
    primary: { key: "24h"; from: string; to: string };
    short: { key: "1h"; from: string; to: string };
    report?: { from: string; to: string }; // 12 h AM / PM window on published reports
  };
  overall: { status: HealthStatus; criticalCount: number; warningCount: number; unverifiedCount: number };

  deployments: {
    api: { commitSha: string | null; buildSource: string | null; uptimeSeconds: number };
    worker: { commitSha: string | null; startedAt: string | null; basis: "heartbeat" | "unavailable" };
    adminCoc: { commitSha: string | null; basis: "health_endpoint" | "unavailable" };
    skew: boolean | null;             // true if any known SHA differs
    migrations: { latestApplied: string | null; pendingInRepo: number | null };
  };

  components: Component[];            // every lane in section 1, always present, never omitted

  workers: {
    heartbeat: { lastSeenAt: string | null; ageSeconds: number | null; pid: number | null; registeredQueues: string[] };
    drains: Array<{ queue: string; flagOn: boolean; lastCompletedAt: string | null; ageSeconds: number | null; status: HealthStatus }>;
  };
  queues: Array<{
    queue: string; available: boolean; waiting: number; active: number; delayed: number;
    failed: number; stalledCandidates: number; oldestWaitingAgeSeconds: number | null;
  }>;

  intake: {
    bySource: Array<{
      source: string;                 // "leadcapture_nextgen" | "leadcapture_legacy" | "zapier_facebook" | "meta_lead_ads" | "leadconduit" | ...
      enabled: boolean;
      received: number; accepted: number; unmatched: number; duplicate: number; invalid: number;
      expected: { basis: "same_hour_of_week_28d" | "none"; low: number | null; high: number | null };
      lastReceivedAt: string | null; minutesSinceLast: number | null;
      status: HealthStatus;
    }>;
    independentSourceTotals: "unavailable";
  };

  delivery: Array<{
    destination: "ghl" | "google_sheets" | "external_webhook" | "sms" | "lf2";
    enabled: boolean;
    eligibleCohort: number;           // routed to a live-armed destination in the window
    liveAttempts: number;
    canonicalSuccess: number;
    acceptedNotProven: number;        // e.g. http_accepted, provider_accepted
    failures: { retryable: number; terminal: number; uncertain: number; credential: number };
    pendingOverdue: number;
    nonLive: {
      simulated: number; shadow: number; skipped: number; duplicateSkipped: number;
      paused: number; planned: number; expectedHold: number; test: number;
    };
    requiredOperations?: { workflowIncomplete: number; workflowRequirementUnrecorded: number };
    truncated: boolean;
    status: HealthStatus;
  }>;

  mappingCompleteness: {
    sampled: number; truncated: boolean;
    dobPresent: number; agePresent: number; ageConflict: number;
    leadTypeResolved: number; leadTypeUnresolved: number; leadTypeConflict: number;
    status: HealthStatus;
  };

  fulfillment: {
    ordersActive: number; allocationsReservedStale: number; allocationsReviewRequired: number;
    outboxTerminalFailure: number; outboxRetryableOverdue: number;
    itemsReservedWithoutAllocation: number | null; // integrity invariants, null when not collected
    exportsPendingRelease: number;
    status: HealthStatus;
  };

  authentication: {
    ghlLocations: Record<"connected" | "expired" | "revoked" | "error" | "pending", number>;
    google: Record<"connected" | "reconnect_required" | "disconnected" | "error", number>;
    metaCredentials: Record<"active" | "expired" | "revoked" | "missing_permission" | "disabled", number>;
    recentCredentialFailures: Array<{ provider: string; code: string; count: number; lastSeenAt: string }>;
    status: HealthStatus;
  };

  rolloutFlags: Array<{ key: string; scope: "api" | "worker" | "admin-coc" | "db"; value: string; effective: string | null }>;
                                      // allowlisted non-secret keys only; values for *_ENABLED, *_MODE, *_STAGE

  incidents: {
    open: Array<{ id: string; scope: "platform" | "client"; clientAccountId: string | null; class: string;
                  severity: "warning" | "critical"; firstSeenAt: string; lastSeenAt: string; affectedCount: number; acknowledged: boolean }>;
    resolvedInWindow: number;
  };

  coverage: {
    statements: string[];             // COVERAGE_STATEMENTS plus lane-specific ones
    unverifiedComponents: string[];
    staleComponents: string[];
  };

  redaction: { consumerFieldsIncluded: false; credentialsIncluded: false; storedBodiesIncluded: false; freeTextSanitized: true };
};
```

Rules the builder enforces:

- Every component in section 1 is always present. A collector that throws yields `UNVERIFIED / collector_failed`, never a missing key.
- `rolloutFlags` comes from an allowlist of key names. A key whose name matches `SECRET|TOKEN|KEY|PASSWORD|URL|DSN` is never emitted, even if allowlisted by mistake. A unit test enforces this.
- Identifiers: internal cuid ids and `clientAccountId` only. No names, emails, phones, addresses, DOBs, payloads, spreadsheet values, GHL contact ids, or provider error bodies.
- Size cap is 256 KB. Arrays are capped, and capping sets `truncated`.
- Schema changes are additive within `1.x`. A breaking change bumps the major version and ships a dual-write period.

---

## 6. Collection and publication architecture

```
                ┌──────────── sa360-worker ────────────┐
                │ heartbeat loop (30 s) → Valkey key    │
                │ repeat: ops-health-snapshot (5 min) ──┼──POST /admin/v1/ops-health/internal/snapshot
                │ repeat: ops-health-publish (15 min,   │        │ (ADMIN_API_KEY, existing pattern)
                │         07:00 & 19:00 ET reports) ────┼──GET  /admin/v1/ops-health/snapshot
                │ Better Stack heartbeat pings ─────────┼──► Better Stack (per-signal heartbeats)
                │ Drive upload (C1) ────────────────────┼──► Shared Drive "Health Reports"
                └───────────────────────────────────────┘
                                                         ▼
           sa360-api: services/ops-health/build-snapshot.ts
              ├─ existing: loadInfrastructureHealth, loadIntakeHealth, loadSheetsHealth, loadGhlHealth,
              │            delivery-health heartbeat + incidents, getDeliveryRuntimeModeStatus, loadMetaCaptureHealth
              ├─ new, bounded: connection-status groupBy, external-webhook + SMS groupBy,
              │                LF2 integrity counts, mapping-completeness boolean projection, worker heartbeat read
              ├─ each collector in its own withReadOnlyDb transaction, 8 s statement timeout
              └─ result → Valkey "sa360:ops-health:latest" (TTL 30 min) [+ history table, phase 7]

     Admin C.O.C. /system-health  ──GET /admin/v1/ops-health/snapshot (server-side, admin key) ──┘
     Better Stack Uptime          ──GET /health/db, /health/queue, portal /api/health, lifeagentlaunch.com
```

### 6.1 Collectors: internal, with no external API request

Every metric in the contract can be collected from SA360's own Postgres, Valkey, and process state. Collectors that are new are bounded as follows:

| Collector | Query shape | Index used | Bound |
| --- | --- | --- | --- |
| Worker heartbeat | Valkey `GET sa360:worker:heartbeat` (written by the worker every 30 s: commit SHA, pid, startedAt, registered queues) | — | 2.5 s deadline |
| Intake by source, 1 h and 24 h | `groupBy(sourceSystem, status)` where `receivedAt >= from` | `SourceLeadEvent(sourceSystem, receivedAt)`, `(status, receivedAt)` | Already in `loadIntakeHealth` |
| Expected intake | Hourly counts per `sourceSystem` for the same hour-of-week over 28 days, computed **once an hour** and cached in Valkey | `SourceLeadEvent(sourceSystem, receivedAt)` | About 4,000 rows/day today; one grouped query |
| Last received per source | `max(receivedAt)` per `sourceSystem` | `(sourceSystem, receivedAt)` | Index-only |
| Credential status | `groupBy(connectionStatus)` on `GhlLocationConnection`, `groupBy(status)` on `CompanyGoogleConnection`, `GoogleAccountConnection`, `MetaGraphCredential` | Existing status indexes | Small tables |
| External webhook | `groupBy(state, outcome)` where `createdAt >= from` | `(state, createdAt)` | Lane off today: `NOT_APPLICABLE` without query |
| SMS notices | `groupBy(status)` where `claimedAt >= from` | `(status, claimedAt)` | Lane off today |
| LF2 and fulfillment integrity | `groupBy(status)` on `LeadAllocation`, `FulfillmentOutbox`, `LeadOrder` (active only); `count` of reserved allocations older than the reservation TTL | `(status, availableAt)`, `(leadOrderId, status)`, `(status, createdAt)` | No full-table joins. The invariant "item reserved without an allocation" runs **hourly**, capped, and reports `null` on timeout |
| Mapping completeness | Over the newest ≤ 500 `SourceLeadEvent` in the window: SQL returns **booleans only** (`normalizedPayloadJson #> '{lead_details,date_of_birth}' IS NOT NULL`, and so on). Values are never selected | `(receivedAt)` | 500-row cap. Needs a reviewed carve-out in the diagnostics source-guard test, because that test forbids payload columns |
| Flags | Process env of the API (allowlist) plus the worker heartbeat's flag digest plus `DeliveryRuntimeModeSetting` | — | No DB scan |
| Admin C.O.C. SHA | Add `commitSha` to the portal `/api/health` (`NEXT_PUBLIC_SA360_BUILD_COMMIT_SHA` already exists); the API fetches it over the internal or public URL with a 2 s timeout | — | |

Performance guards:

- **Routine monitoring never runs the 7 d window.** Snapshots use 1 h and 24 h only.
- One snapshot build per 5 minutes, single-flight, concurrency 1. Reads are served from the Valkey cache, never computed on a page load.
- Each collector has its own read-only transaction and timeout. A slow collector yields `UNVERIFIED`, never a blocked build.
- A build-duration budget of 20 s. The build logs `ops_health.snapshot` with per-collector durations, so a regression is visible before it hurts the 1 vCPU / 1 GB Postgres.
- A small history table is deferred to phase 7 (migration, Auth/Account lane). Until then, history lives in Drive and Better Stack.

### 6.2 External checks (outside the app)

These need no app credential:

- Better Stack Uptime HTTP monitors on `https://api.lifeagentlaunch.com/health/db` and `/health/queue` (keyword `"ok":true`).
- The same on `https://portal.lifeagentlaunch.com/api/health`, `https://lifeagentlaunch.com/`, and the staging LAL app if wanted.

This catches the case where the API, its database, or its Valkey is down, which no in-process collector can report.

### 6.3 Google Drive reporting bridge

Folder: Shared Drive *LAL / SA360 Operations* › `Health Reports` (restricted; see section 10).

| File | Cadence | Format |
| --- | --- | --- |
| `Latest Health Snapshot.json` | Overwritten every 15 min (same file id, so links are stable) | JSON contract, section 5 |
| `Latest Health Report` | Overwritten every 15 min | **Google Doc** (converted on upload). Docs are reliably indexed by the ChatGPT Drive connector; raw JSON may not be |
| `SA360 Morning Health Report — YYYY-MM-DD` | 07:00 ET; report window 19:00 → 07:00 ET | Google Doc plus a `.json` sibling |
| `SA360 Evening Health Report — YYYY-MM-DD` | 19:00 ET; report window 07:00 → 19:00 ET | Same |
| `History/YYYY/MM/hs_<UTC>_production_<sha>.json` | Every 15 min, kept 90 days (administrator purge) | JSON |
| `Active Incident Register` | Overwritten every 15 min | Google Doc table: incident id, class, severity, first/last seen, affected count, acknowledged, runbook link |

Freshness and identity, printed in the first lines of every human report:

```
Reporting window: SA360-OPS-2026-12-08-AM   (19:00 ET 7 Dec → 07:00 ET 8 Dec)
Snapshot: hs_20261208T1200Z_production_6777f83   Generated: 2026-12-08 07:00:12 ET   Valid until: 07:15 ET
Overall: WARNING   (0 critical, 2 warning, 3 unverified)
```

ChatGPT briefing instructions should treat a report as **stale and UNVERIFIED** in any of these cases:

- `generatedAt` is older than 30 minutes at briefing time.
- `reportingWindowId` is not the expected AM/PM id for today.
- The file is missing.

The renderer is a pure function, `renderHealthReport(snapshot)`, in `packages/shared`. Admin C.O.C. can use it for a "copy report" view, so there is one wording source.

Publication safety:

- The publisher only uploads what the snapshot builder emitted. It never adds fields.
- A pre-upload assertion re-runs the PII and credential scanner from the tests (email, phone, `Bearer`, key-like strings, `postgres://`, `redis://`). On a hit it refuses to publish and records `publish_blocked_redaction`.
- The publisher never deletes, never changes sharing, and never writes outside `SA360_OPS_DRIVE_FOLDER_ID`.
- Report text is ids, codes, and counts. A client display name is not included, which also limits prompt-injection surface for ChatGPT.

### 6.4 Continuous monitoring with Better Stack

Paging uses **Better Stack heartbeat monitors**:

1. The worker pings a signal's heartbeat URL only while that signal is healthy.
2. A missing ping opens one Better Stack incident per monitor, so deduplication is built in.
3. Resumed pings close it and Better Stack sends the recovery notice.
4. Escalation policy lives in Better Stack.

Nothing inbound is exposed. Per-client delivery incidents stay in the existing `DeliveryHealthIncident` engine with Resend, so there is no second incident store. Better Stack gets one "delivery incidents open (critical)" heartbeat that summarizes it.

| Signal (heartbeat) | Ping when | Provisional warn / page | Basis |
| --- | --- | --- | --- |
| `worker-alive` | Heartbeat loop runs | Grace 3 min (page) | Drains run every 60 s, with no gap in 3.9 days |
| `snapshot-builder` | Snapshot built with `collectorsFailed` empty | Grace 15 min | 5 min cadence |
| `queues` | Every enabled drain completed < 5 min ago, oldest waiting < 5 min, stalled = 0 | Grace 5 min warn, 15 min page | Sheets drain p95 353 ms, max 3.4 s |
| `intake-nextgen` | NextGen received ≥ 1 in the last 90 min (07:00–24:00 ET) or 3 h (overnight), or count ≥ expected low | Page after 1 missed window | Observed 2–16 per hour, no zero hour in 19 h. **Ratify after 14 days** |
| `intake-legacy`, `intake-zapier-fb` | Same, with their own windows | Warn only until baselined | 55 and 18 in 19 h |
| `delivery-critical` | No open critical `DeliveryHealthIncident` and no GHL `terminal_required_step_failure`, `required_workflow_incomplete`, or `held_uncertain` in the short window | Page immediately (grace 1 interval) | Rules from the delivery-diagnostics plan, section 7 |
| `credentials` | No GHL location `error/expired/revoked`, Google `reconnect_required/error`, or Meta `expired/revoked/missing_permission` on a live-armed client | Page | |
| `delivery-health-monitor` | `DeliveryHealthMonitorHeartbeat.lastSucceededAt` < 5 min (once enabled) | Warn 5 min, page 15 min | Existing runbook values |
| Uptime: `/health/db`, `/health/queue`, portal, LAL site | HTTP 200 + keyword | 2 consecutive failures | API had 0 × 5xx in 16,360 requests |
| Logging capacity | Better Stack source ingest > 80 % of plan quota (Better Stack account alert); `/health` probe log volume | Warn | 83 % of the API request log is probes. Recommend excluding `/health*` from the Fastify request log, or sampling it, before enabling more log shipping |

Recovery is automatic: pings resume and the incident resolves. Each monitor's description links to its runbook section. Runbooks are a phase 5 deliverable: one page per signal with the first three read-only checks (CLI commands), what not to do (no replay, no retry), and the owner.

### 6.5 Admin C.O.C. System Health (read-only)

- New staff page `/(dashboard)/system-health`, server-rendered from `GET /admin/v1/ops-health/snapshot`. No client-side admin key.
- It displays the snapshot only:
  - overall status
  - component grid with status and evidence age
  - queues and worker
  - intake vs expected
  - per-destination live, canonical, and non-live buckets
  - incidents
  - effective flags
  - coverage
- It defines no metric of its own.
- Replace the static `/flags` table with the snapshot's `rolloutFlags`, or link to it.
- Staff permission: an existing read capability (Auth/Account lane decides which). No action buttons, retries, or acknowledgements in this phase.

---

## 7. Performance and security risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Snapshot load on a 1 vCPU / 1 GB Postgres | Medium | 1 h and 24 h windows only, single-flight every 5 min, per-collector 8 s timeout, cached reads, build-duration logging. Hourly-only invariant checks |
| Unindexed window filters already noted in #379 (`GhlAssociationDispatchOutbox(clientAccountId, availableAt)`, `CompanySheetsDeliveryJob(kind, createdAt)`, `GhlLiveDeliveryRun(mode, startedAt)`), plus `MetaDispatchAttempt` with no time index | Medium | Snapshot uses unfiltered 24 h, which the existing indexes cover. Index migration (Auth/Account lane) before adding per-client snapshot views |
| Mapping completeness reads payload JSON | Medium | Boolean projection only, 500-row cap, explicit guard-test carve-out reviewed by security |
| Worker uses the **global** admin key for internal calls | Medium (existing) | Unchanged pattern; no new holder. A scoped internal token is a separate Auth/Account item |
| Drive folder overshared, or the ChatGPT-connected user has broad Drive access | High if misconfigured | Dedicated Shared Drive folder; service account Contributor; humans Viewer; no link sharing; publisher never changes sharing; redaction assertion before upload |
| Prompt injection into ChatGPT via report text | Low–medium | No free text from leads or providers; ids, codes, and counts only; sanitized reasons |
| Plaintext credentials in app specs, including `REDIS_URL` | **High** (existing) | Administrator step A3. Anyone with `app:read` (including the agent token used here) can read them |
| Agent DigitalOcean token scope unknown | Medium | Replace with the read-only custom scope (C6) |
| Platform log retention about 19 h; probe noise | Medium | Exclude or sample `/health*` request logs (API change, Quality lane), and rely on Better Stack retention for audits |
| A false `VERIFIED_HEALTHY` | High | Healthy requires a positive fresh signal; unknown rolls up to `UNVERIFIED`; tests in section 9 |
| Alert fatigue from unbaselined thresholds | Medium | 14-day dry run with heartbeats pointed at a non-paging Better Stack policy, then ratify |
| Lane ownership | Process | API services and routes: Quality lane with Ingestion review. Worker heartbeat: worker owner. History table and indexes: Auth/Account lane migration. Admin page: Quality. Each a separate PR |

---

## 8. Phased implementation plan

| Phase | Content | Lane | Migration | External resource |
| --- | --- | --- | --- | --- |
| **P0. Administrator prerequisites** | Steps A1–A10 in section 10 | Administrator | — | Yes (by the administrator) |
| **P1. Liveness facts** | Worker heartbeat key in Valkey (30 s, TTL 120 s). `commitSha` on the portal `/api/health`. A `ghl_association_dispatch.drain` info line on success (counts only, matching the Sheets drain). Exclude or sample `/health*` in the Fastify request log | Quality and worker | No | No |
| **P2. Snapshot contract and builder** | Contract type, roll-up, and allowlist in `packages/shared`. `services/ops-health/` composing the existing loaders plus the 1 h window. Internal build route and cached GET route. Worker repeat job, flag `SA360_OPS_HEALTH_SNAPSHOT_ENABLED` (default off) | Quality | No | No |
| **P3. Remaining collectors** | Credential rollup, external webhook, SMS, LF2 integrity, mapping completeness, expected intake, effective flags | Quality, Ingestion review | No | No |
| **P4. Drive bridge** | Publisher, renderer, history, incident register. Flag `SA360_OPS_DRIVE_PUBLISH_ENABLED` (default off) | Quality | No | Uses C1 |
| **P5. Better Stack** | Heartbeat pinger per signal (flag per signal). Runbooks. 14-day dry run on a non-paging policy, then ratify thresholds. Enable GHL rules in the existing monitor engine in dry run (delivery-diagnostics plan, section 7) | Quality, operator | No | Uses C2 and C3 |
| **P6. Admin C.O.C. System Health** | Read-only page on the snapshot; `/flags` replaced by snapshot flags | Quality | No | No |
| **P7. Durability (optional)** | `OperationalHealthSnapshot` history table (compact JSON, 30-day retention job), window-column indexes, admin audit table | Auth/Account | **Yes** | No |

Dependencies:

- P2 needs P1's heartbeat to mark the worker `VERIFIED_HEALTHY`. Without it, the worker reports `UNVERIFIED`.
- P4 needs A4–A6.
- P5 needs A7–A8 and two weeks of P2 snapshots.

---

## 9. Acceptance tests per phase

**P0**

- P0-1: `node scripts/delivery-diagnostics.readonly.mjs summary --window 24h` returns sections with `available: true`, run by a holder of the key.
- P0-2: The DO spec shows the rotated credentials as `SECRET`. A names-and-types listing has no credential-named `GENERAL` variable.
- P0-3: Better Stack uptime monitors show green, and a test incident on a staging URL pages the right person.

**P1**

- P1-1: Unit tests cover writing the heartbeat key, TTL expiry marking the worker absent, and the absence of secrets in the heartbeat value.
- P1-2: Portal `/api/health` returns `commitSha` equal to the deployed SHA, in local and staging.
- P1-3: After deploy, the GHL drain success line appears once per minute. Counts only; the source-guard test bans lead fields.
- P1-4: The request log no longer contains per-probe `/health` lines, or contains them at the configured sample rate.

**P2**

- P2-1: Contract tests: every component id is always present, and a throwing collector produces `UNVERIFIED / collector_failed`.
- P2-2: Roll-up truth table, including that all-`UNVERIFIED` never rolls up to healthy and that `NOT_APPLICABLE` is excluded.
- P2-3: Counting tests on seeded local data. Simulated, shadow, skipped, paused, planned, test-kind, and duplicate rows are never counted in `liveAttempts` or `canonicalSuccess`. `http_accepted` and `provider_accepted` land in `acceptedNotProven`.
- P2-4: Integration on local Postgres and Redis. Table counts and Redis keys are unchanged except the cache key, a write inside the builder is rejected by Postgres, and no network call is made.
- P2-5: A PII and secret scanner over the snapshot built from seeded PII-bearing rows finds nothing. Mutation check: disabling the sanitizer fails the test.
- P2-6: Flag allowlist test: a secret-like key name is never emitted.
- P2-7: Performance: on a local database seeded with 10× current volume, the build finishes in under 5 s and every collector under 8 s.

**P3**

- P3-1: For each lane, a seeded scenario per status (healthy, warning, critical, not applicable, unverified) produces the expected status.
- P3-2: Mapping completeness returns booleans and counts only. The guard test proves no payload value is selected.
- P3-3: Expected-intake model: a seeded silent hour inside an active hour-of-week produces `WARNING`.

**P4**

- P4-1: The renderer has golden-file tests for AM and PM reports with window ids and freshness lines.
- P4-2: The publisher refuses to upload when the redaction scanner hits (test with an injected email).
- P4-3: On staging, against a test Shared Drive folder: files are created and then overwritten with the same file id, history is appended, nothing is written outside the folder, and nothing is deleted. Record which scope (`drive.file` or `drive`) was required.
- P4-4: From the ChatGPT workspace, the user asks "find the latest SA360 health report" and gets the current `snapshotId`.
- P4-5: A **scheduled** ChatGPT task created by the administrator reads `Latest Health Report` and quotes the `reportingWindowId` and `generatedAt`. A deliberately stale file (publisher paused for 45 minutes) is reported as stale and UNVERIFIED. This needs a human in the ChatGPT UI.

**P5**

- P5-1: On staging, stopping the worker opens the `worker-alive` incident within 3 minutes, and restarting it sends recovery.
- P5-2: A seeded critical delivery incident stops the `delivery-critical` ping. One Better Stack incident opens, with no duplicates over 30 minutes, and recovery is sent on resolution.
- P5-3: The 14-day dry-run report lists false positives per signal. Thresholds are ratified in a reviewed doc change.

**P6**

- P6-1: The page renders the same `snapshotId` as `Latest Health Snapshot.json`.
- P6-2: No admin key is present in client bundles; a non-staff session gets 403.
- P6-3: There are no POST routes or action buttons; a source guard enforces this.
- P6-4: Every value shown traces to a snapshot field, with no local computation beyond formatting.

**P7**

- P7-1: The migration is additive, and a second `migrate deploy` is a no-op.
- P7-2: The retention job deletes only snapshot rows older than 30 days.

---

## 10. Exact manual steps for the system administrator

Do these in order. None of them changes delivery behavior.

1. **A1. Admin key for authorized readers.** Add a Cursor Cloud Agent secret `SA360_ADMIN_KEY`, scoped to the `sa360` repository, holding the existing production admin key. Do not give this key to ChatGPT. This unblocks the 24 h and 7 d summaries and the incident run reads that are still open from #382.
2. **A2. Narrow the agent's DigitalOcean token.** In DigitalOcean › API › Tokens, create a custom-scope token named `cursor-agent-readonly` with read scopes `app`, `database`, `monitoring`, and `uptime` only. Replace the Cursor secret `DIGITALOCEAN_ACCESS_TOKEN` with it and revoke the old token.
3. **A3. Rotate and encrypt the plaintext credentials** listed in section 2, as separate authorized changes. Rotate at the provider first, then set the new value as type `SECRET`:
   - `sa360`: `GHL_PRIVATE_INTEGRATION_TOKEN`, `GHL_OAUTH_CLIENT_SECRET`, `WEBHOOK_SECRET`, `SA360_LEADCAPTURE_WEBHOOK_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `REDIS_URL` (reset the Valkey password).
   - `sa360-admin-coc`: all ten listed.

   Also collapse the duplicate `ADMIN_API_KEY` entry and review `ENABLE_DEBUG_ROUTES=true` on `sa360-admin-coc`.
4. **A4. Create the Drive folder.**
   1. In Google Drive, create Shared Drive **LAL / SA360 Operations**, then folder **Health Reports** with subfolder **History**.
   2. Set Shared Drive members to the minimum: operators as Viewer, one administrator as Manager.
   3. Turn off "Allow people outside the organization" and "Allow non-members to access files", and disable link sharing.
   4. Copy the folder id from the URL.
5. **A5. Create the service account.**
   1. In Google Cloud Console, use a project owned by the organization. Enable the **Google Drive API**.
   2. Create service account `sa360-ops-reporter` with **no** project roles.
   3. Create one JSON key. If the org policy `iam.disableServiceAccountKeyCreation` blocks this, grant a scoped exception for this account only.
   4. Add `sa360-ops-reporter@<project>.iam.gserviceaccount.com` to the **Health Reports folder** as **Contributor**, not to the whole Shared Drive.
6. **A6. Store the Drive settings.** On app `sa360`, component `sa360-worker` only:
   - add `SA360_OPS_DRIVE_SA_KEY_JSON` as type **SECRET** (paste the JSON)
   - add `SA360_OPS_DRIVE_FOLDER_ID` as `GENERAL`

   Leave `SA360_OPS_DRIVE_PUBLISH_ENABLED` unset until the P4 acceptance tests pass on staging. Delete the downloaded key file.
7. **A7. Better Stack Uptime.** Create HTTP monitors at a 1-minute interval, keyword `"ok":true`, alert after 2 failures:
   - `https://api.lifeagentlaunch.com/health/db`
   - `https://api.lifeagentlaunch.com/health/queue`
   - `https://portal.lifeagentlaunch.com/api/health`
   - `https://lifeagentlaunch.com/` (status 200 only)

   Create an escalation policy (on-call person, then backup after 15 min). Create a second, **non-paging** policy named `SA360 dry run` for P5.
8. **A8. Better Stack heartbeats.** Create heartbeat monitors `sa360-worker-alive`, `sa360-snapshot-builder`, `sa360-queues`, `sa360-intake-nextgen`, `sa360-delivery-critical`, `sa360-credentials`, and `sa360-delivery-health-monitor`, attached to the `SA360 dry run` policy. Add each URL to `sa360-worker` as type **SECRET**, named `SA360_BETTERSTACK_HEARTBEAT_<NAME>_URL`.
9. **A9. Log capacity.** In Better Stack › Sources, record the plan's monthly ingest quota, current usage, and retention for the `sa360-api` and `sa360-worker` sources. Enable the account's quota-usage alert at 80 %. Share those three numbers on the implementation PR; this agent could not read them.
10. **A10. ChatGPT.**
    1. Confirm the ChatGPT workspace user connected to Google Drive is a Viewer on **Health Reports**.
    2. After P4 runs on production, create the scheduled briefing task so it reads `Latest Health Report` and the morning or evening report by name.
    3. Run acceptance tests P4-4 and P4-5 and record the result.
    4. Confirm whether a "Vercel portal" exists. If it does, give its URL so it gets an uptime monitor; otherwise it stays `NOT_APPLICABLE`.

---

## GO / HOLD recommendation

| Scope | Decision | Why |
| --- | --- | --- |
| P0 administrator steps A1–A3, A7, A9 | **GO now** | No code. Closes the evidence gap and the highest standing security risk. Uptime monitors give outage coverage immediately |
| P1, P2, P3, P6 (internal, read-only, flag-gated, no migration) | **GO** | Reuses the #379 loaders, canonical predicates, and read-only transaction helper. No external resource and no delivery change |
| P4 Drive bridge | **HOLD** until A4–A6 are done and acceptance test P4-5 (scheduled ChatGPT task reads Drive) passes on staging | Whether scheduled ChatGPT tasks can use the Drive connector is **unverified**, and the whole bridge depends on it |
| P5 paging | **HOLD** on paging thresholds until 14 days of dry-run data exist. **GO** for the dry-run heartbeats | 19 hours of logs is not a baseline |
| P7 migration | **HOLD**, Auth/Account lane, after P2 shows history is needed beyond Drive | Not required for the first useful version |

Overall: **GO for the administrator prerequisites and the internal read-only snapshot (P0–P3, P6). HOLD the Drive bridge and live paging until their prerequisites pass.**
