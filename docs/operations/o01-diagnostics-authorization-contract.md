# O01 diagnostics authorization contract

Status: implemented, not deployed. Nothing in this document is active in production until the
credential is configured and the API is deployed by an authorized operator.

## Purpose

Give a read-only caller (an agent, a monitor, a report job) access to a small, sanitized set of
delivery-diagnostics routes **without** handing out `SA360_ADMIN_KEY`. The scoped credential is a
separate secret with a separate header and a route allowlist. It is never an administrator.

## Contract

| Item | Value |
| --- | --- |
| Header | `x-sa360-diagnostics-key` |
| API environment variable | `SA360_DIAGNOSTICS_READ_KEY` (set as a SECRET on `sa360-api` only) |
| Methods | `GET` only. `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` are refused. |
| Comparison | SHA-256 of both sides, then constant-time compare |
| Failure mode | Closed. An unset, unusable, or non-distinct key returns 503, never open. |
| Admin behavior | Unchanged. `x-sa360-admin-key` and the audit key still work exactly as before. |

### Permitted routes (exact registered patterns)

| Route | Scoped restrictions |
| --- | --- |
| `GET /admin/v1/delivery-diagnostics/summary` | `window=24h` only |
| `GET /admin/v1/delivery-diagnostics/ghl-runs` | `window=24h` only, `limit` at most 25 |
| `GET /admin/v1/delivery-diagnostics/ghl-runs/:runId` | Response is an allowlist projection (below) |
| `GET /admin/v1/operational-health/snapshot` | Serves the cached sanitized snapshot only. No database work. See `o01-health-snapshot.md` |

Every other route returns `403 diagnostics_route_not_permitted` when the scoped header is present.
This is enforced twice: an application-level `onRequest` gate rejects the header on any route that
is not on the allowlist (including unknown paths, mutations, and `HEAD`), and each permitted route
re-checks its own method and pattern. A test enumerates every route of the real application
(more than 700 method/route pairs) and proves each non-allowlisted one refuses the scoped key.

Not permitted, and deliberately so: `delivery-runtime-mode`, `meta-capture/health`, the live-delivery
admin run detail, lead inventory, lead detail, client/credential routes, every mutation, and every
other admin route.

### The scoped credential is not an administrator

- `verifyAdminApiKey` never reads `x-sa360-diagnostics-key`.
- Sending the scoped key as `x-sa360-admin-key` fails (401).
- Sending a valid scoped header with a wrong admin header fails (401); there is no fallback.
- The key policy requires it to differ from every admin credential and the provenance audit key.
  Equality yields 503 `diagnostics_credential_unavailable`.
- Key shape: 24 to 256 characters of `[A-Za-z0-9._~+/=-]`.

### Status codes

| Code | Meaning |
| --- | --- |
| 200 | Authorized, sanitized payload, `cache-control: no-store` |
| 401 | Missing, wrong, truncated, extended, duplicated, or malformed credential |
| 403 | Route not permitted, or window or page size outside the scoped limits |
| 429 | Failed-attempt limit (bad guesses only) or the scoped read limit |
| 503 | Credential not configured or not usable (fail closed) |

### Rate and query limits (scoped principal)

- Failed attempts: 10 per minute per client. A valid key is never blocked by bad guesses.
- Successful scoped reads: 20 per minute, one concurrent read.
- Windows: `24h` only. Page size: 25 or fewer.
- All database reads use the existing read-only transaction (`SET TRANSACTION READ ONLY`,
  statement timeout, lock timeout) from `withReadOnlyDb`. No new query was added.

### Sanitization for the scoped run detail

The admin run detail contains provider identifiers and provider free text. The scoped principal
receives `projectGhlRunDiagnosticForScopedKey`, a strict allowlist:

- Kept: run id, statuses, timestamps, durations, counts, step names and outcome codes, classification
  codes, retry disposition codes, and booleans such as `externalIdPresent`.
- Removed: GHL contact ids, location ids, workflow, pipeline and stage ids, summary, error and
  warning text, provider error bodies, retry explanations and last-error text.
- Marked with `redaction.providerIdentifiersIncluded: false`.

No lead payload, name, email, phone, address, integration credential, raw log, or unrestricted query
is reachable with the scoped key.

### Logging

Credentials are never logged. Access and denial log lines carry the route id, outcome, status,
request id, client address, and a `principal` of `admin` or `diagnostics_read`. A test captures log
output across success and failure paths and asserts neither key appears.

## Required DigitalOcean component configuration (not applied)

Only after separate approval:

1. Generate a random value of at least 32 characters on a trusted machine. Do not reuse any
   existing credential.
2. Add `SA360_DIAGNOSTICS_READ_KEY` as an encrypted (SECRET) variable on the `sa360-api` component
   only. It is not needed on the worker or the admin portal.
3. Deploy the API. Until then the scoped header is answered with 403 or 503, never 200.
4. Store the value in the caller's secret manager. Never in chat, tickets, PRs, or logs.
5. Verify with a read-only call and `--credential diagnostics`:

```bash
SA360_DIAGNOSTICS_READ_KEY=... node scripts/delivery-diagnostics.readonly.mjs summary --credential diagnostics --window 24h
```

6. Confirm the negative case: the same key against any other route must return 403.

Rollback: remove the variable and redeploy (the scoped header then returns 503), or revert the PR.
The admin credential is untouched by either action.

## Route safety classification

| Existing route | Verdict for the scoped key |
| --- | --- |
| `delivery-diagnostics/summary` | Safe. Aggregates only. Restricted to 24h. |
| `delivery-diagnostics/ghl-runs` | Safe. Ids, statuses and codes. Restricted to 24h and 25 rows. |
| `delivery-diagnostics/ghl-runs/:runId` | Needs extra sanitization. Served through the projection. |
| `delivery-runtime-mode`, `meta-capture/health` | Not allowed. Not part of this scope. |
| `delivery-health`, live-delivery admin routes | Not allowed. They expose broader state. |
